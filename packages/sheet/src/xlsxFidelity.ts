// XLSX 保真层：读取 xlsx 包内的样式/列宽/行高/合并/冻结/网格线等，并在导出时基于原包回写，
// 从而保留主题样式、条件格式、图表与绘图等 Univer 快照本身不承载的内容。
import JSZip from "jszip";
import { XMLParser } from "fast-xml-parser";
import type { UniverWorkbookSnapshot } from "./workbookSnapshot.js";
import { parseXlsxConditionalFormatting, parseXlsxDxfs, type XlsxCfRule } from "./xlsxConditionalFormatting.js";

export type XlsxCellStyle = {
  ff?: string;
  fs?: number;
  bl?: number;
  it?: number;
  ul?: { s: number };
  st?: { s: number };
  cl?: { rgb?: string };
  bg?: { rgb?: string };
  bd?: { t?: any; r?: any; b?: any; l?: any };
  ht?: number;
  vt?: number;
  tb?: number;
  n?: { pattern: string };
  [k: string]: unknown;
};

export type XlsxSheetExtras = {
  cellStyles?: Record<string, XlsxCellStyle>;
  columnData?: Record<number, { w?: number }>;
  rowData?: Record<number, { h?: number }>;
  merges?: Array<{ startRow: number; startColumn: number; endRow: number; endColumn: number }>;
  freeze?: { xSplit: number; ySplit: number; startRow: number; startColumn: number };
  showGridlines?: number;
  tabColor?: string;
  rowCount?: number;
  columnCount?: number;
  conditionalFormattingCount?: number;
  conditionalFormatting?: XlsxCfRule[];
  conditionalFormattingWarnings?: string[];
  chartCount?: number;
  /** 原始 XML 里的公式单元格（含无缓存值的公式），SheetJS 可能整格丢弃。 */
  formulas?: Record<string, { f: string; v?: string | number | boolean }>;
};

export type XlsxExtras = {
  sheets?: Record<string, XlsxSheetExtras>;
};

const parser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  textNodeName: "#text",
  trimValues: true,
  parseTagValue: false,
  allowBooleanAttributes: true,
});

const asArray = <T = any>(v: any): T[] => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v]);
const attr = (tag: string, name: string): string | undefined => {
  const m = new RegExp(`\\b${name}="([^"]*)"`, "i").exec(tag);
  return m ? m[1] : undefined;
};
const num = (v: any, fallback = 0) => {
  const n = Number(v && typeof v === "object" ? v.val ?? v["#text"] : v);
  return Number.isFinite(n) ? n : fallback;
};
const flag = (v: any): boolean => {
  if (v === undefined || v === null || v === false) return false;
  if (typeof v === "string") return v !== "0" && v !== "false";
  if (typeof v === "object") return flag(v.val ?? v["#text"] ?? "");
  return Boolean(v);
};
const escXml = (s: string) =>
  String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");

function colorToCss(c: any): string | undefined {
  if (!c) return undefined;
  if (typeof c === "string") return c;
  const raw = c.rgb ?? c.color?.rgb;
  if (raw) {
    let s = String(raw).trim();
    if (/^[0-9a-f]{8}$/i.test(s)) s = s.slice(2);
    if (/^[0-9a-f]{6}$/i.test(s)) return `#${s.toLowerCase()}`;
    return s;
  }
  // 主题色兜底（不解析 theme1.xml 时的 Office 默认主题顺序）
  const themeMap = ["#ffffff", "#000000", "#e7e6e6", "#44546a", "#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47", "#0563c1", "#954f72"];
  if (c.theme !== undefined) {
    const t = num(c.theme, -1);
    const tint = Number(c.tint || 0);
    if (t >= 0 && t < themeMap.length && !tint) return themeMap[t];
    if (t >= 0 && t < themeMap.length) return themeMap[t];
  }
  if (c.indexed !== undefined) {
    const idx = num(c.indexed, -1);
    const indexed: Record<number, string> = { 0: "#000000", 1: "#ffffff", 2: "#ff0000", 3: "#00ff00", 4: "#0000ff", 5: "#ffff00", 6: "#ff00ff", 7: "#00ffff", 8: "#000000", 9: "#ffffff", 64: "#000000" };
    return indexed[idx];
  }
  return undefined;
}

const BORDER_STYLE: Record<string, number> = {
  thin: 1,
  hair: 2,
  dotted: 3,
  dashed: 4,
  dashDot: 5,
  dashDotDot: 6,
  double: 7,
  medium: 8,
  mediumDashed: 9,
  mediumDashDot: 10,
  mediumDashDotDot: 11,
  slantDashDot: 12,
  thick: 13,
};
const H_ALIGN: Record<string, number> = { left: 1, center: 2, centerContinuous: 2, right: 3, justify: 4, distributed: 6, fill: 1 };
const V_ALIGN: Record<string, number> = { top: 1, center: 2, bottom: 3, justify: 2, distributed: 2 };
const BUILTIN_NUMFMT: Record<string, string> = {
  "1": "0",
  "2": "0.00",
  "3": "#,##0",
  "4": "#,##0.00",
  "9": "0%",
  "10": "0.00%",
  "11": "0.00E+00",
  "14": "m/d/yy",
  "15": "d-mmm-yy",
  "16": "d-mmm",
  "17": "mmm-yy",
  "18": "h:mm AM/PM",
  "19": "h:mm:ss AM/PM",
  "20": "h:mm",
  "21": "h:mm:ss",
  "22": "m/d/yy h:mm",
  "37": "#,##0 ;(#,##0)",
  "38": "#,##0 ;[Red](#,##0)",
  "39": "#,##0.00;(#,##0.00)",
  "40": "#,##0.00;[Red](#,##0.00)",
  "45": "mm:ss",
  "46": "[h]:mm:ss",
  "47": "mmss.0",
  "48": "##0.0E+0",
  "49": "@",
};

function borderSide(side: any) {
  if (!side || typeof side !== "object") return undefined;
  const st = side.style;
  if (!st || st === "none") return undefined;
  const s = BORDER_STYLE[String(st)] ?? 1;
  const cl = colorToCss(side.color) || "#d0d7de";
  return { s, cl: { rgb: cl } };
}

type ParsedStyles = {
  styleObjects: Array<XlsxCellStyle | undefined>;
  raw: any;
  dxfs: Array<Record<string, any>>;
  counts: { numFmts: number; fonts: number; fills: number; borders: number; cellXfs: number };
};

function parseStyles(styleSheet: any): ParsedStyles {
  const styleObjects: Array<XlsxCellStyle | undefined> = [];
  if (!styleSheet) return { styleObjects, raw: {}, dxfs: [], counts: { numFmts: 0, fonts: 0, fills: 0, borders: 0, cellXfs: 0 } };
  const numFmtMap: Record<string, string> = {};
  const numFmtsRaw = asArray(styleSheet.numFmts?.numFmt);
  for (const nf of numFmtsRaw) {
    if (nf && nf.numFmtId !== undefined && nf.formatCode !== undefined) numFmtMap[String(nf.numFmtId)] = String(nf.formatCode);
  }
  const fonts = asArray(styleSheet.fonts?.font);
  const fills = asArray(styleSheet.fills?.fill);
  const borders = asArray(styleSheet.borders?.border);
  const xfs = asArray(styleSheet.cellXfs?.xf);

  const parsedFonts = fonts.map((f: any) => {
    const out: XlsxCellStyle = {};
    if (f) {
      const name = f.name?.val ?? f.name?.["#text"];
      if (name) out.ff = String(name);
      const sz = f.sz?.val ?? f.sz;
      if (sz !== undefined) out.fs = num(sz, 11);
      if (flag(f.b)) out.bl = 1;
      if (flag(f.i)) out.it = 1;
      if (f.u !== undefined && flag(f.u)) out.ul = { s: 1 };
      if (f.strike !== undefined && flag(f.strike)) out.st = { s: 1 };
      const cl = colorToCss(f.color);
      if (cl) out.cl = { rgb: cl };
    }
    return out;
  });
  const parsedFills = fills.map((f: any) => {
    const pf = f?.patternFill;
    if (!pf || typeof pf !== "object") return undefined;
    const pt = pf.patternType;
    if (!pt || pt === "none" || pt === "gray125") return undefined;
    const cl = colorToCss(pf.fgColor) || colorToCss(pf.bgColor);
    if (!cl) return undefined;
    return { bg: { rgb: cl } } as XlsxCellStyle;
  });
  const parsedBorders = borders.map((b: any) => {
    if (!b || typeof b !== "object") return undefined;
    const bd: any = {};
    const t = borderSide(b.top);
    const r = borderSide(b.right);
    const bo = borderSide(b.bottom);
    const l = borderSide(b.left);
    if (t) bd.t = t;
    if (r) bd.r = r;
    if (bo) bd.b = bo;
    if (l) bd.l = l;
    return Object.keys(bd).length ? ({ bd } as XlsxCellStyle) : undefined;
  });

  xfs.forEach((xf: any, index: number) => {
    if (!xf || typeof xf !== "object") {
      styleObjects[index] = undefined;
      return;
    }
    const st: XlsxCellStyle = {};
    const font = parsedFonts[Number(xf.fontId ?? 0)];
    if (font) Object.assign(st, font);
    const fill = parsedFills[Number(xf.fillId ?? 0)];
    if (fill?.bg) st.bg = fill.bg;
    const border = parsedBorders[Number(xf.borderId ?? 0)];
    if (border?.bd) st.bd = border.bd;
    const nfId = String(xf.numFmtId ?? "0");
    if (nfId !== "0") {
      const pattern = numFmtMap[nfId] ?? BUILTIN_NUMFMT[nfId];
      if (pattern && pattern !== "General") st.n = { pattern };
    }
    const al = xf.alignment;
    if (al && typeof al === "object") {
      const h = H_ALIGN[String(al.horizontal ?? "")];
      if (h) st.ht = h;
      const v = V_ALIGN[String(al.vertical ?? "")];
      if (v) st.vt = v;
      if (flag(al.wrapText)) st.tb = 3;
    }
    styleObjects[index] = Object.keys(st).length ? st : undefined;
  });
  return {
    styleObjects,
    raw: styleSheet,
    dxfs: parseXlsxDxfs(styleSheet.dxfs?.dxf),
    counts: {
      numFmts: numFmtsRaw.length,
      fonts: fonts.length,
      fills: fills.length,
      borders: borders.length,
      cellXfs: xfs.length,
    },
  };
}

function colPx(width: number) {
  return Math.max(8, Math.round(width * 7 + 5));
}
function widthFromPx(px: number) {
  return Math.max(1, (px - 5) / 7);
}

/** 解析 xlsx 包内的保真元信息；非 xlsx（缺 zip 结构）时返回空对象。 */
export async function parseXlsxExtras(input: ArrayBuffer | Uint8Array): Promise<XlsxExtras> {
  try {
    const zip = await JSZip.loadAsync(input);
    const stylesFile = zip.file("xl/styles.xml");
    const wbFile = zip.file("xl/workbook.xml");
    if (!wbFile) return { sheets: {} };
    const wb = parser.parse(await wbFile.async("string"))?.workbook;
    const sheetsRaw = asArray(wb?.sheets?.sheet);
    if (!sheetsRaw.length) return { sheets: {} };
    const relsFile = zip.file("xl/_rels/workbook.xml.rels");
    const relTarget: Record<string, string> = {};
    if (relsFile) {
      const rels = asArray(parser.parse(await relsFile.async("string"))?.Relationships?.Relationship);
      for (const r of rels) {
        if (r && r.Id && r.Target) {
          let t = String(r.Target);
          t = t.replace(/^\/+/, "");
          if (!t.startsWith("xl/")) t = `xl/${t}`;
          relTarget[String(r.Id)] = t;
        }
      }
    }
    const parsedStyles = parseStyles(stylesFile ? parser.parse(await stylesFile.async("string"))?.styleSheet : null);
    const out: XlsxExtras = { sheets: {} };
    for (const sh of sheetsRaw) {
      if (!sh) continue;
      const name = String(sh.name ?? "");
      if (!name) continue;
      const rid = sh["r:id"] ?? sh.id;
      const target = rid ? relTarget[String(rid)] : undefined;
      const sheetFile = target ? zip.file(target) : undefined;
      const extra: XlsxSheetExtras = {};
      if (sheetFile) {
        const xml = await sheetFile.async("string");
        // 单元格样式索引
        const cellStyles: Record<string, XlsxCellStyle> = {};
        let maxDataRow = -1;
        let maxDataCol = -1;
        const cellTags = xml.match(/<c\b[^>]*>/g) || [];
        for (const tag of cellTags) {
          const ref = attr(tag, "r");
          const pos = ref ? parseRef(ref) : null;
          if (pos) {
            maxDataRow = Math.max(maxDataRow, pos.r);
            maxDataCol = Math.max(maxDataCol, pos.c);
          }
          const s = attr(tag, "s");
          if (!ref || s === undefined) continue;
          const st = parsedStyles.styleObjects[Number(s)];
          if (st) cellStyles[ref] = st;
        }
        if (Object.keys(cellStyles).length) extra.cellStyles = cellStyles;
        // 公式单元格（SheetJS 会丢弃无缓存值 <v/> 的公式格，这里从 XML 补回）
        const formulas: Record<string, { f: string; v?: string | number | boolean }> = {};
        const decodeXml = (v: string) =>
          String(v)
            .replace(/&lt;/g, "<")
            .replace(/&gt;/g, ">")
            .replace(/&quot;/g, '"')
            .replace(/&apos;/g, "'")
            .replace(/&amp;/g, "&");
        const cellBlocks = xml.match(/<c\b[^>]*>[\s\S]*?<\/c>/g) || [];
        for (const block of cellBlocks) {
          const openTag = block.slice(0, block.indexOf(">") + 1);
          const ref = attr(openTag, "r");
          if (!ref) continue;
          const fm = /<f\b[^>]*>([\s\S]*?)<\/f>/.exec(block);
          if (!fm) continue;
          let f = decodeXml(fm[1]).trim();
          if (!f) continue;
          if (f.startsWith("=")) f = f.slice(1);
          const vm = /<v\b[^>]*>([\s\S]*?)<\/v>/.exec(block);
          const rawV = vm ? decodeXml(vm[1]) : "";
          let v: string | number | boolean | undefined;
          if (rawV !== "") {
            const tAttr = attr(openTag, "t") || "";
            if (tAttr === "str" || tAttr === "inlineStr" || tAttr === "s") v = rawV;
            else if (tAttr === "b") v = rawV === "1" || rawV === "true";
            else {
              const n = Number(rawV);
              v = Number.isFinite(n) ? n : rawV;
            }
          }
          formulas[ref] = v === undefined ? { f } : { f, v };
        }
        if (Object.keys(formulas).length) extra.formulas = formulas;
        // 列宽
        const cols: Record<number, { w?: number }> = {};
        for (const tag of xml.match(/<col\b[^>]*>/g) || []) {
          const min = Number(attr(tag, "min") || 0);
          const max = Number(attr(tag, "max") || min);
          const wAttr = attr(tag, "width");
          if (!min || !wAttr) continue;
          const w = colPx(Number(wAttr));
          const hidden = attr(tag, "hidden") === "1" || attr(tag, "hidden") === "true";
          for (let c = min; c <= Math.min(max, min + 200); c++) {
            if (hidden) continue;
            cols[c - 1] = { w };
          }
        }
        if (Object.keys(cols).length) extra.columnData = cols;
        // 行高
        const rows: Record<number, { h?: number }> = {};
        for (const tag of xml.match(/<row\b[^>]*>/g) || []) {
          const r = Number(attr(tag, "r") || 0);
          const ht = attr(tag, "ht");
          if (!r || !ht) continue;
          if (attr(tag, "hidden") === "1" || attr(tag, "hidden") === "true") continue;
          rows[r - 1] = { h: Math.max(12, Math.round(Number(ht) * (96 / 72))) };
        }
        if (Object.keys(rows).length) extra.rowData = rows;
        // 合并
        const merges: NonNullable<XlsxSheetExtras["merges"]> = [];
        for (const tag of xml.match(/<mergeCell\b[^>]*>/g) || []) {
          const ref = attr(tag, "ref");
          if (!ref) continue;
          const [a, b] = ref.split(":");
          const pa = /^([A-Z]+)(\d+)$/i.exec(a || "");
          const pb = /^([A-Z]+)(\d+)$/i.exec(b || a || "");
          if (!pa || !pb) continue;
          const colNum = (s: string) => [...s.toUpperCase()].reduce((acc, ch) => acc * 26 + ch.charCodeAt(0) - 64, 0) - 1;
          merges.push({
            startRow: Number(pa[2]) - 1,
            startColumn: colNum(pa[1]),
            endRow: Number(pb[2]) - 1,
            endColumn: colNum(pb[1]),
          });
        }
        if (merges.length) extra.merges = merges;
        // 冻结与网格线、标签色
        const viewTag = (xml.match(/<sheetView\b[^>]*>/) || [])[0] || "";
        if (attr(viewTag, "showGridLines") === "0" || attr(viewTag, "showGridLines") === "false") extra.showGridlines = 0;
        const pane = (xml.match(/<pane\b[^>]*\/?>/) || [])[0] || "";
        const xs = Number(attr(pane, "xSplit") || 0);
        const ys = Number(attr(pane, "ySplit") || 0);
        if (xs > 0 || ys > 0) {
          extra.freeze = { xSplit: xs, ySplit: ys, startRow: ys > 0 ? ys : -1, startColumn: xs > 0 ? xs : 0 };
        }
        const tab = (xml.match(/<tabColor\b[^>]*\/?>/) || [])[0] || "";
        const tc = colorToCss({ rgb: attr(tab, "rgb"), theme: attr(tab, "theme"), indexed: attr(tab, "indexed") });
        if (tc) extra.tabColor = tc;
        const cfCount = (xml.match(/<conditionalFormatting\b/g) || []).length;
        if (cfCount) extra.conditionalFormattingCount = cfCount;
        const chartCount = (xml.match(/<drawing\b/g) || []).length;
        if (chartCount) extra.chartCount = chartCount;
        const dim = xml.match(/<dimension\b[^>]*ref="([^"]+)"/);
        if (dim) {
          const [a, b] = dim[1].split(":");
          const pb = /^([A-Z]+)(\d+)$/i.exec(b || a || "");
          if (pb) {
            extra.rowCount = Number(pb[2]);
            extra.columnCount = [...pb[1].toUpperCase()].reduce((acc, ch) => acc * 26 + ch.charCodeAt(0) - 64, 0);
          }
        }
        if (cfCount) {
          const cf = parseXlsxConditionalFormatting(xml, parsedStyles.dxfs, {
            maxRows: Math.max(1, maxDataRow + 1, extra.rowCount || 0),
            maxCols: Math.max(1, maxDataCol + 1, extra.columnCount || 0),
          });
          if (cf.rules.length) extra.conditionalFormatting = cf.rules;
          if (cf.warnings.length) extra.conditionalFormattingWarnings = cf.warnings;
        }
      }
      out.sheets![name] = extra;
    }
    return out;
  } catch {
    return { sheets: {} };
  }
}

export function styleSignature(style: any): string {
  if (!style || typeof style !== "object") return "";
  const norm = (v: any): any => {
    if (Array.isArray(v)) return v.map(norm);
    if (v && typeof v === "object") {
      const out: Record<string, any> = {};
      for (const k of Object.keys(v).sort()) {
        const val = norm(v[k]);
        if (val !== undefined && val !== null && val !== "") out[k] = val;
      }
      return out;
    }
    return v;
  };
  return JSON.stringify(norm(style));
}

function colIndexToLetter(c: number) {
  let s = "";
  c += 1;
  while (c > 0) {
    const m = (c - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    c = Math.floor((c - m) / 26);
  }
  return s;
}
function cellRef(r: number, c: number) {
  return `${colIndexToLetter(c)}${r + 1}`;
}
function parseRef(ref: string): { r: number; c: number } | null {
  const m = /^([A-Z]+)(\d+)$/i.exec(ref);
  if (!m) return null;
  return { r: Number(m[2]) - 1, c: [...m[1].toUpperCase()].reduce((acc, ch) => acc * 26 + ch.charCodeAt(0) - 64, 0) - 1 };
}

function argbFromCss(c: string): string {
  const s = String(c || "").trim();
  if (/^#[0-9a-f]{6}$/i.test(s)) return `FF${s.slice(1).toUpperCase()}`;
  if (/^#[0-9a-f]{3}$/i.test(s)) return `FF${s.slice(1).split("").map((x) => x + x).join("").toUpperCase()}`;
  if (/^[0-9a-f]{8}$/i.test(s)) return s.toUpperCase();
  if (/^[0-9a-f]{6}$/i.test(s)) return `FF${s.toUpperCase()}`;
  return "FF000000";
}

class StyleRegistry {
  private signatures = new Map<string, number>();
  /** 同一个样式对象在多行重复出现时直接命中（避免 60 万个格子重复 JSON.stringify 归一化） */
  private objectIds = new WeakMap<object, number>();
  private xfIndex = 0;
  private fontCount = 0;
  private fillCount = 0;
  private borderCount = 0;
  private numFmtCount = 0;
  private numFmtMap = new Map<string, string>();
  private maxNumFmtId = 163;
  private additions = { numFmts: [] as string[], fonts: [] as string[], fills: [] as string[], borders: [] as string[], xfs: [] as string[] };
  private addedFonts = new Map<string, number>();
  private addedFills = new Map<string, number>();
  private addedBorders = new Map<string, number>();

  constructor(private parsed: ParsedStyles) {
    parsed.styleObjects.forEach((st, idx) => {
      const sig = styleSignature(st);
      if (sig && !this.signatures.has(sig)) this.signatures.set(sig, idx);
    });
    this.xfIndex = parsed.counts.cellXfs;
    this.fontCount = parsed.counts.fonts;
    this.fillCount = parsed.counts.fills;
    this.borderCount = parsed.counts.borders;
    this.numFmtCount = parsed.counts.numFmts;
    const raw = parsed.raw || {};
    for (const nf of asArray(raw.numFmts?.numFmt)) {
      if (nf?.numFmtId !== undefined && nf?.formatCode !== undefined) {
        this.numFmtMap.set(String(nf.formatCode), String(nf.numFmtId));
        this.maxNumFmtId = Math.max(this.maxNumFmtId, Number(nf.numFmtId) || 163);
      }
    }
  }

  register(style: XlsxCellStyle | undefined): number {
    if (!style || !Object.keys(style).length) return 0;
    const cached = typeof style === "object" ? this.objectIds.get(style) : undefined;
    if (cached !== undefined) return cached;
    const sig = styleSignature(style);
    const existing = this.signatures.get(sig);
    if (existing !== undefined) {
      if (typeof style === "object") this.objectIds.set(style, existing);
      return existing;
    }
    // 新样式：尽量复用已有的字体/填充/边框，否则追加 XML 条目。
    const def = this.addFont(style);
    const fill = this.addFill(style);
    const border = this.addBorder(style);
    const numFmt = this.addNumFmt(style.n?.pattern);
    const alignAttrs: string[] = [];
    if (style.ht) alignAttrs.push(`horizontal="${style.ht === 2 ? "center" : style.ht === 3 ? "right" : style.ht === 4 || style.ht === 5 ? "justify" : style.ht === 6 ? "distributed" : "left"}"`);
    if (style.vt) alignAttrs.push(`vertical="${style.vt === 1 ? "top" : style.vt === 3 ? "bottom" : "center"}"`);
    if (style.tb === 3) alignAttrs.push(`wrapText="1"`);
    const align = alignAttrs.length ? `<alignment ${alignAttrs.join(" ")}/>` : "";
    const xf = `<xf numFmtId="${numFmt}" fontId="${def}" fillId="${fill}" borderId="${border}" xfId="0" applyFont="1" applyFill="1" applyBorder="1"${align ? ' applyAlignment="1"' : ""}>${align}</xf>`;
    const id = this.xfIndex++;
    this.additions.xfs.push(xf);
    this.signatures.set(sig, id);
    if (typeof style === "object") this.objectIds.set(style, id);
    return id;
  }

  private addFont(style: XlsxCellStyle): number {
    const def = { ...(style.ff ? { ff: style.ff } : {}), ...(style.fs ? { fs: style.fs } : {}), bl: style.bl ? 1 : 0, it: style.it ? 1 : 0, ul: style.ul ? 1 : 0, st: style.st ? 1 : 0, cl: style.cl?.rgb || "" };
    const key = JSON.stringify(def);
    const had = this.addedFonts.get(key);
    if (had !== undefined) return had;
    const id = this.fontCount++;
    const parts = [`<sz val="${Number(style.fs) || 11}"/>`];
    if (style.cl?.rgb) parts.push(`<color rgb="${argbFromCss(style.cl.rgb)}"/>`);
    parts.push(`<name val="${escXml(String(style.ff || "Calibri"))}"/>`);
    if (style.bl) parts.push("<b/>");
    if (style.it) parts.push("<i/>");
    if (style.ul) parts.push("<u/>");
    if (style.st) parts.push("<strike/>");
    this.additions.fonts.push(`<font>${parts.join("")}</font>`);
    this.addedFonts.set(key, id);
    return id;
  }
  private addFill(style: XlsxCellStyle): number {
    if (!style.bg?.rgb) return 0;
    const key = String(style.bg.rgb);
    const had = this.addedFills.get(key);
    if (had !== undefined) return had;
    const id = this.fillCount++;
    this.additions.fills.push(`<fill><patternFill patternType="solid"><fgColor rgb="${argbFromCss(key)}"/><bgColor indexed="64"/></patternFill></fill>`);
    this.addedFills.set(key, id);
    return id;
  }
  private addBorder(style: XlsxCellStyle): number {
    const bd = style.bd;
    if (!bd) return 0;
    const sideName: Record<number, string> = { 1: "thin", 2: "hair", 3: "dotted", 4: "dashed", 5: "dashDot", 6: "dashDotDot", 7: "double", 8: "medium", 9: "mediumDashed", 10: "mediumDashDot", 11: "mediumDashDotDot", 12: "slantDashDot", 13: "thick" };
    const sideXml = (s: any) => (s ? `<color rgb="${argbFromCss(s.cl?.rgb || "#000000")}"/>` : "");
    const sides = ["top", "left", "bottom", "right"];
    const key = JSON.stringify(bd);
    const had = this.addedBorders.get(key);
    if (had !== undefined) return had;
    const id = this.borderCount++;
    const body = sides
      .map((side) => {
        const s = (bd as any)[side === "top" ? "t" : side === "left" ? "l" : side === "bottom" ? "b" : "r"];
        if (!s) return `<${side}/>`;
        return `<${side} style="${sideName[Number(s.s)] || "thin"}">${sideXml(s)}</${side}>`;
      })
      .join("");
    this.additions.borders.push(`<border>${body}</border>`);
    this.addedBorders.set(key, id);
    return id;
  }
  private addNumFmt(pattern?: string): string {
    if (!pattern || pattern === "General") return "0";
    const existing = this.numFmtMap.get(pattern);
    if (existing) return existing;
    for (const [id, p] of Object.entries(BUILTIN_NUMFMT)) if (p === pattern) return id;
    const id = String(++this.maxNumFmtId);
    this.numFmtMap.set(pattern, id);
    this.additions.numFmts.push(`<numFmt numFmtId="${id}" formatCode="${escXml(pattern)}"/>`);
    this.numFmtCount++;
    return id;
  }

  patchStylesXml(xml: string): string {
    let out = xml;
    const patch = (tag: string, count: number, add: string[]) => {
      if (!add.length) return;
      const re = new RegExp(`<${tag}([^>]*?)(?:/>|>([\\s\\S]*?)</${tag}>)`);
      const m = out.match(re);
      if (m) {
        const attrs = (m[1] || "").replace(/\bcount="[^"]*"/, "").trim();
        const body = (m[2] || "") + add.join("");
        out = out.replace(m[0], `<${tag}${attrs ? " " + attrs : ""} count="${count}">${body}</${tag}>`);
      } else {
        out = out.replace("</styleSheet>", `<${tag} count="${count}">${add.join("")}</${tag}></styleSheet>`);
      }
    };
    patch("numFmts", this.parsed.counts.numFmts + this.additions.numFmts.length, this.additions.numFmts);
    patch("fonts", this.parsed.counts.fonts + this.additions.fonts.length, this.additions.fonts);
    patch("fills", this.parsed.counts.fills + this.additions.fills.length, this.additions.fills);
    patch("borders", this.parsed.counts.borders + this.additions.borders.length, this.additions.borders);
    patch("cellXfs", this.parsed.counts.cellXfs + this.additions.xfs.length, this.additions.xfs);
    return out;
  }
}

type SheetBounds = { maxR: number; maxC: number };

function rowXmlOf(
  r: number,
  cells: Record<string, any>,
  rowData: Record<string, any>,
  styleRegistry: StyleRegistry,
  bounds: SheetBounds,
): string | null {
  const colIds = Object.keys(cells || {})
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  if (!colIds.length) return null;
  const h = Number(rowData[r]?.h);
  const rowAttr = h ? ` ht="${((h * 72) / 96).toFixed(2)}" customHeight="1"` : "";
  const parts: string[] = [];
  for (const c of colIds) {
    const cell = cells[c];
    if (!cell) continue;
    if (r + 1 > bounds.maxR) bounds.maxR = r + 1;
    if (c + 1 > bounds.maxC) bounds.maxC = c + 1;
    const styleId = styleRegistry.register(cell.s as XlsxCellStyle | undefined);
    const sAttr = styleId > 0 ? ` s="${styleId}"` : "";
    const ref = cellRef(r, c);
    if (cell.f) {
      const f = String(cell.f).replace(/^=/, "");
      const v = cell.v;
      let tAttr = "";
      let vTag = "";
      if (typeof v === "string") {
        tAttr = ` t="str"`;
        vTag = `<v>${escXml(v)}</v>`;
      } else if (typeof v === "boolean") {
        tAttr = ` t="b"`;
        vTag = `<v>${v ? 1 : 0}</v>`;
      } else if (typeof v === "number" && Number.isFinite(v)) {
        vTag = `<v>${v}</v>`;
      } else {
        vTag = `<v>0</v>`;
      }
      parts.push(`<c r="${ref}"${sAttr}${tAttr}><f>${escXml(f)}</f>${vTag}</c>`);
    } else if (typeof cell.v === "number" && Number.isFinite(cell.v)) {
      parts.push(`<c r="${ref}"${sAttr}><v>${cell.v}</v></c>`);
    } else if (typeof cell.v === "boolean") {
      parts.push(`<c r="${ref}"${sAttr} t="b"><v>${cell.v ? 1 : 0}</v></c>`);
    } else if (cell.v !== undefined && cell.v !== null) {
      parts.push(`<c r="${ref}"${sAttr} t="inlineStr"><is><t xml:space="preserve">${escXml(String(cell.v))}</t></is></c>`);
    }
  }
  return parts.length ? `<row r="${r + 1}"${rowAttr}>${parts.join("")}</row>` : null;
}

function sortedRowIds(cellData: Record<string, any>): number[] {
  return Object.keys(cellData || {})
    .map(Number)
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
}

function sheetBoundsOf(sheet: any, merges: any[]): SheetBounds {
  const cellData = sheet.cellData || {};
  const bounds: SheetBounds = { maxR: 0, maxC: 0 };
  for (const rKey of Object.keys(cellData)) {
    const r = Number(rKey);
    if (!Number.isFinite(r)) continue;
    const row = cellData[r];
    if (!row) continue;
    for (const cKey of Object.keys(row)) {
      if (row[Number(cKey)]) {
        if (r + 1 > bounds.maxR) bounds.maxR = r + 1;
        if (Number(cKey) + 1 > bounds.maxC) bounds.maxC = Number(cKey) + 1;
      }
    }
  }
  for (const m of merges) {
    bounds.maxR = Math.max(bounds.maxR, Number(m.endRow ?? m.startRow ?? 0) + 1);
    bounds.maxC = Math.max(bounds.maxC, Number(m.endColumn ?? m.startColumn ?? 0) + 1);
  }
  return bounds;
}

function buildSheetXml(sheet: any, styleRegistry: StyleRegistry, bounds?: SheetBounds): string {
  const cellData = sheet.cellData || {};
  const rowData = sheet.rowData || {};
  const b = bounds || { maxR: 0, maxC: 0 };
  const rows: string[] = [];
  for (const r of sortedRowIds(cellData)) {
    const row = rowXmlOf(r, cellData[r] || {}, rowData, styleRegistry, b);
    if (row) rows.push(row);
  }
  return rows.join("");
}

/** 把模板 sheet XML 拆成 <sheetData> 之前的表头与 </sheetData> 之后的表尾；大表数据区不复制 */
function splitSheetXmlParts(xml: string): { head: string; tail: string } | null {
  const start = xml.indexOf("<sheetData");
  if (start < 0) return null;
  const openEnd = xml.indexOf(">", start);
  if (openEnd < 0) return null;
  const selfClosed = xml[openEnd - 1] === "/";
  let tailStart: number;
  if (selfClosed) {
    tailStart = openEnd + 1;
  } else {
    const close = xml.indexOf("</sheetData>", openEnd + 1);
    if (close < 0) return null;
    tailStart = close + "</sheetData>".length;
  }
  return { head: xml.slice(0, start), tail: xml.slice(tailStart) };
}

function patchSheetHeadAndTail(
  parts: { head: string; tail: string },
  sheet: any,
  bounds: SheetBounds,
): { head: string; tail: string } {
  let head = parts.head;
  let tail = parts.tail;
  const merges: any[] = Array.isArray(sheet.mergeData) ? sheet.mergeData : [];
  const dimRef = bounds.maxR > 0 && bounds.maxC > 0 ? `A1:${cellRef(bounds.maxR - 1, bounds.maxC - 1)}` : "A1";
  if (/<dimension\b[^>]*\/>/.test(head)) head = head.replace(/<dimension\b[^>]*\/>/, `<dimension ref="${dimRef}" />`);
  else if (!head.includes("<dimension")) head += `<dimension ref="${dimRef}" />`;
  const colData = (sheet.columnData || {}) as Record<number, { w?: number }>;
  const colIds = Object.keys(colData)
    .map(Number)
    .filter((n) => Number.isFinite(n) && Number(colData[n]?.w) > 0)
    .sort((a, b) => a - b);
  if (colIds.length) {
    const colsXml = colIds.map((c) => `<col min="${c + 1}" max="${c + 1}" width="${widthFromPx(Number(colData[c].w)).toFixed(2)}" customWidth="1"/>`).join("");
    if (/<cols>[\s\S]*?<\/cols>/.test(head)) head = head.replace(/<cols>[\s\S]*?<\/cols>/, `<cols>${colsXml}</cols>`);
    else if (/<cols\b[^>]*\/>/.test(head)) head = head.replace(/<cols\b[^>]*\/>/, `<cols>${colsXml}</cols>`);
    else head = head.replace("</sheetFormatPr>", `</sheetFormatPr><cols>${colsXml}</cols>`);
  }
  const mergeXml = merges.length
    ? `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${cellRef(Number(m.startRow), Number(m.startColumn))}:${cellRef(Number(m.endRow), Number(m.endColumn))}"/>`).join("")}</mergeCells>`
    : "";
  if (/<mergeCells\b[\s\S]*?<\/mergeCells>/.test(tail)) {
    tail = mergeXml ? tail.replace(/<mergeCells\b[\s\S]*?<\/mergeCells>/, mergeXml) : tail.replace(/<mergeCells\b[\s\S]*?<\/mergeCells>/, "");
  } else if (/<mergeCells\b[^>]*\/>/.test(tail)) {
    tail = mergeXml ? tail.replace(/<mergeCells\b[^>]*\/>/, mergeXml) : tail.replace(/<mergeCells\b[^>]*\/>/, "");
  } else if (mergeXml) {
    tail = mergeXml + tail;
  }
  return { head, tail };
}

let crcTable: Uint32Array | null = null;
function crc32Update(state: number, bytes: Uint8Array): number {
  if (!crcTable) {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n += 1) {
      let c = n;
      for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
      t[n] = c >>> 0;
    }
    crcTable = t;
  }
  const table = crcTable;
  let c = state;
  for (let i = 0; i < bytes.length; i += 1) c = table[(c ^ bytes[i]) & 0xff] ^ (c >>> 8);
  return c >>> 0;
}
function crc32Of(bytes: Uint8Array): number {
  return (crc32Update(0xffffffff, bytes) ^ 0xffffffff) >>> 0;
}
const yieldToMain = async () => {
  const sched = (globalThis as any).scheduler;
  if (sched && typeof sched.yield === "function") {
    await sched.yield();
    return;
  }
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
};

let nativeDeflateSupport: boolean | null = null;
/** 原生 CompressionStream("deflate-raw") 压缩（比 JSZip 内置 pako 快一个数量级）；不可用返回 null */
async function nativeDeflateRaw(bytes: Uint8Array): Promise<Uint8Array | null> {
  if (nativeDeflateSupport === false) return null;
  try {
    const CS = (globalThis as any).CompressionStream;
    if (typeof CS === "undefined") {
      nativeDeflateSupport = false;
      return null;
    }
    const cs = new CS("deflate-raw");
    const writer = cs.writable.getWriter();
    const writePromise = (async () => {
      const CHUNK = 4 * 1024 * 1024;
      for (let off = 0; off < bytes.length; off += CHUNK) {
        await writer.write(bytes.subarray(off, Math.min(bytes.length, off + CHUNK)));
      }
      await writer.close();
    })();
    const reader = cs.readable.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
        chunks.push(chunk);
        total += chunk.length;
      }
    }
    await writePromise;
    const out = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      out.set(chunk, offset);
      offset += chunk.length;
    }
    nativeDeflateSupport = true;
    return out;
  } catch {
    nativeDeflateSupport = false;
    return null;
  }
}

type PreparedZipEntry = { method: number; crc: number; csize: number; usize: number; data: Uint8Array };

/** 流式写入 zip 条目：按文本块生成 UTF-8 字节 → 增量 CRC32 → 原生 deflate-raw，避免一次性持有整份大表 XML */
async function createNativeDeflateEntryWriter(): Promise<{
  writeText: (text: string) => Promise<void>;
  finish: () => Promise<PreparedZipEntry>;
} | null> {
  if (nativeDeflateSupport === false) return null;
  try {
    const CS = (globalThis as any).CompressionStream;
    if (typeof CS === "undefined") {
      nativeDeflateSupport = false;
      return null;
    }
    const cs = new CS("deflate-raw");
    const writer = cs.writable.getWriter();
    const encoder = new TextEncoder();
    const chunks: Uint8Array[] = [];
    let total = 0;
    let crc = 0xffffffff;
    let usize = 0;
    const readPromise = (async () => {
      const reader = cs.readable.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (value) {
          const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
          chunks.push(chunk);
          total += chunk.length;
        }
      }
    })();
    readPromise.catch(() => {});
    return {
      async writeText(text: string) {
        if (!text) return;
        const bytes = encoder.encode(text);
        crc = crc32Update(crc, bytes);
        usize += bytes.length;
        await writer.write(bytes);
      },
      async finish() {
        await writer.close();
        await readPromise;
        const data = new Uint8Array(total);
        let offset = 0;
        for (const chunk of chunks) {
          data.set(chunk, offset);
          offset += chunk.length;
        }
        nativeDeflateSupport = true;
        return { method: 8, crc: (crc ^ 0xffffffff) >>> 0, csize: data.length, usize, data };
      },
    };
  } catch {
    nativeDeflateSupport = false;
    return null;
  }
}

function dosDateTime(date?: Date): { time: number; date: number } {
  const d = date instanceof Date && !Number.isNaN(date.getTime()) ? date : new Date();
  const year = Math.max(1980, d.getFullYear());
  return {
    time: (d.getHours() << 11) | (d.getMinutes() << 5) | Math.floor(d.getSeconds() / 2),
    date: ((year - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate(),
  };
}

type ZipOutEntry = {
  nameBytes: Uint8Array;
  method: number;
  crc: number;
  csize: number;
  usize: number;
  date?: Date;
  data: Uint8Array;
};

/**
 * 以模板原 zip 为基础只重写被替换的条目（修改过的 sheet XML / styles.xml），
 * 其余条目（chart XML、drawing、theme、media 等）直接复制原始压缩字节，并用原生
 * CompressionStream 压缩大表 XML。相比 JSZip.generateAsync（纯 JS pako 压 100MB 的
 * sheet XML 要 ~5s），能显著降低保存耗时与主线程/Worker 内存峰值。
 * 不满足条件（ZIP64/条目数超限/原生压缩不可用/模板结构异常）时返回 null 由 JSZip 兜底。
 */
async function writeTempZipFast(
  zip: any,
  replacements: Map<string, PreparedZipEntry>,
): Promise<ArrayBuffer | null> {
  const files = Object.values(zip.files || {}) as any[];
  if (!files.length || files.length > 65535) return null;
  const encoder = new TextEncoder();
  const entries: ZipOutEntry[] = [];
  for (const file of files) {
    const name = String(file.name || "");
    if (!name) continue;
    const nameBytes = encoder.encode(name);
    if (file.dir || name.endsWith("/")) {
      entries.push({ nameBytes, method: 0, crc: 0, csize: 0, usize: 0, date: file.date, data: new Uint8Array(0) });
      continue;
    }
    const replaced = replacements.get(name);
    if (replaced) {
      entries.push({
        nameBytes,
        method: replaced.method,
        crc: replaced.crc,
        csize: replaced.csize,
        usize: replaced.usize,
        date: file.date,
        data: replaced.data,
      });
      continue;
    }
    const zd = file._data;
    const content = zd?.compressedContent;
    if (!zd || content == null) return null;
    const data = content instanceof Uint8Array ? content : content instanceof ArrayBuffer ? new Uint8Array(content) : null;
    if (!data) return null;
    const method = zd.compression?.magic ? zd.compression.magic.charCodeAt(0) : (zd.compressedSize === zd.uncompressedSize ? 0 : 8);
    const crc = Number(zd.crc32) >>> 0;
    const usize = Number(zd.uncompressedSize) >>> 0;
    const csize = data.length;
    if (csize > 0xfffffffe || usize > 0xfffffffe) return null;
    entries.push({ nameBytes, method, crc, csize, usize, date: file.date, data });
  }
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const e of entries) {
    if (e.csize > 0xfffffffe || e.usize > 0xfffffffe || offset > 0xfffffffe) return null;
    const { time, date } = dosDateTime(e.date);
    const local = new Uint8Array(30 + e.nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0800, true);
    lv.setUint16(8, e.method, true);
    lv.setUint16(10, time, true);
    lv.setUint16(12, date, true);
    lv.setUint32(14, e.crc, true);
    lv.setUint32(18, e.csize, true);
    lv.setUint32(22, e.usize, true);
    lv.setUint16(26, e.nameBytes.length, true);
    lv.setUint16(28, 0, true);
    local.set(e.nameBytes, 30);
    parts.push(local, e.data);
    const cd = new Uint8Array(46 + e.nameBytes.length);
    const cv = new DataView(cd.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, e.method, true);
    cv.setUint16(12, time, true);
    cv.setUint16(14, date, true);
    cv.setUint32(16, e.crc, true);
    cv.setUint32(20, e.csize, true);
    cv.setUint32(24, e.usize, true);
    cv.setUint16(28, e.nameBytes.length, true);
    cv.setUint16(30, 0, true);
    cv.setUint16(32, 0, true);
    cv.setUint16(34, 0, true);
    cv.setUint16(36, 0, true);
    cv.setUint32(38, 0, true);
    cv.setUint32(42, offset, true);
    cd.set(e.nameBytes, 46);
    central.push(cd);
    offset += local.length + e.data.length;
  }
  const centralSize = central.reduce((a, c) => a + c.length, 0);
  if (offset > 0xfffffffe || centralSize > 0xfffffffe) return null;
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(4, 0, true);
  ev.setUint16(6, 0, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  ev.setUint16(20, 0, true);
  const total = offset + centralSize + eocd.length;
  const out = new Uint8Array(total);
  let pos = 0;
  for (const p of parts) {
    out.set(p, pos);
    pos += p.length;
  }
  for (const c of central) {
    out.set(c, pos);
    pos += c.length;
  }
  out.set(eocd, pos);
  return out.buffer;
}

async function exportViaTemplate(snapshot: UniverWorkbookSnapshot, template: ArrayBuffer | Uint8Array): Promise<ArrayBuffer | null> {
  const zip = await JSZip.loadAsync(template);
  const wbFile = zip.file("xl/workbook.xml");
  const relsFile = zip.file("xl/_rels/workbook.xml.rels");
  const stylesFile = zip.file("xl/styles.xml");
  if (!wbFile || !relsFile) return null;
  const wb = parser.parse(await wbFile.async("string"))?.workbook;
  const sheetsRaw = asArray(wb?.sheets?.sheet);
  const rels = asArray(parser.parse(await relsFile.async("string"))?.Relationships?.Relationship);
  const relTarget: Record<string, string> = {};
  for (const r of rels) {
    if (r && r.Id && r.Target) {
      let t = String(r.Target).replace(/^\/+/, "");
      if (!t.startsWith("xl/")) t = `xl/${t}`;
      relTarget[String(r.Id)] = t;
    }
  }
  const sheetPathByName = new Map<string, string>();
  for (const sh of sheetsRaw) {
    if (!sh) continue;
    const id = String(sh["r:id"] ?? sh.id ?? "");
    const target = relTarget[id];
    if (target) sheetPathByName.set(String(sh.name ?? ""), target);
  }
  const stylesXml = stylesFile ? await stylesFile.async("string") : "";
  const parsedStyles = styleRegistryFromXml(stylesXml);
  const order = snapshot.sheetOrder?.length ? snapshot.sheetOrder : Object.keys(snapshot.sheets);

  // 快速路径：原生 deflate 流式写入 + 只重写变化的条目，内存/耗时都远低于 JSZip pako。
  const canFast = typeof (globalThis as any).CompressionStream !== "undefined" && nativeDeflateSupport !== false;
  if (canFast) {
    try {
      const registry = new StyleRegistry(parsedStyles);
      const prepared = new Map<string, PreparedZipEntry>();
      let fastOk = true;
      for (const sheetId of order) {
        const sheet = snapshot.sheets[sheetId];
        if (!sheet) continue;
        const name = String(sheet.name || "");
        const path = sheetPathByName.get(name);
        if (!path) { fastOk = false; break; }
        const f = zip.file(path);
        if (!f) { fastOk = false; break; }
        const templateXml = await f.async("string");
        const parts = splitSheetXmlParts(templateXml);
        if (!parts) { fastOk = false; break; }
        const merges: any[] = Array.isArray(sheet.mergeData) ? sheet.mergeData : [];
        const bounds = sheetBoundsOf(sheet, merges);
        const patched = patchSheetHeadAndTail(parts, sheet, bounds);
        const entryWriter = await createNativeDeflateEntryWriter();
        if (!entryWriter) { fastOk = false; break; }
        await entryWriter.writeText(patched.head);
        await entryWriter.writeText("<sheetData>");
        const cellData = sheet.cellData || {};
        const rowData = sheet.rowData || {};
        let buf: string[] = [];
        let bufLen = 0;
        let rowCount = 0;
        for (const r of sortedRowIds(cellData)) {
          const row = rowXmlOf(r, cellData[r] || {}, rowData, registry, bounds);
          if (!row) continue;
          buf.push(row);
          bufLen += row.length;
          rowCount += 1;
          if (bufLen >= 900_000 || rowCount >= 8000) {
            await entryWriter.writeText(buf.join(""));
            buf = [];
            bufLen = 0;
            rowCount = 0;
            await yieldToMain();
          }
        }
        if (buf.length) await entryWriter.writeText(buf.join(""));
        await entryWriter.writeText("</sheetData>");
        await entryWriter.writeText(patched.tail);
        const entry = await entryWriter.finish();
        prepared.set(path, entry);
      }
      if (fastOk) {
        const patchedStyles = registry.patchStylesXml(stylesXml);
        if (stylesFile && patchedStyles !== stylesXml) {
          const raw = new TextEncoder().encode(patchedStyles);
          const compressed = await nativeDeflateRaw(raw);
          if (!compressed) fastOk = false;
          else {
            prepared.set("xl/styles.xml", {
              method: 8,
              crc: crc32Of(raw),
              csize: compressed.length,
              usize: raw.length,
              data: compressed,
            });
          }
        }
      }
      if (fastOk) {
        const out = await writeTempZipFast(zip, prepared);
        if (out) return out;
      }
    } catch {
      /* 原生压缩失败则回退 JSZip 路径 */
    }
  }

  // 兜底路径：JSZip + pako 重新生成 zip（保持原有兼容性）
  const legacyRegistry = new StyleRegistry(parsedStyles);
  const replacements = new Map<string, string>();
  for (const sheetId of order) {
    const sheet = snapshot.sheets[sheetId];
    if (!sheet) continue;
    const name = String(sheet.name || "");
    const path = sheetPathByName.get(name);
    if (!path) return null;
    const f = zip.file(path);
    if (!f) return null;
    const templateXml = await f.async("string");
    const parts = splitSheetXmlParts(templateXml);
    if (!parts) return null;
    const merges: any[] = Array.isArray(sheet.mergeData) ? sheet.mergeData : [];
    const bounds = sheetBoundsOf(sheet, merges);
    const cellXml = buildSheetXml(sheet, legacyRegistry, bounds);
    const patched = patchSheetHeadAndTail(parts, sheet, bounds);
    replacements.set(path, `${patched.head}<sheetData>${cellXml}</sheetData>${patched.tail}`);
  }
  const patchedStyles = legacyRegistry.patchStylesXml(stylesXml);
  if (stylesFile && patchedStyles !== stylesXml) replacements.set("xl/styles.xml", patchedStyles);
  for (const [path, xml] of replacements) zip.file(path, xml);
  return zip.generateAsync({ type: "arraybuffer", compression: "DEFLATE" });
}

function styleRegistryFromXml(xml: string): ParsedStyles {
  if (!xml) return { styleObjects: [], raw: {}, dxfs: [], counts: { numFmts: 0, fonts: 0, fills: 0, borders: 0, cellXfs: 0 } };
  const parsed = parser.parse(xml)?.styleSheet;
  return parseStyles(parsed);
}

export async function exportSnapshotWithTemplate(snapshot: UniverWorkbookSnapshot, template: ArrayBuffer | Uint8Array): Promise<ArrayBuffer | null> {
  try {
    return await exportViaTemplate(snapshot, template);
  } catch {
    return null;
  }
}

export { cellRef, parseRef, colPx, widthFromPx, asArray };
