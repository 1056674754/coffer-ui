// 从 xlsx 包内解析原生图表定义（drawing anchor + chart*.xml → 中立结构）。
// 只做只读解析：不修改原包，不依赖 Univer Pro，也不引入任何商业授权组件。
// 渲染与主题在 SheetChartLayer / chartTheme 中完成，导出时原包里的 chart XML 由
// xlsxFidelity 的模板回写机制原样保留。
import JSZip from "jszip";
import { XMLParser } from "fast-xml-parser";

export type XlsxChartKind = "bar" | "line" | "area" | "pie" | "doughnut" | "unsupported";

export interface XlsxChartRefDef {
  /** 引用公式（如 '月度总览'!$F$15:$F$20）；解析值时再根据工作簿读取 */
  f?: string;
  /** 内联字面量（无引用公式时） */
  literal?: string;
}

export interface XlsxChartSeriesDef {
  nameRef?: string;
  name?: string;
  catRef?: string;
  valRef?: string;
  /** 散点图等使用 xVal/yVal 字段 */
  xRef?: string;
  yRef?: string;
}

export interface XlsxChartAnchor {
  fromCol: number;
  fromColOff: number;
  fromRow: number;
  fromRowOff: number;
  toCol?: number;
  toColOff?: number;
  toRow?: number;
  toRowOff?: number;
  /** EMU（1 px = 9525 EMU） */
  extCx?: number;
  extCy?: number;
}

export interface XlsxChartDef {
  id: string;
  sheetName: string;
  /** 工作表在 workbook.xml 中的顺序（重命名后仍稳定，用于浮层匹配当前 sheet） */
  sheetIndex: number;
  title?: string;
  titleRef?: string;
  kind: XlsxChartKind;
  /** Excel 原始图表节点名，便于调试/兜底文案 */
  sourceType: string;
  barDir?: "col" | "bar";
  grouping?: string;
  showLegend: boolean;
  series: XlsxChartSeriesDef[];
  anchor: XlsxChartAnchor;
}

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  textNodeName: "#text",
  trimValues: true,
  parseTagValue: false,
  allowBooleanAttributes: true,
});

const asArray = <T = any>(v: any): T[] => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v]);
const num = (v: any, fallback = 0): number => {
  const n = Number(v && typeof v === "object" ? v.val ?? v["#text"] : v);
  return Number.isFinite(n) ? n : fallback;
};
const str = (v: any): string => {
  if (v === undefined || v === null) return "";
  if (typeof v === "string") return v;
  if (typeof v === "number" || typeof v === "boolean") return String(v);
  if (typeof v === "object") {
    if (typeof v["#text"] === "string") return v["#text"];
    return str(v.v ?? v.val ?? "");
  }
  return "";
};

function readText(xml: string): any {
  try {
    return parser.parse(xml);
  } catch {
    return null;
  }
}

/** 解析 drawingml 富文本（图表标题 / 轴标题）为纯字符串 */
function richText(node: any): string {
  if (!node) return "";
  if (typeof node === "string") return node.trim();
  const rich = node.rich ?? node.tx?.rich ?? node;
  const paras = asArray(rich?.["a:p"] ?? rich?.p);
  const out: string[] = [];
  for (const p of paras) {
    const runs = [...asArray(p?.["a:r"] ?? p?.r), ...asArray(p?.["a:fld"] ?? p?.fld)];
    let line = "";
    for (const r of runs) {
      const t = r?.["a:t"] ?? r?.t;
      if (t !== undefined) line += str(t);
    }
    if (!runs.length) {
      const t = p?.["a:t"] ?? p?.t;
      if (t !== undefined) line += str(t);
    }
    if (line) out.push(line);
  }
  return out.join(" ").trim();
}

function relsPathFor(partPath: string): string {
  const idx = partPath.lastIndexOf("/");
  const dir = idx >= 0 ? partPath.slice(0, idx) : "";
  const base = idx >= 0 ? partPath.slice(idx + 1) : partPath;
  return `${dir ? `${dir}/` : ""}_rels/${base}.rels`;
}

/** 按 OPC 规则解析 relationship Target（绝对路径 / 相对当前 part） */
function resolveTarget(sourcePart: string, target: string): string {
  const clean = String(target || "").replace(/\\/g, "/");
  if (clean.startsWith("/")) return clean.replace(/^\/+/, "");
  const dir = sourcePart.includes("/") ? sourcePart.slice(0, sourcePart.lastIndexOf("/")) : "";
  const parts = `${dir ? `${dir}/` : ""}${clean}`.split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (!p || p === ".") continue;
    if (p === "..") out.pop();
    else out.push(p);
  }
  return out.join("/");
}

async function readRels(zip: JSZip, partPath: string): Promise<Map<string, { target: string; type: string }>> {
  const out = new Map<string, { target: string; type: string }>();
  const file = zip.file(relsPathFor(partPath));
  if (!file) return out;
  const xml = readText(await file.async("string"));
  const rels = asArray(xml?.Relationships?.Relationship ?? xml?.Relationships?.relationship);
  for (const rel of rels) {
    const id = String(rel?.Id ?? rel?.id ?? "");
    const target = String(rel?.Target ?? rel?.target ?? "");
    if (!id || !target) continue;
    out.set(id, {
      target: resolveTarget(partPath, target),
      type: String(rel?.Type ?? rel?.type ?? ""),
    });
  }
  return out;
}

function parseAnchor(node: any): XlsxChartAnchor | null {
  if (!node) return null;
  const one = node.oneCellAnchor;
  const two = node.twoCellAnchor;
  const raw = one ?? two;
  if (!raw) return null;
  const from = raw.from ?? {};
  const anchor: XlsxChartAnchor = {
    fromCol: Math.max(0, num(from.col, 0)),
    fromColOff: num(from.colOff, 0),
    fromRow: Math.max(0, num(from.row, 0)),
    fromRowOff: num(from.rowOff, 0),
  };
  if (two) {
    const to = raw.to ?? {};
    anchor.toCol = Math.max(0, num(to.col, 0));
    anchor.toColOff = num(to.colOff, 0);
    anchor.toRow = Math.max(0, num(to.row, 0));
    anchor.toRowOff = num(to.rowOff, 0);
  }
  const ext = raw.ext;
  if (ext) {
    anchor.extCx = Math.max(0, num(ext.cx, 0));
    anchor.extCy = Math.max(0, num(ext.cy, 0));
  }
  return anchor;
}

function readRef(node: any, kind: "strRef" | "numRef"): string | undefined {
  const ref = node?.[kind];
  const f = ref?.f;
  if (f === undefined || f === null) return undefined;
  return str(f).trim() || undefined;
}

function readSeries(ser: any): XlsxChartSeriesDef {
  const out: XlsxChartSeriesDef = {};
  if (ser?.tx?.strRef?.f !== undefined) out.nameRef = str(ser.tx.strRef.f).trim();
  else if (ser?.tx?.v !== undefined) out.name = str(ser.tx.v).trim();
  const catRef = readRef(ser?.cat, "strRef") ?? readRef(ser?.cat, "numRef");
  if (catRef) out.catRef = catRef;
  const valRef = readRef(ser?.val, "numRef") ?? readRef(ser?.val, "strRef");
  if (valRef) out.valRef = valRef;
  const xRef = readRef(ser?.xVal, "numRef") ?? readRef(ser?.xVal, "strRef");
  const yRef = readRef(ser?.yVal, "numRef") ?? readRef(ser?.yVal, "strRef");
  if (xRef) out.xRef = xRef;
  if (yRef) out.yRef = yRef;
  return out;
}

function chartKindOf(sourceType: string): XlsxChartKind {
  switch (sourceType) {
    case "barChart":
    case "bar3DChart":
      return "bar";
    case "lineChart":
    case "line3DChart":
      return "line";
    case "areaChart":
    case "area3DChart":
      return "area";
    case "pieChart":
    case "pie3DChart":
    case "ofPieChart":
      return "pie";
    case "doughnutChart":
      return "doughnut";
    default:
      return "unsupported";
  }
}

function parseChartXml(xml: any, defBase: Omit<XlsxChartDef, "kind" | "sourceType" | "showLegend" | "series">): XlsxChartDef | null {
  const chart = xml?.chartSpace?.chart ?? xml?.chart ?? null;
  if (!chart) return null;
  const plotArea = chart.plotArea ?? {};
  const chartKeys = Object.keys(plotArea).filter((k) => /Chart$/.test(k) && plotArea[k] && typeof plotArea[k] === "object");
  const sourceType = chartKeys[0] ?? "";
  if (!sourceType) return null;
  const plot = plotArea[sourceType] ?? {};

  let title = richText(chart.title);
  let titleRef: string | undefined;
  if (!title && chart.title?.tx?.strRef?.f !== undefined) {
    titleRef = str(chart.title.tx.strRef.f).trim() || undefined;
  }

  const showLegend = chart.legend !== undefined && chart.legend !== null && chart.legend !== "";
  const kind = chartKindOf(sourceType);
  const series = asArray(plot.ser).map(readSeries);
  const groupingRaw = plot.grouping?.val;
  const barDirRaw = plot.barDir?.val;
  return {
    ...defBase,
    title: title || undefined,
    titleRef,
    kind,
    sourceType,
    barDir: barDirRaw === "bar" ? "bar" : barDirRaw === "col" ? "col" : undefined,
    grouping: groupingRaw !== undefined ? String(groupingRaw) : undefined,
    showLegend,
    series,
  };
}

/** 工作表 rels 里的 drawing 关系（标准 Type 以 /drawing 结尾；兼容简写和仅 Target 命中的旧包） */
function isDrawingRel(rel: { target: string; type: string }): boolean {
  return /drawing$/i.test(rel.type) || /(^|\/)drawings\/[^/]+\.xml$/i.test(rel.target);
}

/**
 * 解析 xlsx 字节里的所有原生图表（按工作表顺序、drawing anchor 顺序）。
 * 解析失败或没有图表时返回空数组，绝不抛出异常影响表格打开。
 *
 * 性能约束：
 * - 包里根本没有 xl/charts/ 时直接短路，不读 workbook.xml，更不读任何 sheet XML；
 * - 有图表时只走「sheet rels → drawing rels → chart XML」，不再解压/解析整张
 *   数据表 sheet XML 去找 <drawing>，因此 200k 行大表有/无图表都不会阻塞主线程。
 */
export async function parseXlsxCharts(bytes: Uint8Array): Promise<XlsxChartDef[]> {
  try {
    const zip = await JSZip.loadAsync(bytes);
    const hasChartPart = Object.keys(zip.files).some((name) => /^xl\/charts\/[^/]+\.xml$/i.test(name));
    if (!hasChartPart) return [];
    const wbFile = zip.file("xl/workbook.xml");
    if (!wbFile) return [];
    const wbXml = readText(await wbFile.async("string"));
    const sheetNodes = asArray(wbXml?.workbook?.sheets?.sheet ?? wbXml?.sheets?.sheet);
    if (!sheetNodes.length) return [];
    const wbRels = await readRels(zip, "xl/workbook.xml");

    const out: XlsxChartDef[] = [];
    let seq = 0;
    for (let sheetIdx = 0; sheetIdx < sheetNodes.length; sheetIdx += 1) {
      const sheetNode = sheetNodes[sheetIdx];
      const sheetName = String(sheetNode?.name ?? "").trim() || `Sheet${sheetIdx + 1}`;
      const rid = String(sheetNode?.["r:id"] ?? sheetNode?.id ?? "");
      const sheetPath = wbRels.get(rid)?.target;
      if (!sheetPath) continue;
      // 只有存在 sheet 文件本身时才继续；随后只看 sheet 关系里的 drawing，
      // 不读取 sheet XML（大表 14MB+ 的 XML 解析正是此前的主要卡顿来源）。
      if (!zip.file(sheetPath)) continue;
      const sheetRels = await readRels(zip, sheetPath);
      const drawingPaths: string[] = [];
      for (const rel of sheetRels.values()) {
        if (isDrawingRel(rel) && zip.file(rel.target)) drawingPaths.push(rel.target);
      }
      for (const drawingPath of drawingPaths) {
        const drawingFile = zip.file(drawingPath);
        if (!drawingFile) continue;
        const drawingXml = readText(await drawingFile.async("string"));
        const root = drawingXml?.wsDr ?? drawingXml?.xdr?.wsDr ?? drawingXml ?? {};
        const anchors = [
          ...asArray(root.oneCellAnchor).map((n) => ({ node: n, two: false })),
          ...asArray(root.twoCellAnchor).map((n) => ({ node: n, two: true })),
        ];
        if (!anchors.length) continue;
        const drawingRels = await readRels(zip, drawingPath);
        for (const { node, two } of anchors) {
          const anchor = parseAnchor(two ? { twoCellAnchor: node } : { oneCellAnchor: node });
          if (!anchor) continue;
          const frame = node?.graphicFrame;
          if (!frame) continue;
          const graphicData = frame?.["a:graphic"]?.["a:graphicData"] ?? frame?.graphic?.graphicData;
          const chartRefNode = graphicData?.["c:chart"] ?? graphicData?.chart;
          if (!chartRefNode) continue;
          const chartRid = String(chartRefNode["r:id"] ?? chartRefNode.id ?? "");
          if (!chartRid) continue;
          const chartPath = drawingRels.get(chartRid)?.target;
          if (!chartPath) continue;
          const chartFile = zip.file(chartPath);
          if (!chartFile) continue;
          const chartXml = readText(await chartFile.async("string"));
          seq += 1;
          const def = parseChartXml(chartXml, {
            id: `chart-${seq}`,
            sheetName,
            sheetIndex: sheetIdx,
            anchor,
          });
          if (def) out.push(def);
        }
      }
    }
    return out;
  } catch (err) {
    console.warn("[chart] parse xlsx charts failed", err);
    return [];
  }
}
