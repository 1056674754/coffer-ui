// XLSX 条件格式保真层：把 OOXML 的 <conditionalFormatting>/<cfRule> 与 styles.xml
// 的 <dxfs> 转换为 Univer 条件格式插件使用的规则，供快照 resources 注入。
// 仅负责读取与只读渲染；保存时仍由模板回写保留原始 XML。
import { XMLParser } from "fast-xml-parser";

export type XlsxCfRange = { startRow: number; endRow: number; startColumn: number; endColumn: number };

export type XlsxCfRule = {
  cfId: string;
  ranges: XlsxCfRange[];
  stopIfTrue: boolean;
  rule: Record<string, any>;
};

export const SHEET_CONDITIONAL_FORMATTING_PLUGIN = "SHEET_CONDITIONAL_FORMATTING_PLUGIN";

const MAX_ROWS = 1_048_576;
const MAX_COLS = 16_384;

const xmlParser = new XMLParser({
  ignoreAttributes: false,
  attributeNamePrefix: "",
  textNodeName: "#text",
  trimValues: true,
  parseTagValue: false,
  allowBooleanAttributes: true,
  removeNSPrefix: true,
});

const asArray = <T = any>(v: any): T[] => (v === undefined || v === null || v === "" ? [] : Array.isArray(v) ? v : [v]);

function textOf(v: any): string {
  if (v === undefined || v === null) return "";
  if (typeof v === "object") return String(v["#text"] ?? v.val ?? "").trim();
  return String(v).trim();
}

function flagAttr(v: any): boolean {
  if (v === undefined || v === null || v === false) return false;
  if (typeof v === "string") return v !== "0" && v !== "false";
  if (typeof v === "object") return flagAttr(v.val ?? v["#text"] ?? "");
  return Boolean(v);
}

function colorToCss(c: any): string | undefined {
  if (!c) return undefined;
  if (typeof c === "string") {
    const s = c.trim();
    if (/^[0-9a-f]{8}$/i.test(s)) return `#${s.slice(2).toLowerCase()}`;
    if (/^[0-9a-f]{6}$/i.test(s)) return `#${s.toLowerCase()}`;
    return s;
  }
  const raw = c.rgb ?? c.color?.rgb;
  if (raw) {
    let s = String(raw).trim();
    if (/^[0-9a-f]{8}$/i.test(s)) s = s.slice(2);
    if (/^[0-9a-f]{6}$/i.test(s)) return `#${s.toLowerCase()}`;
    return s;
  }
  const themeMap = ["#ffffff", "#000000", "#e7e6e6", "#44546a", "#4472c4", "#ed7d31", "#a5a5a5", "#ffc000", "#5b9bd5", "#70ad47", "#0563c1", "#954f72"];
  if (c.theme !== undefined) {
    const t = Number(c.theme);
    if (Number.isInteger(t) && t >= 0 && t < themeMap.length) return themeMap[t];
  }
  if (c.indexed !== undefined) {
    const indexed: Record<number, string> = { 0: "#000000", 1: "#ffffff", 2: "#ff0000", 3: "#00ff00", 4: "#0000ff", 5: "#ffff00", 6: "#ff00ff", 7: "#00ffff", 8: "#000000", 9: "#ffffff", 64: "#000000" };
    const idx = Number(c.indexed);
    if (Number.isInteger(idx) && indexed[idx]) return indexed[idx];
  }
  return undefined;
}

/** 解析 styles.xml 中的 <dxfs><dxf>，生成 dxfId → Univer 局部样式。 */
export function parseXlsxDxfs(dxfsRaw: any): Array<Record<string, any>> {
  return asArray(dxfsRaw).map((dxf: any) => {
    const style: Record<string, any> = {};
    if (!dxf || typeof dxf !== "object") return style;
    const font = dxf.font;
    if (font && typeof font === "object") {
      if (font.b !== undefined && flagAttr(font.b)) style.bl = 1;
      if (font.i !== undefined && flagAttr(font.i)) style.it = 1;
      if (font.u !== undefined && flagAttr(font.u)) style.ul = { s: 1 };
      if (font.strike !== undefined && flagAttr(font.strike)) style.st = { s: 1 };
      const cl = colorToCss(font.color);
      if (cl) style.cl = { rgb: cl };
    }
    const pf = dxf.fill?.patternFill;
    if (pf && typeof pf === "object") {
      const patternType = String(pf.patternType ?? "");
      // dxf 里 Excel 常把高亮底色放在 bgColor（且不写 patternType）；
      // 少数生成器使用 solid + fgColor。两者都兼容。
      const c = patternType === "solid" ? colorToCss(pf.fgColor) || colorToCss(pf.bgColor) : colorToCss(pf.bgColor) || colorToCss(pf.fgColor);
      if (c) style.bg = { rgb: c };
    }
    const nf = dxf.numFmt;
    if (nf && typeof nf === "object") {
      const code = nf.formatCode !== undefined ? String(nf.formatCode) : "";
      if (code && code !== "General") style.n = { pattern: code };
    }
    return style;
  });
}

function colNumber(letters: string): number {
  let n = 0;
  for (const ch of letters.toUpperCase()) n = n * 26 + ch.charCodeAt(0) - 64;
  return n - 1;
}

function colLetters(index: number): string {
  let c = index + 1;
  let s = "";
  while (c > 0) {
    const m = (c - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    c = Math.floor((c - m) / 26);
  }
  return s;
}

/** sqref（可含多个空格分隔区域、整列/整行、绝对引用）→ Univer IRange[]。 */
export function parseSqref(sqref: string, bounds?: { maxRows?: number; maxCols?: number }): XlsxCfRange[] {
  const maxRows = Math.max(1, Math.min(MAX_ROWS, bounds?.maxRows ?? MAX_ROWS));
  const maxCols = Math.max(1, Math.min(MAX_COLS, bounds?.maxCols ?? MAX_COLS));
  const out: XlsxCfRange[] = [];
  const tokens = String(sqref || "").trim().split(/\s+/).filter(Boolean);
  for (let token of tokens) {
    token = token.replace(/\$/g, "").toUpperCase();
    let m: RegExpExecArray | null;
    let r1: number, r2: number, c1: number, c2: number;
    if ((m = /^([A-Z]+)(\d+):([A-Z]+)(\d+)$/.exec(token))) {
      c1 = colNumber(m[1]); r1 = Number(m[2]) - 1; c2 = colNumber(m[3]); r2 = Number(m[4]) - 1;
    } else if ((m = /^([A-Z]+):([A-Z]+)$/.exec(token))) {
      c1 = colNumber(m[1]); c2 = colNumber(m[2]); r1 = 0; r2 = maxRows - 1;
    } else if ((m = /^(\d+):(\d+)$/.exec(token))) {
      r1 = Number(m[1]) - 1; r2 = Number(m[2]) - 1; c1 = 0; c2 = maxCols - 1;
    } else if ((m = /^([A-Z]+)(\d+)$/.exec(token))) {
      c1 = c2 = colNumber(m[1]); r1 = r2 = Number(m[2]) - 1;
    } else {
      continue;
    }
    r1 = Math.max(0, r1); c1 = Math.max(0, c1);
    r2 = Math.min(maxRows - 1, r2); c2 = Math.min(maxCols - 1, c2);
    if (r1 > r2 || c1 > c2) continue;
    if (!out.some((x) => x.startRow === r1 && x.endRow === r2 && x.startColumn === c1 && x.endColumn === c2)) {
      out.push({ startRow: r1, endRow: r2, startColumn: c1, endColumn: c2 });
    }
  }
  return out;
}

function cellRefAt(r: number, c: number): string {
  return `${colLetters(c)}${r + 1}`;
}

function parseNumericFormula(raw: string): number | undefined {
  const s = String(raw || "").trim().replace(/^=/, "");
  if (!s) return undefined;
  if (!/^[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?%?$/.test(s)) return undefined;
  const pct = s.endsWith("%");
  const n = Number(pct ? s.slice(0, -1) : s);
  if (!Number.isFinite(n)) return undefined;
  return pct ? n / 100 : n;
}

const CELL_IS_OPS: Record<string, { univer: string; excel: string }> = {
  greaterThan: { univer: "greaterThan", excel: ">" },
  greaterThanOrEqual: { univer: "greaterThanOrEqual", excel: ">=" },
  lessThan: { univer: "lessThan", excel: "<" },
  lessThanOrEqual: { univer: "lessThanOrEqual", excel: "<=" },
  equal: { univer: "equal", excel: "=" },
  notEqual: { univer: "notEqual", excel: "<>" },
  between: { univer: "between", excel: "between" },
  notBetween: { univer: "notBetween", excel: "notBetween" },
};

function formulaForCellIs(operator: string, formulas: string[], ranges: XlsxCfRange[]): { subType: string; operator?: string; value?: any } | null {
  const op = CELL_IS_OPS[operator];
  if (!op || !ranges.length) return null;
  const first = ranges[0];
  const addr = cellRefAt(first.startRow, first.startColumn);
  const f = formulas.map((x) => String(x || "").trim().replace(/^=/, ""));
  if (f.length < 1) return null;
  if (operator === "between" || operator === "notBetween") {
    if (f.length < 2) return null;
    const expr = operator === "between" ? `AND(${addr}>=${f[0]},${addr}<=${f[1]})` : `OR(${addr}<${f[0]},${addr}>${f[1]})`;
    return { subType: "formula", value: `=${expr}` };
  }
  const expr = `${addr}${op.excel}${f[0]}`;
  return { subType: "formula", value: `=${expr}` };
}

function cfvoToValue(cfvo: any, fallbackType = "min"): { type: string; value?: number | string } {
  if (!cfvo || typeof cfvo !== "object") return { type: fallbackType };
  const rawType = String(cfvo.type ?? fallbackType);
  const val = textOf(cfvo.val);
  switch (rawType) {
    case "min":
      return { type: "min" };
    case "max":
      return { type: "max" };
    case "num": {
      const n = Number(val);
      return { type: "num", value: Number.isFinite(n) ? n : 0 };
    }
    case "percent":
    case "percentile": {
      const n = Number(val);
      return { type: rawType, value: Number.isFinite(n) ? n : 0 };
    }
    case "formula":
      return { type: "formula", value: val.startsWith("=") ? val : `=${val}` };
    default: {
      const n = parseNumericFormula(val);
      if (n !== undefined) return { type: "num", value: n };
      return { type: fallbackType };
    }
  }
}

function parseHighlightRule(type: string, r: any, style: Record<string, any>): Record<string, any> | null {
  const base = { type: "highlightCell", style };
  if (type === "cellIs") {
    const operator = String(r.operator ?? "");
    const formulas = asArray(r.formula).map(textOf).filter(Boolean);
    const op = CELL_IS_OPS[operator];
    if (!op) return null;
    if (operator === "between" || operator === "notBetween") {
      const a = parseNumericFormula(formulas[0]);
      const b = parseNumericFormula(formulas[1]);
      if (a !== undefined && b !== undefined) return { ...base, subType: "number", operator: op.univer, value: [a, b] };
      return null;
    }
    const n = parseNumericFormula(formulas[0]);
    if (n !== undefined) return { ...base, subType: "number", operator: op.univer, value: n };
    // 字符串字面量比较（如 ="超支"）优先用文本规则，其余转为公式规则。
    const lit = /^"([\s\S]*)"$/.exec(formulas[0] || "");
    if (lit && (operator === "equal" || operator === "notEqual")) {
      return { ...base, subType: "text", operator: operator === "equal" ? "equal" : "notEqual", value: lit[1] };
    }
    return null;
  }
  if (type === "containsText" || type === "notContainsText" || type === "beginsWith" || type === "endsWith") {
    let value = r.text !== undefined ? textOf(r.text) : "";
    if (!value) {
      const fm = asArray(r.formula).map(textOf).join(" ");
      const m = /SEARCH\("([\s\S]*?)"/i.exec(fm) || /LEFT\([^,]+,\d+\)="([\s\S]*?)"/i.exec(fm) || /RIGHT\([^,]+,\d+\)="([\s\S]*?)"/i.exec(fm);
      if (m) value = m[1];
    }
    return { ...base, subType: "text", operator: type, value };
  }
  if (type === "containsBlanks" || type === "notContainsBlanks" || type === "containsErrors" || type === "notContainsErrors") {
    return { ...base, subType: "text", operator: type };
  }
  if (type === "expression") {
    const formula = asArray(r.formula).map(textOf).find(Boolean) || "";
    if (!formula) return null;
    return { ...base, subType: "formula", value: formula.startsWith("=") ? formula : `=${formula}` };
  }
  if (type === "top10") {
    const rank = Number(textOf(r.rank));
    return { ...base, subType: "rank", isBottom: flagAttr(r.bottom), isPercent: flagAttr(r.percent), value: Number.isFinite(rank) ? rank : 10 };
  }
  if (type === "aboveAverage") {
    const known = ["greaterThan", "greaterThanOrEqual", "lessThan", "lessThanOrEqual", "equal", "notEqual"];
    let operator = known.includes(String(r.operator ?? "")) ? String(r.operator) : flagAttr(r.aboveAverage === undefined ? "1" : r.aboveAverage) ? "greaterThan" : "lessThan";
    if (flagAttr(r.equalAverage) && operator === "greaterThan") operator = "greaterThanOrEqual";
    if (flagAttr(r.equalAverage) && operator === "lessThan") operator = "lessThanOrEqual";
    return { ...base, subType: "average", operator };
  }
  if (type === "duplicateValues") return { ...base, subType: "duplicateValues" };
  if (type === "uniqueValues") return { ...base, subType: "uniqueValues" };
  if (type === "timePeriod") {
    const known = ["today", "yesterday", "tomorrow", "last7Days", "thisMonth", "lastMonth", "nextMonth", "thisWeek", "lastWeek", "nextWeek"];
    const op = String(r.timePeriod ?? r.operator ?? "");
    if (!known.includes(op)) return null;
    return { ...base, subType: "timePeriod", operator: op };
  }
  return null;
}

const ICON_SET_MAP: Record<string, string> = {
  "3Arrows": "3Arrows",
  "3ArrowsGray": "3ArrowsGray",
  "3TrafficLights1": "3TrafficLights1",
  "3TrafficLights2": "3TrafficLights2",
  "3Signs": "3Signs",
  "3Symbols": "3Symbols",
  "3Symbols2": "3Symbols2",
  "3Flags": "3Flags",
  "3Triangles": "3Triangles",
  "4Arrows": "4Arrows",
  "4ArrowsGray": "4ArrowsGray",
  "4RedToBlack": "4RedToBlack",
  "4Rating": "4Rating",
  "4TrafficLights": "4TrafficLights",
  "5Arrows": "5Arrows",
  "5ArrowsGray": "5ArrowsGray",
  "5Rating": "5Rating",
  "5Quarters": "5Quarters",
  "5Boxes": "5Boxes",
  "3Stars": "3Stars",
  "5Felling": "_5Felling",
};

const COLOR_SCALE_VALUE_TYPES = new Set(["min", "max", "num", "percent", "percentile", "formula"]);

function parseExtendedRule(type: string, r: any): Record<string, any> | null {
  if (type === "dataBar") {
    const db = r.dataBar;
    if (!db || typeof db !== "object") return null;
    const cfvos = asArray(db.cfvo);
    const color = colorToCss(db.color) || "#638ec6";
    return {
      type: "dataBar",
      isShowValue: db.showValue === undefined ? true : flagAttr(db.showValue),
      config: {
        min: cfvoToValue(cfvos[0], "min"),
        max: cfvoToValue(cfvos[1], "max"),
        isGradient: true,
        positiveColor: color,
        nativeColor: color,
      },
    };
  }
  if (type === "colorScale") {
    const cs = r.colorScale;
    if (!cs || typeof cs !== "object") return null;
    const cfvos = asArray(cs.cfvo);
    const colors = asArray(cs.color).map(colorToCss).filter(Boolean) as string[];
    if (colors.length < 2 || cfvos.length < 2) return null;
    const n = Math.min(colors.length, cfvos.length);
    return {
      type: "colorScale",
      config: Array.from({ length: n }, (_, i) => ({
        index: i,
        color: colors[i],
        value: cfvoToValue(cfvos[i], i === 0 ? "min" : i === n - 1 ? "max" : "percentile"),
      })),
    };
  }
  if (type === "iconSet") {
    const is = r.iconSet;
    if (!is || typeof is !== "object") return null;
    const iconType = ICON_SET_MAP[String(is.iconSet ?? "")];
    const cfvos = asArray(is.cfvo);
    if (!iconType || cfvos.length < 2) return null;
    const reverse = flagAttr(is.reverse);
    const n = cfvos.length;
    return {
      type: "iconSet",
      isShowValue: is.showValue === undefined ? true : flagAttr(is.showValue),
      config: cfvos.map((v: any, i: number) => {
        const val = cfvoToValue(v, "percent");
        if (!COLOR_SCALE_VALUE_TYPES.has(val.type)) val.type = "percent";
        return {
          operator: "greaterThanOrEqual",
          value: val,
          iconType,
          // Univer 图标列表按“高→低”排列，而 OOXML cfvo 按“低→高”排列。
          iconId: String(reverse ? i : n - 1 - i),
        };
      }),
    };
  }
  return null;
}

/** 解析 sheet XML 中所有 <conditionalFormatting> 为 Univer 规则（按 Excel priority 升序）。 */
export function parseXlsxConditionalFormatting(
  sheetXml: string,
  dxfs: Array<Record<string, any>>,
  bounds?: { maxRows?: number; maxCols?: number },
): { rules: XlsxCfRule[]; warnings: string[] } {
  const rules: XlsxCfRule[] = [];
  const warnings: string[] = [];
  if (!sheetXml || !sheetXml.includes("conditionalFormatting")) return { rules, warnings };
  const rich: Array<{ rule: XlsxCfRule; priority: number; order: number }> = [];
  let order = 0;
  const blockRe = /<(?:x:)?conditionalFormatting\b[^>]*\/>|<(?:x:)?conditionalFormatting\b[\s\S]*?<\/(?:x:)?conditionalFormatting>/g;
  const blocks = sheetXml.match(blockRe) || [];
  for (const block of blocks) {
    if (/\/>$/.test(block)) continue;
    let parsed: any;
    try {
      parsed = xmlParser.parse(block)?.conditionalFormatting;
    } catch {
      continue;
    }
    if (!parsed) continue;
    const sqref = String(parsed.sqref ?? "");
    const ranges = parseSqref(sqref, bounds);
    if (!ranges.length) continue;
    const cfRules = asArray(parsed.cfRule);
    for (const r of cfRules) {
      if (!r || typeof r !== "object") continue;
      const type = String(r.type ?? "");
      const dxfId = r.dxfId === undefined ? NaN : Number(r.dxfId);
      const style = Number.isInteger(dxfId) && dxfId >= 0 ? dxfs[dxfId] || {} : {};
      let config: Record<string, any> | null = null;
      try {
        config = parseHighlightRule(type, r, style) || parseExtendedRule(type, r);
        // cellIs 的公式比较（阈值引用单元格、非数值）统一降级为公式规则。
        if (!config && type === "cellIs") {
          const formulas = asArray(r.formula).map(textOf).filter(Boolean);
          const f = formulaForCellIs(String(r.operator ?? ""), formulas, ranges);
          if (f) config = { type: "highlightCell", style, ...f };
        }
      } catch {
        config = null;
      }
      if (!config) {
        if (warnings.length < 60) warnings.push(`unsupported conditionalFormatting rule: ${type || "unknown"}`);
        continue;
      }
      const priorityRaw = Number(r.priority ?? NaN);
      rich.push({
        rule: {
          cfId: "",
          ranges,
          stopIfTrue: flagAttr(r.stopIfTrue),
          rule: config,
        },
        priority: Number.isFinite(priorityRaw) ? priorityRaw : Number.MAX_SAFE_INTEGER,
        order: order++,
      });
    }
  }
  rich.sort((a, b) => a.priority - b.priority || a.order - b.order);
  rich.forEach((item, index) => {
    item.rule.cfId = `xlsx-cf-${index + 1}`;
    rules.push(item.rule);
  });
  return { rules, warnings };
}
