// 工作簿快照转换（纯数据，无 React/Univer 依赖）：主线程与 Worker 共用同一套解析逻辑。
import type { XlsxExtras } from "./xlsxFidelity.js";
import { SHEET_CONDITIONAL_FORMATTING_PLUGIN } from "./xlsxConditionalFormatting.js";
export type UniverCell = { v?: string | number | boolean; t?: number; f?: string; s?: unknown; z?: string };

/** SheetJS 单元格值 → Univer CellValueType（STRING=1、NUMBER=2、BOOLEAN=3）。 */
function inferCellType(value: string | number | boolean): number {
  if (typeof value === "number") return 2;
  if (typeof value === "boolean") return 3;
  return 1;
}
export type UniverSheetData = {
  name?: string;
  rowCount?: number;
  columnCount?: number;
  cellData?: Record<number, Record<number, UniverCell>>;
  /** 见 SHEET_RENDER_DEFAULTS 注释——Univer 1.0.2 渲染必需字段 */
  id?: string;
  tabColor?: string;
  hidden?: number;
  freeze?: unknown;
  zoomRatio?: number;
  scrollTop?: number;
  scrollLeft?: number;
  defaultColumnWidth?: number;
  defaultRowHeight?: number;
  mergeData?: unknown;
  rowData?: unknown;
  columnData?: unknown;
  rowHeader?: { width: number; hidden?: number };
  columnHeader?: { height: number; hidden?: number };
  showGridlines?: number;
  rightToLeft?: number;
};

/**
 * Univer 1.0.2 渲染必需字段(2026-09-26 实锤,见记忆 univer-blank-canvas-rootcause):
 * 缺这些**不报错**但画布静默全白——模型正常(公式栏有值、页签在),画布却按
 * 「标头隐藏+格线关+零行高」绘制。必须按 IWorksheetData 徽全字段生成。
 */
export function sheetRenderDefaults(): Omit<UniverSheetData, "name" | "rowCount" | "columnCount" | "cellData"> {
  return {
    id: "",
    tabColor: "",
    hidden: 0,
    freeze: { xSplit: 0, ySplit: 0, startRow: -1, startColumn: -1 },
    zoomRatio: 1,
    scrollTop: 0,
    scrollLeft: 0,
    defaultColumnWidth: 88,
    defaultRowHeight: 24,
    mergeData: [],
    rowData: {},
    columnData: {},
    rowHeader: { width: 46 },
    columnHeader: { height: 20 },
    showGridlines: 1,
    rightToLeft: 0,
  };
}
export type UniverWorkbookResource = { id?: string; name: string; data: string };
export type UniverWorkbookSnapshot = {
  id?: string;
  sheetOrder?: string[];
  sheets: Record<string, UniverSheetData>;
  resources?: UniverWorkbookResource[];
};

export const SHEET_MAX_ROWS = 1_048_576;
export const SHEET_MAX_COLS = 16_384;

function decodeAddr(addr: string) {
  const m = /^([A-Z]+)(\d+)$/.exec(addr) || ["", "A", "1"];
  let c = 0;
  for (const ch of m[1]) c = c * 26 + (ch.charCodeAt(0) - 64);
  return { r: Number(m[2]) - 1, c: c - 1 };
}
function XLSX_decodeRange(ref: string) {
  const [s, e] = ref.split(":");
  return { s: decodeAddr(s), e: decodeAddr(e || s) };
}
function encodeCol(c: number) {
  let s = "";
  c += 1;
  while (c > 0) {
    const m = (c - 1) % 26;
    s = String.fromCharCode(65 + m) + s;
    c = Math.floor((c - m) / 26);
  }
  return s;
}
function XLSX_encodeCell(r: number, c: number) {
  return `${encodeCol(c)}${r + 1}`;
}

/** SheetJS workbook → Univer snapshot（值、公式与 xlsx 样式/列宽/行高/合并/冻结保真） */
export function workbookToSnapshot(book: import("@e965/xlsx").WorkBook, extras?: XlsxExtras): UniverWorkbookSnapshot {
  const sheets: Record<string, UniverSheetData> = {};
  const sheetOrder: string[] = [];
  const cfBySheet: Record<string, any[]> = {};
  book.SheetNames.forEach((name, index) => {
    const ws = book.Sheets[name];
    const ex = extras?.sheets?.[name];
    const ref = ws?.["!ref"] || "A1";
    const range = XLSX_decodeRange(ref);
    const loR = ex?.merges?.length ? Math.min(range.s.r, ...ex.merges.map((m) => m.startRow)) : range.s.r;
    const loC = ex?.merges?.length ? Math.min(range.s.c, ...ex.merges.map((m) => m.startColumn)) : range.s.c;
    let hiR = ex?.merges?.length ? Math.max(range.e.r, ...ex.merges.map((m) => m.endRow)) : range.e.r;
    let hiC = ex?.merges?.length ? Math.max(range.e.c, ...ex.merges.map((m) => m.endColumn)) : range.e.c;
    const cellData: Record<number, Record<number, UniverCell>> = {};
    for (let r = loR; r <= hiR; r++) {
      for (let c = loC; c <= hiC; c++) {
        const addr = XLSX_encodeCell(r, c);
        const cell = ws?.[addr] as { v?: string | number | boolean; f?: string; z?: string } | undefined;
        // 公式格即使没有缓存值也必须保留：Univer 回写 xlsx 时只写 f，不保证带 v。
        if (!cell || (cell.v === undefined && !cell.f) || String(addr).startsWith("!")) continue;
        const entry: UniverCell = {};
        // Univer snapshot 的公式以 = 开头；SheetJS 的 f 字段不带 =，进出做一次转换。
        if (cell.f) entry.f = cell.f.startsWith("=") ? cell.f : `=${cell.f}`;
        if (cell.v !== undefined) entry.v = cell.v;
        // 条件格式（数据条/色阶/图标集）按单元格类型读取数值；公式格先给数值占位，计算完成后再由引擎按结果覆盖。
        if (entry.v !== undefined) entry.t = inferCellType(entry.v);
        else if (entry.f) entry.t = 2;
        const baseStyle = ex?.cellStyles?.[addr];
        let style: Record<string, unknown> | undefined = baseStyle ? { ...baseStyle } : undefined;
        // SheetJS 识别出的数字格式（日期、百分比、货币等）优先写入 Univer 样式，避免只显示原始序列值。
        if (cell.z && cell.z !== "General") {
          style = { ...(style || {}), n: { pattern: String(cell.z) } };
        }
        if (style && Object.keys(style).length) entry.s = style;
        if (Object.keys(entry).length) (cellData[r] ||= {})[c] = entry;
      }
    }
    // 补回 SheetJS 丢弃的公式格（无缓存值的 <v/> 公式）并同步扩展边界。
    for (const [addr, fc] of Object.entries(ex?.formulas || {})) {
      const pos = decodeAddr(addr);
      if (pos.r < 0 || pos.c < 0) continue;
      const base = ex?.cellStyles?.[addr];
      const existing = cellData[pos.r]?.[pos.c] || {};
      if (existing.f) continue;
      const entry: UniverCell = { ...existing, f: fc.f.startsWith("=") ? fc.f : `=${fc.f}` };
      if (fc.v !== undefined && entry.v === undefined) {
        entry.v = fc.v;
        entry.t = inferCellType(fc.v);
      } else if (entry.t === undefined) {
        entry.t = 2;
      }
      if (!entry.s && base) entry.s = { ...base };
      (cellData[pos.r] ||= {})[pos.c] = entry;
      hiR = Math.max(hiR, pos.r);
      hiC = Math.max(hiC, pos.c);
    }
    const id = `sheet-${index}`;
    sheetOrder.push(id);
    if (ex?.conditionalFormatting?.length) cfBySheet[id] = ex.conditionalFormatting;
    const mergeData: Array<{ startRow: number; startColumn: number; endRow: number; endColumn: number }> = [];
    if (ex?.merges?.length) mergeData.push(...ex.merges);
    for (const m of (ws?.["!merges"] as Array<{ s: { r: number; c: number }; e: { r: number; c: number } }> | undefined) || []) {
      const item = { startRow: m.s.r, startColumn: m.s.c, endRow: m.e.r, endColumn: m.e.c };
      if (!mergeData.some((x) => x.startRow === item.startRow && x.startColumn === item.startColumn && x.endRow === item.endRow && x.endColumn === item.endColumn)) mergeData.push(item);
    }
    const columnData: Record<number, { w?: number }> = {};
    for (const c of Object.keys(ex?.columnData || {})) {
      const w = ex!.columnData![Number(c)]?.w;
      if (w) columnData[Number(c)] = { w };
    }
    const cols = ws?.["!cols"] as Array<{ wpx?: number; wch?: number } | undefined> | undefined;
    (cols || []).forEach((col, c) => {
      if (!col || columnData[c]) return;
      if (col.wpx) columnData[c] = { w: Math.round(col.wpx) };
      else if (col.wch) columnData[c] = { w: Math.round(col.wch * 7 + 5) };
    });
    const rowData: Record<number, { h?: number }> = {};
    for (const r of Object.keys(ex?.rowData || {})) {
      const h = ex!.rowData![Number(r)]?.h;
      if (h) rowData[Number(r)] = { h };
    }
    const rows = ws?.["!rows"] as Array<{ hpx?: number; hpt?: number } | undefined> | undefined;
    (rows || []).forEach((row, r) => {
      if (!row || rowData[r]) return;
      if (row.hpx) rowData[r] = { h: Math.round(row.hpx) };
      else if (row.hpt) rowData[r] = { h: Math.round((row.hpt * 96) / 72) };
    });
    const defaults = sheetRenderDefaults();
    const freeze = ex?.freeze && (ex.freeze.xSplit > 0 || ex.freeze.ySplit > 0) ? ex.freeze : defaults.freeze;
    sheets[id] = {
      ...defaults,
      id,
      name,
      freeze,
      rowCount: Math.max(hiR + 2, ex?.rowCount ? ex.rowCount + 1 : 0, SHEET_MAX_ROWS),
      columnCount: Math.max(hiC + 2, ex?.columnCount ? ex.columnCount + 1 : 0, SHEET_MAX_COLS),
      cellData,
      mergeData,
      columnData,
      rowData,
      showGridlines: ex?.showGridlines ?? defaults.showGridlines,
      tabColor: ex?.tabColor ?? "",
    };
  });
  const snapshot: UniverWorkbookSnapshot = { sheetOrder, sheets };
  if (Object.keys(cfBySheet).length) {
    snapshot.resources = [
      { name: SHEET_CONDITIONAL_FORMATTING_PLUGIN, data: JSON.stringify(cfBySheet) },
    ];
  }
  return snapshot;
}

/** Univer snapshot → xlsx 字节(SheetJS 写出;Excel 打开时重算公式) */
export async function snapshotToXlsxBytes(snapshot: UniverWorkbookSnapshot, template?: ArrayBuffer | Uint8Array): Promise<ArrayBuffer> {
  if (template) {
    const { exportSnapshotWithTemplate } = await import("./xlsxFidelity.js");
    const out = await exportSnapshotWithTemplate(snapshot, template);
    if (out) return out;
  }
  return snapshotToXlsxBasic(snapshot);
}

async function snapshotToXlsxBasic(snapshot: UniverWorkbookSnapshot): Promise<ArrayBuffer> {
  const XLSX = await import("@e965/xlsx");
  const book = XLSX.utils.book_new();
  const order = snapshot.sheetOrder?.length ? snapshot.sheetOrder : Object.keys(snapshot.sheets);
  order.forEach((sheetId, index) => {
    const sheet = snapshot.sheets[sheetId];
    if (!sheet) return;
    const rows: Array<Array<string | number | boolean | null>> = [];
    const formulaCells: Array<{ r: number; c: number; f: string; v?: string | number | boolean }> = [];
    const cellData = sheet.cellData || {};
    const rowIds = Object.keys(cellData).map(Number).sort((a, b) => a - b);
    const maxRow = rowIds.length ? rowIds[rowIds.length - 1] + 1 : 1;
    let maxCol = 1;
    for (const r of rowIds) {
      rows[r] = [];
      const colIds = Object.keys(cellData[r]).map(Number).sort((a, b) => a - b);
      maxCol = Math.max(maxCol, (colIds[colIds.length - 1] ?? 0) + 1);
      for (const c of colIds) {
        const cell = cellData[r][c];
        if (!cell) continue;
        if (cell.f) {
          rows[r][c] = (cell.v ?? null) as string | number | boolean | null;
          formulaCells.push({ r, c, f: cell.f, v: cell.v });
        } else {
          rows[r][c] = (cell.v ?? null) as string | number | boolean | null;
        }
      }
    }
    for (let r = 0; r < Math.max(maxRow, rows.length); r++) {
      if (!rows[r]) rows[r] = [];
      for (let c = 0; c < maxCol; c++) if (rows[r][c] === undefined) rows[r][c] = null;
    }
    const ws = XLSX.utils.aoa_to_sheet(rows);
    for (const fc of formulaCells) {
      const addr = XLSX_encodeCell(fc.r, fc.c);
      const cached = fc.v;
      const t = typeof cached === "number" ? "n" : typeof cached === "boolean" ? "b" : cached === undefined || cached === null ? "n" : "s";
      const target: { t?: string; f?: string; v?: string | number | boolean } = { ...(ws[addr] || {}), t, f: fc.f.startsWith("=") ? fc.f.slice(1) : fc.f };
      if (cached !== undefined && cached !== null) target.v = cached;
      ws[addr] = target as never;
    }
    XLSX.utils.book_append_sheet(book, ws, sheet.name || `Sheet${index + 1}`);
  });
  return XLSX.write(book, { bookType: "xlsx", type: "array" }) as ArrayBuffer;
}

/**
 * 读 sheet 区块的实际背景亮度判断 Univer 当前呈现明暗——移植自 portal 主线
 * (2026-09-26 实锤)。画布本体透明(白底来自 CSS),不能采画布像素;必须读
 * section[class*="dark:"] 的真实背景色。
 */
