/**
 * KB 幻灯片·「背景」区:飞书式颜色填充选择器(纯色/渐变/背景板/图片行/应用到全部)。
 *
 * 交互契约(对照飞书官方编辑器):
 *   背景
 *   颜色填充 [圆点] ← 点圆点弹层,点外关闭
 *   背景板   [16 块横滑缩略卡片] ← applyBackgroundBoard 铺板(见 backgroundBoards.ts)
 *   图片     [上传图片] [搜图] ← 壳按钮,真实逻辑由 onPickImage 回调接入
 *   [ 应用到全部 ]
 *
 * 弹层:使用过的颜色(本会话 history)→ 基础色两排(饱和 12 + 浅 12)→
 * 渐变(8 预设,取 SLIDE_THEMES primary→accent,角 135°;+自定义两端色/角度)→
 * 无填充 → 更多颜色(原生取色器包按钮样式)。
 *
 * 应用规则(内核契约,踩坑沉淀):
 * - 纯色/无填充走 slide.backgroundColor(map 出新对象,原地 mutate 静默失效);
 * - 渐变禁用 slide.backgroundGradient(内核仅浏览器渲染、导出退化,已禁),
 *   改为插入 1280×720 全幅渐变 rect 垫底,元素 id="kb-bg-fill" 标记,
 *   每次应用先 filter 掉旧标记再插新(幂等);改纯色/无填充时删掉该元素。
 *   渐变 stops position 是内核 0~100 百分比刻度(0/1 会塌缩成 1% 边+纯色)。
 * - 背景板走 applyBackgroundBoard(返回新 slide);solid/gradient/none 旧通道
 *   应用时会剥掉全部 kb-bg-fill 家族元素(含板子元素)并把页内 text 颜色复位
 *   theme.text——修「深色板切回纯色后文字仍白」遗留。
 * - applySlidesUpdate 一次 = 一条撤销记录。
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Popover, Tooltip } from "./ui";
import { createShapeElement } from "pptx-react-viewer";
import type { PowerPointViewerHandle } from "pptx-react-viewer";

import {
	BACKGROUND_BOARDS,
	BOARD_ELEMENT_ID_PREFIX,
	applyBackgroundBoard,
	boardById,
	boardOfSlide,
} from "./ppt/backgroundBoards";
import type { BackgroundBoard } from "./ppt/backgroundBoards";
import type { LintSlide } from "./ppt/pptxLint";
import { SLIDE_THEMES, themeById } from "./ppt/pptxThemes";
import type { SlideTheme } from "./ppt/pptxThemes";

/* ── 填充值模型与历史序列化 ───────────────────────────── */

export type BgFill =
  | { kind: "none" }
  | { kind: "solid"; color: string }
  | { kind: "gradient"; angle: number; from: string; to: string }
  /** 预制背景板(backgroundBoards.BACKGROUND_BOARDS 的 id) */
  | { kind: "board"; boardId: string };

/** 渐变垫底元素的幂等标记 id(应用前先 filter 掉旧元素再插新) */
export const SLIDES_BG_FILL_ELEMENT_ID = "kb-bg-fill";

/** 内核页面原生尺寸 px(vendor dist 定值,与 KbSlidesToolbar 一致) */
const PAGE_W = 1280;
const PAGE_H = 720;

export type SlidesAiBridge = NonNullable<
  ReturnType<NonNullable<PowerPointViewerHandle["getAiBridge"]>>
>;

function normalizeHex(c: string): string {
  const t = c.trim();
  if (/^#[0-9a-fA-F]{6}$/.test(t)) return t.toUpperCase();
  const m = /^#([0-9a-fA-F]{3})$/.exec(t);
  if (m) return `#${m[1].split("").map((ch) => ch + ch).join("")}`.toUpperCase();
  return t;
}

function fillKey(f: BgFill): string {
  if (f.kind === "solid") return `solid:${normalizeHex(f.color)}`;
  if (f.kind === "gradient") return `grad:${normalizeHex(f.from)}>${normalizeHex(f.to)}@${f.angle}`;
  if (f.kind === "board") return `board:${f.boardId}`;
  return "none";
}

/** 填充 → 历史条目(纯色=hex 字符串;渐变=JSON 描述;板子=board:<id>;无填充不进历史) */
export function fillToHistoryEntry(fill: BgFill): string | null {
  if (fill.kind === "solid") return normalizeHex(fill.color);
  if (fill.kind === "gradient") {
    return JSON.stringify({ kind: "gradient", angle: fill.angle, from: normalizeHex(fill.from), to: normalizeHex(fill.to) });
  }
  if (fill.kind === "board") return `board:${fill.boardId}`;
  return null;
}

/** 历史条目 → 填充(非法条目返回 null,调用方跳过) */
export function fillFromHistoryEntry(entry: string): BgFill | null {
  const t = entry.trim();
  if (/^#[0-9a-fA-F]{3}$|^#[0-9a-fA-F]{6}$/i.test(t)) return { kind: "solid", color: normalizeHex(t) };
  const bm = /^board:([A-Za-z0-9-]+)$/.exec(t);
  if (bm && boardById(bm[1])) return { kind: "board", boardId: bm[1] };
  if (t.startsWith("{")) {
    try {
      const o = JSON.parse(t) as { kind?: string; angle?: unknown; from?: unknown; to?: unknown };
      if (o?.kind === "gradient" && typeof o.from === "string" && typeof o.to === "string") {
        return {
          kind: "gradient",
          angle: typeof o.angle === "number" && Number.isFinite(o.angle) ? o.angle : 135,
          from: o.from,
          to: o.to,
        };
      }
    } catch {
      /* 非法历史项忽略 */
    }
  }
  return null;
}

/** 填充 → CSS 背景(渐变按 OOXML 角度转 CSS 角度:+90°,0=左→右 → 90deg;
 *  板子无单色可代表 → 主题双色 conic 小圆示意,别过度设计) */
export function fillToCss(fill: BgFill | null | undefined, theme?: SlideTheme): string | undefined {
  if (!fill) return undefined;
  if (fill.kind === "solid") return fill.color;
  if (fill.kind === "gradient") {
    return `linear-gradient(${((fill.angle + 90) % 360)}deg, ${fill.from}, ${fill.to})`;
  }
  if (fill.kind === "board") {
    const a = theme?.primary ?? "#8FA8BC";
    const b = theme?.accent ?? "#C9D6E0";
    return `conic-gradient(from 220deg, ${a}, ${b}, ${a})`;
  }
  return undefined;
}

/** kb-bg-fill 家族元素(旧版纯渐变填充 + 各背景板元素;换填充/换板时整体剥掉) */
function isBgFillFamilyLoose(el: Record<string, unknown>): boolean {
  return (
    (typeof el.id === "string" && el.id.startsWith(BOARD_ELEMENT_ID_PREFIX)) ||
    (typeof el.name === "string" && String(el.name).startsWith(BOARD_ELEMENT_ID_PREFIX))
  );
}

/** 从一页 slides 数据读回当前填充(优先板子标记,其次 kb-bg-fill 渐变元素,最后 backgroundColor) */
export function readSlideFill(
  slide?: { backgroundColor?: unknown; elements?: unknown } | null,
): BgFill | null {
  if (!slide) return null;
  const board = boardOfSlide(slide as unknown as LintSlide);
  if (board) return { kind: "board", boardId: board.id };
  const els = Array.isArray(slide.elements) ? (slide.elements as Record<string, unknown>[]) : [];
  const bg = els.find((el) => el && el.id === SLIDES_BG_FILL_ELEMENT_ID);
  if (bg) {
    const ss = (bg.shapeStyle ?? {}) as {
      fillMode?: string;
      fillGradientAngle?: number;
      fillGradientStops?: Array<{ color?: string; position?: number }>;
    };
    const stops = Array.isArray(ss.fillGradientStops) ? ss.fillGradientStops : [];
    const from = typeof stops[0]?.color === "string" ? stops[0].color : undefined;
    const to = typeof stops[1]?.color === "string" ? stops[1].color : from;
    if (ss.fillMode === "gradient" && from) {
      return {
        kind: "gradient",
        angle: typeof ss.fillGradientAngle === "number" ? ss.fillGradientAngle : 135,
        from,
        to: to ?? from,
      };
    }
    return null;
  }
  if (typeof slide.backgroundColor === "string") return { kind: "solid", color: slide.backgroundColor };
  return null;
}

/** 纯函数应用填充到一页(solid/gradient/none 旧通道;板子走 applyBackgroundBoard):
 *  map 出新对象图(克隆铁律),渐变=全幅 rect 垫底(stops 0~100 内核刻度);
 *  应用时剥掉全部 kb-bg-fill 家族元素(含板子),并把页内 text 元素颜色复位为
 *  opts.textResetColor(=theme.text)——修「深色板切回纯色后文字仍白」遗留。 */
export function applyFillToSlide<P extends { backgroundColor?: string; elements?: unknown[] }>(
  slide: P,
  fill: BgFill,
  opts?: { textResetColor?: string },
): P {
  if (fill.kind === "board") {
    // 防御:板子填充必须走 applyBackgroundBoard(组件内已分流),这里不兜底铺
    return slide;
  }
  const els = Array.isArray(slide.elements) ? (slide.elements as Record<string, unknown>[]) : [];
  const rest = els.filter((el) => !el || !isBgFillFamilyLoose(el));
  const resetText = (list: Record<string, unknown>[]): Record<string, unknown>[] =>
    opts?.textResetColor
      ? list.map((el) =>
          typeof el.text === "string" && el.text.trim().length > 0
            ? ({ ...el, textStyle: { ...(el.textStyle as Record<string, unknown> | undefined), color: opts.textResetColor } } as Record<string, unknown>)
            : el,
        )
      : list;
  if (fill.kind === "gradient") {
    const bg = createShapeElement("rect", {
      x: 0,
      y: 0,
      width: PAGE_W,
      height: PAGE_H,
      fill: {
        type: "gradient",
        angle: fill.angle,
        gradientType: "linear",
        // 内核渐变 stop position 是 0~100 百分比刻度(0/1 会塌缩成 1% 边+纯色)
        stops: [
          { color: fill.from, position: 0 },
          { color: fill.to, position: 100 },
        ],
      },
    }) as unknown as Record<string, unknown>;
    bg.id = SLIDES_BG_FILL_ELEMENT_ID;
    (bg as { name?: string }).name = "kb-bg-fill";
    return { ...slide, backgroundColor: undefined, elements: [bg, ...resetText(rest)] } as P;
  }
  return {
    ...slide,
    backgroundColor: fill.kind === "solid" ? normalizeHex(fill.color) : undefined,
    elements: resetText(rest),
  } as P;
}

/* ── 色板数据 ─────────────────────────────────────────── */

/** 基础色·饱和排(白/黑/灰按规置最前,后接 7 个高饱和色相) */
const BASE_SATURATED = [
  "#FFFFFF",
  "#000000",
  "#595959",
  "#8C8C8C",
  "#D9D9D9",
  "#F5222D",
  "#FA8C16",
  "#FADB14",
  "#52C41A",
  "#13C2C2",
  "#2F54EB",
  "#722ED1",
];

/** 基础色·浅色排(灰阶在前,后接各色相浅 tint) */
const BASE_LIGHT = [
  "#FAFAFA",
  "#F0F0F0",
  "#E4E4E4",
  "#FFF1F0",
  "#FFF7E6",
  "#FEFFE6",
  "#F6FFED",
  "#E6FFFB",
  "#E6F4FF",
  "#F0F5FF",
  "#F9F0FF",
  "#FFF0F6",
];

/** 渐变预设:从 SLIDE_THEMES 的 primary→accent 派生 8 组,角度 135° */
const GRADIENT_PRESET_THEME_IDS = [
  "qingyu",
  "xingye",
  "dailan",
  "dingxiang",
  "mocha",
  "xingren",
  "zhusha",
  "sujian",
] as const;

type GradientPreset = Extract<BgFill, { kind: "gradient" }> & { themeId: string };

const GRADIENT_PRESETS: GradientPreset[] = (() => {
  const picked = GRADIENT_PRESET_THEME_IDS.map(themeById).filter((t): t is SlideTheme => Boolean(t));
  const pool = picked.length === GRADIENT_PRESET_THEME_IDS.length ? picked : SLIDE_THEMES;
  return pool.slice(0, 8).map((t) => ({ kind: "gradient" as const, angle: 135, from: t.primary, to: t.accent, themeId: t.id }));
})();

const CUSTOM_GRADIENT_ANGLES = [45, 90, 135, 180] as const;

/* ── 样式原语 ─────────────────────────────────────────── */

const sectionLabel: React.CSSProperties = {
  fontSize: 12,
  fontWeight: 600,
  color: "var(--pptx-muted-foreground)",
  margin: "0 0 8px",
};

const menuSectionTitle: React.CSSProperties = {
  fontSize: 11,
  color: "var(--pptx-muted-foreground)",
  margin: "0 0 6px",
};

const rowStyle: React.CSSProperties = {
  display: "flex",
  alignItems: "center",
  gap: 8,
};

const rowLabelText: React.CSSProperties = {
  fontSize: 12,
  color: "var(--pptx-foreground)",
};

const miniBtn: React.CSSProperties = {
  height: 24,
  padding: "0 10px",
  border: "1px solid var(--pptx-border)",
  borderRadius: 6,
  background: "var(--pptx-card)",
  color: "var(--pptx-foreground)",
  fontSize: 12,
  cursor: "pointer",
  position: "relative",
  overflow: "hidden",
};

const actionBtn: React.CSSProperties = {
  height: 28,
  padding: "0 12px",
  border: "1px solid var(--pptx-border)",
  borderRadius: 6,
  background: "var(--pptx-card)",
  color: "var(--pptx-foreground)",
  fontSize: 12,
  cursor: "pointer",
};

/** 22px 填充圆点:真实外观渲染(纯色/渐变/板子 conic/无填充斜杠),选中态外圈 */
function FillDot({
  fill,
  active,
  onClick,
  testid,
  title,
  theme,
}: {
  fill: BgFill;
  active: boolean;
  onClick: () => void;
  testid?: string;
  title?: string;
  theme?: SlideTheme;
}) {
  let background: string;
  if (fill.kind === "none") {
    // 无填充:白底红斜杠(经典视觉)
    background = "linear-gradient(45deg, transparent 45%, #FF4D4F 45% 55%, transparent 55%), #FFFFFF";
  } else {
    background = fillToCss(fill, theme) ?? "#FFFFFF";
  }
  return (
    <Tooltip title={title ?? dotTooltip(fill)}>
      <button
        type="button"
        data-testid={testid}
        aria-label={title ?? dotTooltip(fill)}
        onClick={onClick}
        style={{
          width: 22,
          height: 22,
          padding: 0,
          borderRadius: "50%",
          border: "1px solid rgba(0,0,0,0.14)",
          background,
          cursor: "pointer",
          boxShadow: active ? "0 0 0 2px #FFFFFF, 0 0 0 4px var(--pptx-accent)" : "none",
        }}
      />
    </Tooltip>
  );
}

function dotTooltip(fill: BgFill): string {
  if (fill.kind === "none") return "无填充";
  if (fill.kind === "solid") return fill.color;
  if (fill.kind === "board") return `背景板:${boardById(fill.boardId)?.name ?? fill.boardId}`;
  return `渐变 ${fill.from} → ${fill.to}(${fill.angle}°)`;
}

/** 背景板卡片:120×68 canvas 缩略图(board.draw,theme 变重绘,dpr×2 抗糊)+ 11px 名称 */
function BoardCard({
  board,
  theme,
  active,
  onClick,
}: {
  board: BackgroundBoard;
  theme: SlideTheme;
  active: boolean;
  onClick: () => void;
}): React.JSX.Element {
  const ref = useRef<HTMLCanvasElement | null>(null);
  useEffect(() => {
    const cv = ref.current;
    if (!cv) return;
    const dpr = typeof window === "undefined" ? 1 : window.devicePixelRatio || 1;
    const scale = Math.max(2, dpr * 2);
    cv.width = 120 * scale;
    cv.height = 68 * scale;
    const ctx = cv.getContext("2d");
    if (!ctx) return;
    ctx.setTransform(scale, 0, 0, scale, 0, 0);
    ctx.clearRect(0, 0, 120, 68);
    board.draw(ctx, 120, 68, theme);
  }, [board, theme]);
  return (
    <button
      type="button"
      data-testid={`kb-slides-bg-board-${board.id}`}
      aria-label={`背景板:${board.name}`}
      onClick={onClick}
      style={{
        flex: "0 0 auto",
        display: "flex",
        flexDirection: "column",
        alignItems: "center",
        gap: 3,
        padding: 4,
        border: "1px solid var(--pptx-border)",
        borderRadius: 8,
        background: "var(--pptx-card)",
        cursor: "pointer",
        boxShadow: active ? `0 0 0 2px ${theme.primary}` : "none",
      }}
    >
      <canvas ref={ref} style={{ width: 120, height: 68, display: "block", borderRadius: 4 }} />
      <span style={{ fontSize: 11, color: "var(--pptx-foreground)", lineHeight: 1.2 }}>{board.name}</span>
    </button>
  );
}

/* ── 主组件 ───────────────────────────────────────────── */

export interface SlidesBackgroundFillProps {
  /** 拿 applySlidesUpdate 的桥(父级经 handleRef.getAiBridge() 传入,参考 KbSlidesToolbar getBridge 用法) */
  bridge: SlidesAiBridge | null | undefined;
  /** 当前页 index(应用目标;读取当前填充也用它) */
  slideIndex: number;
  /** 应用后通知父级刷新(宿主自动保存排程 + 历史追加) */
  onChanged: () => void;
  /** 本会话用过的填充记录(纯色 hex / 渐变 JSON / board:<id>,见 fillToHistoryEntry) */
  history: string[];
  /** 当前主题(父级传 activeTheme):板子缩略图配色 + 旧通道文字复位色 + 板子圆点示意色 */
  theme: SlideTheme;
  /** 图片行壳按钮回调:真实上传/搜图逻辑由父级接入(沿用现有 imageFetch 链路) */
  onPickImage?: (mode: "upload" | "search") => void;
  /** 点了某套主题派生的渐变预设:父级据此切换 activeTheme,版式预览实时换装 */
  onPickedTheme?: (themeId: string) => void;
}

export function SlidesBackgroundFill({
  bridge,
  slideIndex,
  onChanged,
  history,
  theme,
  onPickImage,
  onPickedTheme,
}: SlidesBackgroundFillProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [customOpen, setCustomOpen] = useState(false);
  const [customFrom, setCustomFrom] = useState("#4472C4");
  const [customTo, setCustomTo] = useState("#00C2D8");
  const [customAngle, setCustomAngle] = useState<number>(135);
  /** 最近一次本组件应用的填充(显示态即时反馈;换页后失效重读内核) */
  const [lastApplied, setLastApplied] = useState<BgFill | null>(null);

  useEffect(() => {
    setLastApplied(null);
  }, [slideIndex]);

  /** 当前页填充:优先本地即时态,否则读内核(bridge 读取非响应式,靠 onChanged 触发父级重渲) */
  const current: BgFill | null = useMemo(() => {
    if (lastApplied) return lastApplied;
    try {
      const slides = bridge?.getSlides?.() ?? [];
      return readSlideFill(slides[slideIndex]);
    } catch {
      return null;
    }
  }, [lastApplied, slideIndex, bridge]);

  /** 应用填充(当前页或全部页):map 全量 clone,一次 applySlidesUpdate = 一条撤销记录。
   *  板子走 applyBackgroundBoard(新 slide);solid/gradient/none 走 applyFillToSlide
   *  (剥 kb-bg-fill 家族 + text 颜色复位 theme.text)。 */
  const applyFill = useCallback(
    (fill: BgFill, all: boolean) => {
      if (!bridge) return;
      try {
        if (fill.kind === "board") {
          const board = boardById(fill.boardId);
          if (!board) return;
          bridge.applySlidesUpdate(
            (slides) =>
              slides.map((s, i) =>
                all || i === slideIndex
                  ? (applyBackgroundBoard(s as unknown as LintSlide, board, theme) as unknown as typeof s)
                  : s,
              ),
            `${all ? "全部页应用" : "应用"}背景板:${board.name}`,
          );
        } else {
          bridge.applySlidesUpdate(
            (slides) => slides.map((s, i) => (all || i === slideIndex ? applyFillToSlide(s, fill, { textResetColor: theme.text }) : s)),
            all ? "设置全部页背景" : "设置背景",
          );
        }
        setLastApplied(fill);
        onChanged();
      } catch {
        /* 内核未就绪 */
      }
    },
    [bridge, slideIndex, onChanged, theme],
  );

  /** 打开自定义渐变编辑器时:用当前渐变(若有)播种草稿 */
  const openCustom = useCallback(() => {
    const seed = current?.kind === "gradient" ? current : null;
    setCustomFrom(seed?.from ?? customFrom);
    setCustomTo(seed?.to ?? customTo);
    setCustomAngle(seed?.angle ?? customAngle);
    setCustomOpen(true);
  }, [current, customFrom, customTo, customAngle]);

  const applyCustom = useCallback(() => {
    applyFill({ kind: "gradient", angle: customAngle, from: customFrom, to: customTo }, false);
  }, [applyFill, customAngle, customFrom, customTo]);

  /** 使用过的颜色:最新在前、去重、封顶 14 */
  const usedFills = useMemo(() => {
    const out: BgFill[] = [];
    const seen = new Set<string>();
    for (let i = history.length - 1; i >= 0; i--) {
      const f = fillFromHistoryEntry(history[i]);
      if (!f) continue;
      const k = fillKey(f);
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(f);
    }
    return out.slice(0, 14);
  }, [history]);

  const activeKey = current ? fillKey(current) : null;

  const dotFor = (fill: BgFill, testid?: string) => (
    <FillDot
      key={fillKey(fill)}
      fill={fill}
      active={activeKey === fillKey(fill)}
      onClick={() => applyFill(fill, false)}
      testid={testid}
      theme={theme}
    />
  );

  const menu = (
    <div style={{ width: 268, display: "flex", flexDirection: "column", gap: 12 }} data-testid="kb-slides-bg-fill-menu">
      {usedFills.length > 0 && (
        <div>
          <div style={menuSectionTitle}>使用过的颜色</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>{usedFills.map((f) => dotFor(f))}</div>
        </div>
      )}
      <div>
        <div style={menuSectionTitle}>基础色</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>{BASE_SATURATED.map((c) => dotFor({ kind: "solid", color: c }))}</div>
          <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>{BASE_LIGHT.map((c) => dotFor({ kind: "solid", color: c }))}</div>
        </div>
      </div>
      <div>
        <div style={menuSectionTitle}>渐变</div>
        <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
          {GRADIENT_PRESETS.map((f, i) => (
            <FillDot
              key={fillKey(f)}
              fill={f}
              active={activeKey === fillKey(f)}
              onClick={() => {
                applyFill(f, false);
                onPickedTheme?.(f.themeId);
              }}
              testid={i === 0 ? "kb-slides-bg-gradient-preset" : undefined}
            />
          ))}
          <button
            type="button"
            data-testid="kb-slides-bg-fill-custom"
            onClick={openCustom}
            style={{
              height: 22,
              padding: "0 8px",
              border: "1px dashed var(--pptx-border)",
              borderRadius: 11,
              background: "transparent",
              color: "var(--pptx-muted-foreground)",
              fontSize: 11,
              cursor: "pointer",
            }}
          >
            自定义渐变
          </button>
        </div>
        {customOpen && (
          <div
            style={{
              marginTop: 8,
              padding: 10,
              border: "1px solid var(--pptx-border)",
              borderRadius: 8,
              display: "flex",
              flexDirection: "column",
              gap: 8,
            }}
          >
            <div style={{ ...rowStyle, fontSize: 12, color: "var(--pptx-foreground)" }}>
              <span>从</span>
              <input
                type="color"
                aria-label="渐变起始色"
                value={customFrom}
                onChange={(e) => setCustomFrom(e.target.value)}
                style={{ width: 26, height: 20, padding: 0, border: "1px solid var(--pptx-border)", borderRadius: 4, background: "none", cursor: "pointer" }}
              />
              <span>到</span>
              <input
                type="color"
                aria-label="渐变结束色"
                value={customTo}
                onChange={(e) => setCustomTo(e.target.value)}
                style={{ width: 26, height: 20, padding: 0, border: "1px solid var(--pptx-border)", borderRadius: 4, background: "none", cursor: "pointer" }}
              />
              <span style={{ color: "var(--pptx-muted-foreground)" }}>角度</span>
              {CUSTOM_GRADIENT_ANGLES.map((a) => (
                <button
                  key={a}
                  type="button"
                  aria-label={`角度 ${a} 度`}
                  onClick={() => setCustomAngle(a)}
                  style={{
                    height: 20,
                    padding: "0 6px",
                    border: "none",
                    borderRadius: 4,
                    background: customAngle === a ? "var(--pptx-accent)" : "transparent",
                    color: customAngle === a ? "var(--pptx-primary)" : "var(--pptx-muted-foreground)",
                    fontSize: 11,
                    cursor: "pointer",
                  }}
                >
                  {a}°
                </button>
              ))}
            </div>
            <button type="button" data-testid="kb-slides-bg-fill-custom-apply" onClick={applyCustom} style={{ ...actionBtn, alignSelf: "flex-start" }}>
              应用渐变
            </button>
          </div>
        )}
      </div>
      <div style={{ display: "flex", flexWrap: "wrap", gap: 8 }}>
        {dotFor({ kind: "none" }, "kb-slides-bg-fill-none")}
        <label style={{ ...miniBtn, display: "inline-flex", alignItems: "center" }} data-testid="kb-slides-bg-more-color">
          更多颜色
          {/* 原生取色器包按钮样式:change 仅在取色器关闭时触发一次,不刷爆撤销栈 */}
          <input
            type="color"
            aria-label="更多颜色"
            onChange={(e) => applyFill({ kind: "solid", color: e.target.value }, false)}
            style={{ position: "absolute", inset: 0, width: "100%", height: "100%", opacity: 0, cursor: "pointer" }}
          />
        </label>
      </div>
    </div>
  );

  const currentCss = current ? fillToCss(current, theme) : undefined;
  const isNone = current?.kind === "none";
  const activeBoardId = current?.kind === "board" ? current.boardId : null;

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }} data-testid="kb-slides-bg-fill">
      <div>
        <div style={sectionLabel}>背景</div>
        {/* 颜色填充行:当前色圆点,点击弹层(点外关闭由 Popover click 触发接管) */}
        <div style={rowStyle}>
          <span style={rowLabelText}>颜色填充</span>
          <span style={{ flex: 1 }} />
          <Popover
            trigger="click"
            open={open}
            onOpenChange={(v) => {
              setOpen(v);
              if (!v) setCustomOpen(false);
            }}
            content={menu}
            placement="bottomLeft"
            arrow={false}
          >
            <button
              type="button"
              data-testid="kb-slides-bg-fill-dot"
              aria-label="颜色填充"
              style={{
                width: 22,
                height: 22,
                padding: 0,
                borderRadius: "50%",
                border: "1px solid rgba(0,0,0,0.18)",
                background: isNone
                  ? "linear-gradient(45deg, transparent 45%, #FF4D4F 45% 55%, transparent 55%), #FFFFFF"
                  : currentCss ?? "#FFFFFF",
                cursor: "pointer",
                boxShadow: open ? "0 0 0 2px #FFFFFF, 0 0 0 4px var(--pptx-accent)" : "none",
              }}
            />
          </Popover>
        </div>
      </div>
      {/* 背景板行:16 块预制板横滑缩略卡片;点击=当前页铺板(applyBackgroundBoard),
          当前页板子(boardOfSlide)描边高亮;solid/gradient/none 圆点态见上 */}
      <div>
        <div style={sectionLabel}>背景板</div>
        <style>{".kb-bg-boards-row::-webkit-scrollbar{display:none}.kb-bg-boards-row{scrollbar-width:none}"}</style>
        <div
          className="kb-bg-boards-row"
          data-testid="kb-slides-bg-boards-row"
          style={{ display: "flex", gap: 8, overflowX: "auto", paddingBottom: 2 }}
        >
          {BACKGROUND_BOARDS.map((b) => (
            <BoardCard
              key={b.id}
              board={b}
              theme={theme}
              active={activeBoardId === b.id}
              onClick={() => applyFill({ kind: "board", boardId: b.id }, false)}
            />
          ))}
        </div>
      </div>
      {/* 应用到全部:把当前填充铺到全部页(未选过填充时禁用) */}
      <button
        type="button"
        data-testid="kb-slides-bg-apply-all"
        disabled={!current}
        onClick={() => current && applyFill(current, true)}
        style={{ ...actionBtn, alignSelf: "flex-start", opacity: current ? 1 : 0.5, cursor: current ? "pointer" : "not-allowed" }}
      >
        应用到全部
      </button>
    </div>
  );
}
