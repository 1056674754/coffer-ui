import React, { useEffect, useMemo, useRef, useState } from "react";
import {
  formatCompactNumber,
  formatFullNumber,
  getChartTheme,
  type ChartThemeTokens,
} from "./chartTheme.js";
import type { XlsxChartDef, XlsxChartKind, XlsxChartSeriesDef } from "./xlsxChartParser.js";

const EMU_PER_PX = 9525;

export interface ChartSeriesModel {
  name: string;
  values: Array<number | null>;
}

export interface ChartModel {
  id: string;
  sheetName: string;
  kind: XlsxChartKind;
  title: string;
  showLegend: boolean;
  /** 条形图方向：col=竖向柱状图，bar=横向条形图 */
  barDir?: "col" | "bar";
  categories: string[];
  series: ChartSeriesModel[];
  /** 无有效数据时的说明；有值时卡片内显示空状态而不是 VChart */
  emptyReason?: string;
}

interface ChartLayoutBox {
  left: number;
  top: number;
  width: number;
  height: number;
}

export interface ChartViewItem extends ChartLayoutBox {
  model: ChartModel;
}

interface ChartView {
  clip: { left: number; top: number; width: number; height: number } | null;
  visible: boolean;
  items: ChartViewItem[];
}

export interface SheetChartLayerProps {
  charts: XlsxChartDef[];
  univerAPI: any;
  containerRef: React.RefObject<HTMLDivElement | null>;
  ready: boolean;
  /** 工作簿内容版本号：编辑/协同回放/写入单元格后递增，图表模型只在版本变化时重建 */
  revision?: number;
}

interface CellBox {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

/** 列字母 → 0-based 列号 */
function colToIndex(letters: string): number {
  return [...letters.toUpperCase()].reduce((acc, ch) => acc * 26 + ch.charCodeAt(0) - 64, 0) - 1;
}

/** 把工作表限定引用（可能带单引号工作表名、$、范围）拆成结构化区域 */
export function parseSheetRangeRef(ref: string, defaultSheet: string): { sheetName: string; box: CellBox } | null {
  const raw = String(ref || "").trim().replace(/^=/, "");
  if (!raw) return null;
  let sheetName = defaultSheet;
  let rest = raw;
  const bang = raw.lastIndexOf("!");
  if (bang >= 0) {
    let left = raw.slice(0, bang).trim();
    if (left.startsWith("'") && left.endsWith("'")) left = left.slice(1, -1).replace(/''/g, "'");
    if (left) sheetName = left;
    rest = raw.slice(bang + 1).trim();
  }
  const m = /^\$?([A-Za-z]+)\$?(\d+)(?::\$?([A-Za-z]+)\$?(\d+))?$/.exec(rest);
  if (!m) return null;
  const c1 = colToIndex(m[1]);
  const r1 = Number(m[2]) - 1;
  const c2 = m[3] ? colToIndex(m[3]) : c1;
  const r2 = m[4] ? Number(m[4]) - 1 : r1;
  if ([c1, r1, c2, r2].some((n) => !Number.isFinite(n) || n < 0)) return null;
  return {
    sheetName,
    box: { r1: Math.min(r1, r2), c1: Math.min(c1, c2), r2: Math.max(r1, r2), c2: Math.max(c1, c2) },
  };
}

function toDisplayText(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "";
  if (typeof v === "boolean") return v ? "TRUE" : "FALSE";
  if (typeof v === "object") {
    const anyV = v as any;
    try {
      if (typeof anyV.toPlainText === "function") return String(anyV.toPlainText());
    } catch {
      /* noop */
    }
    if (Array.isArray(v)) return v.map(toDisplayText).join("");
    if (typeof anyV.t === "string") return anyV.t;
    if (typeof anyV.v === "string" || typeof anyV.v === "number") return toDisplayText(anyV.v);
    if (anyV.p) return toDisplayText(anyV.p);
  }
  return String(v);
}

function toNumber(v: unknown): number | null {
  if (typeof v === "number") return Number.isFinite(v) ? v : null;
  if (typeof v === "boolean") return v ? 1 : 0;
  const s = toDisplayText(v).trim();
  if (!s) return null;
  let clean = s.replace(/,/g, "").replace(/[¥￥$元]/g, "").trim();
  let percent = false;
  if (/%$/.test(clean)) {
    percent = true;
    clean = clean.slice(0, -1);
  }
  const n = Number(clean);
  if (!Number.isFinite(n)) return null;
  return percent ? n / 100 : n;
}

function getWorksheet(wb: any, sheetName: string): any {
  try {
    return wb?.getSheetByName?.(sheetName) || (wb?.getSheets?.() || []).find((s: any) => s?.getSheetName?.() === sheetName) || null;
  } catch {
    return null;
  }
}

/** 读引用区域并按行优先展平；失败返回空数组（图表层只读，不能影响表格本体） */
function readRefValues(wb: any, ref: string | undefined, defaultSheet: string): unknown[] {
  if (!ref) return [];
  const parsed = parseSheetRangeRef(ref, defaultSheet);
  if (!parsed) return [];
  const ws = getWorksheet(wb, parsed.sheetName);
  if (!ws?.getRange) return [];
  const { r1, c1, r2, c2 } = parsed.box;
  try {
    const rows = ws.getRange(r1, c1, r2 - r1 + 1, c2 - c1 + 1).getValues?.() || [];
    const out: unknown[] = [];
    for (const row of rows) {
      if (!Array.isArray(row)) continue;
      for (const cell of row) out.push(cell);
    }
    return out;
  } catch {
    return [];
  }
}

function readCellText(wb: any, ref: string | undefined, defaultSheet: string): string {
  const vals = readRefValues(wb, ref, defaultSheet);
  return vals.length ? toDisplayText(vals[0]).trim() : "";
}

export function buildChartModel(wb: any, def: XlsxChartDef): ChartModel {
  const base: ChartModel = {
    id: def.id,
    sheetName: def.sheetName,
    kind: def.kind,
    title: def.title || readCellText(wb, def.titleRef, def.sheetName) || `${def.sheetName} · 图表`,
    showLegend: def.showLegend,
    barDir: def.barDir,
    categories: [],
    series: [],
  };

  if (def.kind === "unsupported") {
    return { ...base, emptyReason: "该图表类型暂不支持只读预览" };
  }

  const series: ChartSeriesModel[] = [];
  const defs: XlsxChartSeriesDef[] = def.series || [];
  for (let i = 0; i < defs.length; i += 1) {
    const s = defs[i];
    let name = s.name || "";
    if (!name && s.nameRef) name = readCellText(wb, s.nameRef, def.sheetName);
    const rawVals = readRefValues(wb, s.valRef ?? s.yRef, def.sheetName);
    const values = rawVals.map(toNumber);
    series.push({ name: name || `系列 ${i + 1}`, values });
  }

  // 分类：优先 catRef；散点图退化用 xRef；缺失时按数值长度生成序号
  let categories: string[] = [];
  const catRef = defs[0]?.catRef ?? defs[0]?.xRef;
  if (catRef) {
    categories = readRefValues(wb, catRef, def.sheetName).map((v) => toDisplayText(v).trim());
  }
  const maxLen = Math.max(categories.length, ...series.map((s) => s.values.length), 0);
  if (!maxLen) return { ...base, series, emptyReason: "图表没有可读取的数据" };
  if (categories.length < maxLen) {
    for (let i = categories.length; i < maxLen; i += 1) categories.push(String(i + 1));
  }
  if (categories.length > maxLen) categories = categories.slice(0, maxLen);
  for (const s of series) {
    while (s.values.length < maxLen) s.values.push(null);
    if (s.values.length > maxLen) s.values.length = maxLen;
  }
  const hasNumber = series.some((s) => s.values.some((v) => v !== null && Number.isFinite(v)));
  const isPie = def.kind === "pie" || def.kind === "doughnut";
  return {
    ...base,
    categories,
    series,
    // 单系列柱/折线默认不放图例（和 Excel 样本一致）；饼图多分类时给图例辅助辨认
    showLegend: isPie ? def.showLegend || categories.length > 1 : def.showLegend,
    emptyReason: hasNumber ? undefined : "所选区域暂无可绘制的数值",
  };
}

function formatLabelText(text: unknown): string {
  if (typeof text === "number") return formatFullNumber(text);
  const s = String(text ?? "");
  const n = Number(s.replace(/,/g, ""));
  return Number.isFinite(n) && s.trim() !== "" ? formatFullNumber(n) : s;
}

function cartesianAxes(tokens: ChartThemeTokens, horizontal = false): any[] {
  const valueAxis = {
    type: "linear",
    grid: {
      visible: true,
      style: { stroke: tokens.grid, lineWidth: 1, lineDash: [] },
    },
    label: {
      style: { fill: tokens.axisLabel, fontSize: 10.5, fontWeight: 400 },
      formatMethod: (v: number) => formatCompactNumber(Number(v)),
    },
    domainLine: { visible: false },
    tick: { visible: false },
  };
  const categoryAxis = {
    type: "band",
    grid: { visible: false },
    label: {
      style: { fill: tokens.axisLabel, fontSize: 11, fontWeight: 400 },
      autoHide: false,
    },
    domainLine: {
      visible: true,
      style: { stroke: tokens.axisLine, lineWidth: 1 },
    },
    tick: { visible: false },
  };
  return horizontal
    ? [{ ...categoryAxis, orient: "left" }, { ...valueAxis, orient: "bottom" }]
    : [{ ...valueAxis, orient: "left" }, { ...categoryAxis, orient: "bottom" }];
}

/** 把中立 ChartModel 编译成 VChart spec；所有颜色/字号均来自 Coffer 主题 token */
export function buildVChartSpec(model: ChartModel, tokens: ChartThemeTokens): any {
  const categories = model.categories;
  const series = model.series;
  const isPie = model.kind === "pie" || model.kind === "doughnut";
  const pick = (datum: any) => (Array.isArray(datum) ? datum[0] : datum);
  const tooltipLine = {
    title: { value: (datum: any) => String(pick(datum)?.category ?? "") },
    content: [
      {
        key: (datum: any) => String(pick(datum)?.series ?? model.title ?? "数值"),
        value: (datum: any) => formatFullNumber(Number(pick(datum)?.value)),
      },
    ],
  };
  const base: any = {
    background: "transparent",
    animation: false,
    color: tokens.palette,
    padding: isPie ? { top: 10, right: 10, bottom: 8, left: 10 } : { top: 10, right: 14, bottom: 4, left: 4 },
    tooltip: {
      visible: true,
      enterable: false,
      mark: tooltipLine,
      dimension: tooltipLine,
      style: {
        panel: {
          backgroundColor: tokens.tooltipBg,
          border: { color: tokens.tooltipBorder, width: 1, radius: 8 },
          shadow: {
            x: 0,
            y: 8,
            blur: 24,
            spread: 0,
            color: tokens.dark ? "rgba(0, 0, 0, 0.5)" : "rgba(15, 23, 42, 0.14)",
          },
          padding: { top: 8, bottom: 8, left: 10, right: 10 },
        },
        shape: { size: 8, spacing: 6 },
        titleLabel: { fontSize: 12, fontWeight: 600, fill: tokens.tooltipText },
        keyLabel: { fontSize: 12, fill: tokens.axisLabel },
        valueLabel: { fontSize: 12, fontWeight: 600, fill: tokens.tooltipText },
        spaceRow: 4,
      },
    },
  };

  if (isPie) {
    const values = categories
      .map((category, i) => ({ category, value: series[0]?.values[i] ?? null }))
      .filter((d) => d.value !== null && Number.isFinite(d.value));
    return {
      ...base,
      type: "pie",
      data: [{ id: "data", values }],
      categoryField: "category",
      valueField: "value",
      outerRadius: 0.78,
      innerRadius: model.kind === "doughnut" ? 0.52 : 0,
      pie: { style: { stroke: tokens.cardBg, lineWidth: 2 } },
      // 饼图/环图右侧已有完整分类图例；外边标签在 6+ 分类时容易拥挤重叠，只保留图例 + 悬停提示更干净
      label: {
        visible: !model.showLegend,
        position: "outside",
        style: { fill: tokens.axisLabel, fontSize: 11, stroke: "transparent", lineWidth: 0 },
        formatMethod: (text: unknown) => formatLabelText(text),
      },
      legends: {
        visible: model.showLegend,
        orient: "right",
        item: { label: { style: { fill: tokens.legend, fontSize: 11 } } },
        padding: { top: 4, left: 6 },
      },
    };
  }

  const multi = series.length > 1;
  const horizontal = model.kind === "bar" && model.barDir === "bar";
  const values = multi
    ? categories.flatMap((category, i) =>
        series.map((s) => ({ category, value: s.values[i], series: s.name })),
      )
    : categories.map((category, i) => ({ category, value: series[0]?.values[i] ?? null }));
  const crosshairBand = {
    visible: true,
    line: {
      visible: true,
      type: "rect",
      style: {
        fill: tokens.dark ? "rgba(255, 255, 255, 0.055)" : "rgba(15, 23, 42, 0.045)",
        lineWidth: 0,
        opacity: 1,
      },
    },
    label: { visible: false },
  };

  const common: any = {
    ...base,
    data: [{ id: "data", values }],
    // 横向条形图：VChart 约定 direction=horizontal 时 xField 为数值、yField 为分类，坐标轴左右互换
    ...(horizontal
      ? { direction: "horizontal", xField: "value", yField: "category" }
      : { xField: "category", yField: "value" }),
    ...(multi ? { seriesField: "series" } : {}),
    axes: cartesianAxes(tokens, horizontal),
    crosshair: horizontal ? { yField: crosshairBand } : { xField: crosshairBand },
    legends: {
      visible: model.showLegend,
      orient: "bottom",
      item: { label: { style: { fill: tokens.legend, fontSize: 11 } } },
      padding: { top: 2 },
    },
  };

  if (model.kind === "line" || model.kind === "area") {
    return {
      ...common,
      type: model.kind,
      line: { style: { lineWidth: 2, curveType: "monotone" } },
      point: { style: { size: 5, stroke: tokens.cardBg, lineWidth: 2 } },
      ...(model.kind === "area" ? { area: { style: { fillOpacity: 0.16 } } } : {}),
    };
  }

  // bar
  return {
    ...common,
    type: "bar",
    barMaxWidth: 34,
    barGapInGroup: 4,
    bar: {
      style: {
        cornerRadius: horizontal ? [0, 4, 4, 0] : [4, 4, 0, 0],
        ...(multi ? {} : { fill: tokens.palette[0] }),
      },
    },
    label: {
      visible: true,
      position: "outside",
      style: {
        fill: tokens.valueLabel,
        fontSize: 11,
        fontWeight: 500,
        // VChart 默认给数据标签描一圈与主题背景同色的白边；Coffer 是深色画布，
        // 不显式清零会变成白色重影。这里强制透明描边，标签才是干净的单层文字。
        stroke: "transparent",
        lineWidth: 0,
      },
      formatMethod: (text: unknown) => formatLabelText(text),
    },
  };
}

function VChartCanvas({ model, tokens }: { model: ChartModel; tokens: ChartThemeTokens }) {
  const domRef = useRef<HTMLDivElement | null>(null);
  const [renderError, setRenderError] = useState("");
  const modelKey = useMemo(() => JSON.stringify(model), [model]);

  useEffect(() => {
    const dom = domRef.current;
    if (!dom || model.emptyReason) return;
    let disposed = false;
    let chart: any = null;
    let ro: ResizeObserver | null = null;
    setRenderError("");
    (async () => {
      try {
        const mod: any = await import("@visactor/vchart");
        if (disposed) return;
        const VChart = mod.default ?? mod.VChart;
        if (!VChart) throw new Error("VChart 模块未导出默认类");
        const spec = buildVChartSpec(model, tokens);
        chart = new VChart(spec, { dom, autoFit: true, animation: false });
        chart.renderSync();
        if (disposed) {
          try { chart.release?.(); } catch { /* noop */ }
          return;
        }
        try {
          ro = new ResizeObserver(() => {
            try {
              const r = dom.getBoundingClientRect();
              const w = Math.round(r.width * 100) / 100;
              const h = Math.round(r.height * 100) / 100;
              if (w > 1 && h > 1) chart?.resizeSync?.(w, h);
            } catch {
              /* noop */
            }
          });
          ro.observe(dom);
        } catch {
          /* ResizeObserver 不可用时不阻塞首帧 */
        }
        console.log("[chart] rendered", model.id, model.kind, model.categories.length, "cats x", model.series.length, "series");
      } catch (err) {
        if (!disposed) {
          const msg = err instanceof Error ? err.message : String(err);
          console.warn("[chart] render failed", msg);
          setRenderError("图表渲染失败，已保留表格内容");
        }
      }
    })();
    return () => {
      disposed = true;
      try { ro?.disconnect(); } catch { /* noop */ }
      try { chart?.release?.(); } catch { /* noop */ }
      chart = null;
    };
  }, [modelKey, tokens.dark]);

  if (model.emptyReason) {
    return <div className="cf-xlsx__chart-empty" style={{ color: tokens.subtitleColor }}>{model.emptyReason}</div>;
  }
  if (renderError) {
    return <div className="cf-xlsx__chart-empty" style={{ color: tokens.subtitleColor }}>{renderError}</div>;
  }
  return <div className="cf-xlsx__chart-body" ref={domRef} />;
}

function getGridCanvasRect(container: HTMLElement | null): DOMRect | null {
  if (!container) return null;
  let best: HTMLCanvasElement | null = null;
  let bestArea = 0;
  const canvases = Array.from(container.querySelectorAll("canvas"));
  for (const c of canvases) {
    const r = c.getBoundingClientRect();
    if (r.width <= 1 || r.height <= 1) continue;
    const area = r.width * r.height;
    if (area > bestArea) {
      best = c;
      bestArea = area;
    }
  }
  return best ? best.getBoundingClientRect() : null;
}

/**
 * xlsx 原生图表的只读浮层。
 *
 * 定位从 Univer 的 skeleton + scroll + scale 推导：单元格坐标 → 主 grid canvas 内位置，
 * 再由 canvas 的 DOM 矩形换算到浮层（stage）坐标系；浮层裁剪到 grid 视口内，
 * 因此滚动、切换 sheet、缩放时图表跟随单元格。数据/布局用 160ms 轮询对比签名，
 * 只在真正变化时改 React state。
 */
export function SheetChartLayer({ charts, univerAPI, containerRef, ready, revision = 0 }: SheetChartLayerProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [view, setView] = useState<ChartView>({ clip: null, visible: false, items: [] });
  const [dark, setDark] = useState(true);
  const viewSigRef = useRef("");
  /** 按「活动工作表 + 内容版本」缓存图表模型：轮询只量布局，不重复读取大范围数据 */
  const modelCacheRef = useRef<{ key: string; models: Map<string, ChartModel> }>({ key: "", models: new Map() });

  // 图表定义变化（首次加载/重新打开）时清空模型缓存
  useEffect(() => {
    modelCacheRef.current = { key: "", models: new Map() };
  }, [charts]);

  // 主题跟随宿主 data-theme
  useEffect(() => {
    const host = containerRef.current?.closest("[data-theme]");
    if (!host) return;
    const sync = () => setDark(host.getAttribute("data-theme") !== "light");
    sync();
    const mo = new MutationObserver(sync);
    mo.observe(host, { attributes: true, attributeFilter: ["data-theme"] });
    return () => mo.disconnect();
  }, [containerRef, ready]);

  useEffect(() => {
    if (!ready || !univerAPI || !charts.length) {
      setView({ clip: null, visible: false, items: [] });
      viewSigRef.current = "";
      modelCacheRef.current = { key: "", models: new Map() };
      return;
    }
    let disposed = false;
    const tick = () => {
      if (disposed) return;
      try {
        const wb = univerAPI.getActiveWorkbook?.();
        const activeSheet = wb?.getActiveSheet?.();
        const activeName = String(activeSheet?.getSheetName?.() || "");
        const activeId = String(activeSheet?.getSheetId?.() || "");
        const sheets = wb?.getSheets?.() || [];
        const activeIndex = sheets.findIndex(
          (s: any) => s === activeSheet || (s?.getSheetId?.() && activeSheet?.getSheetId?.() && s.getSheetId() === activeSheet.getSheetId()),
        );
        const stage = hostRef.current?.parentElement as HTMLElement | null;
        const gridRect = getGridCanvasRect(containerRef.current);
        if (!wb || !activeSheet || !stage || !gridRect) return;
        const stageRect = stage.getBoundingClientRect();
        const clip = {
          left: Math.max(0, gridRect.left - stageRect.left),
          top: Math.max(0, gridRect.top - stageRect.top),
          width: Math.max(0, gridRect.width),
          height: Math.max(0, gridRect.height),
        };
        // 只在本表/内容版本变化时重建可见图表模型；切表、滚动、缩放只更新布局坐标。
        const cacheKey = `${revision}|${activeIndex}|${activeId}|${activeName}`;
        if (modelCacheRef.current.key !== cacheKey) {
          modelCacheRef.current = { key: cacheKey, models: new Map() };
        }
        const models = modelCacheRef.current.models;
        const items: ChartViewItem[] = [];
        for (const def of charts) {
          // 优先按工作表顺序匹配：用户在 Univer 里重命名 sheet 时，chart XML 里记录的名字不会立刻变化
          const onActiveSheet =
            typeof def.sheetIndex === "number" && activeIndex >= 0
              ? def.sheetIndex === activeIndex
              : def.sheetName === activeName;
          if (!onActiveSheet) continue;
          const anchor = def.anchor;
          let cell: { left: number; top: number; width: number; height: number } | null = null;
          try {
            const fr = activeSheet.getRange(anchor.fromRow, anchor.fromCol);
            const rect = fr?.getCellRect?.();
            if (rect) cell = { left: Number(rect.left) || 0, top: Number(rect.top) || 0, width: Number(rect.width) || 0, height: Number(rect.height) || 0 };
          } catch {
            cell = null;
          }
          if (!cell) continue;
          const skeleton = activeSheet.getSkeleton?.();
          const scale = Math.abs(Number(skeleton?.scaleX) || 1) || 1;
          const scrollX = Number(skeleton?.scrollX) || 0;
          const scrollY = Number(skeleton?.scrollY) || 0;

          // 尺寸：优先 OOXML 的 ext（EMU），twoCellAnchor 没有 ext 时按锚点单元格推导
          let width = (anchor.extCx || 0) / EMU_PER_PX;
          let height = (anchor.extCy || 0) / EMU_PER_PX;
          if ((!width || !height) && anchor.toRow !== undefined && anchor.toCol !== undefined) {
            try {
              const toRect = activeSheet.getRange(anchor.toRow, anchor.toCol).getCellRect?.();
              if (toRect) {
                width = Number(toRect.left) + (anchor.toColOff || 0) / EMU_PER_PX - (cell.left + (anchor.fromColOff || 0) / EMU_PER_PX);
                height = Number(toRect.top) + (anchor.toRowOff || 0) / EMU_PER_PX - (cell.top + (anchor.fromRowOff || 0) / EMU_PER_PX);
              }
            } catch {
              /* 使用兜底尺寸 */
            }
          }
          if (!(width > 40)) width = 560;
          if (!(height > 40)) height = 300;

          const left = (cell.left + (anchor.fromColOff || 0) / EMU_PER_PX - scrollX) * scale;
          const top = (cell.top + (anchor.fromRowOff || 0) / EMU_PER_PX - scrollY) * scale;
          const w = width * scale;
          const h = height * scale;
          // 完全滚出视口则不渲染该卡片，也不为其读取数据/建模（大范围图表尤其重要）
          if (left + w < 0 || top + h < 0 || left > clip.width || top > clip.height) continue;
          let model = models.get(def.id);
          if (!model) {
            model = buildChartModel(wb, def);
            models.set(def.id, model);
          }
          items.push({ model, left, top, width: w, height: h });
        }
        const next: ChartView = { clip, visible: items.length > 0, items };
        // 轻量签名：不序列化整份模型数据（5000 点折线图每次全量 JSON.stringify 是空闲 CPU 的主因）
        const sig = [
          cacheKey,
          `${clip.left.toFixed(1)},${clip.top.toFixed(1)},${clip.width.toFixed(1)},${clip.height.toFixed(1)}`,
          ...items.map((it) => `${it.model.id}@${it.left.toFixed(1)},${it.top.toFixed(1)},${it.width.toFixed(1)},${it.height.toFixed(1)}`),
        ].join("|");
        if (sig !== viewSigRef.current) {
          viewSigRef.current = sig;
          setView(next);
        }
      } catch (err) {
        console.warn("[chart] layout tick failed", err);
      }
    };
    tick();
    const timer = window.setInterval(tick, 160);
    return () => {
      disposed = true;
      window.clearInterval(timer);
    };
  }, [ready, univerAPI, charts, containerRef, revision]);

  const tokens = useMemo(() => getChartTheme(dark), [dark]);
  const clipStyle: React.CSSProperties = view.clip
    ? { left: view.clip.left, top: view.clip.top, width: view.clip.width, height: view.clip.height }
    : { left: 0, top: 0, width: 0, height: 0 };

  return (
    <div
      ref={hostRef}
      className="cf-xlsx__charts"
      data-chart-layer="1"
      data-chart-count={view.items.length}
      style={{ ...clipStyle, visibility: view.visible ? "visible" : "hidden" }}
    >
      {view.items.map((item) => (
        <div
          key={item.model.id}
          className="cf-xlsx__chart-card"
          data-chart-id={item.model.id}
          data-chart-kind={item.model.kind}
          style={{
            left: item.left,
            top: item.top,
            width: item.width,
            height: item.height,
            background: tokens.cardBg,
            borderColor: tokens.cardBorder,
            borderRadius: tokens.cardRadius,
            boxShadow: tokens.cardShadow,
          }}
        >
          <div className="cf-xlsx__chart-head">
            <span className="cf-xlsx__chart-title" style={{ color: tokens.titleColor }} title={item.model.title}>
              {item.model.title}
            </span>
          </div>
          <VChartCanvas model={item.model} tokens={tokens} />
        </div>
      ))}
    </div>
  );
}
