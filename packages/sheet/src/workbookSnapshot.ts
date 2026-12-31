// 工作簿快照转换（纯数据，无 React/Univer 依赖）：主线程与 Worker 共用同一套解析逻辑。
export type UniverCell = { v?: string | number | boolean; f?: string };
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
export type UniverWorkbookSnapshot = {
  id?: string;
  sheetOrder?: string[];
  sheets: Record<string, UniverSheetData>;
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

/** SheetJS workbook → Univer snapshot(值+公式;样式不在本批保真范围) */
export function workbookToSnapshot(book: import("@e965/xlsx").WorkBook): UniverWorkbookSnapshot {
  const sheets: Record<string, UniverSheetData> = {};
  const sheetOrder: string[] = [];
  book.SheetNames.forEach((name, index) => {
    const ws = book.Sheets[name];
    const ref = ws?.["!ref"] || "A1";
    const range = XLSX_decodeRange(ref);
    const cellData: Record<number, Record<number, UniverCell>> = {};
    for (let r = range.s.r; r <= range.e.r; r++) {
      for (let c = range.s.c; c <= range.e.c; c++) {
        const addr = XLSX_encodeCell(r, c);
        const cell = ws?.[addr] as { v?: string | number | boolean; f?: string } | undefined;
        if (!cell || cell.v === undefined || String(addr).startsWith("!")) continue;
        const entry: UniverCell = {};
        if (cell.f) entry.f = cell.f;
        if (cell.v !== undefined) entry.v = cell.v;
        if (Object.keys(entry).length) (cellData[r] ||= {})[c] = entry;
      }
    }
    const id = `sheet-${index}`;
    sheetOrder.push(id);
    sheets[id] = {
      ...sheetRenderDefaults(),
      id,
      name,
      rowCount: Math.max(range.e.r + 2, SHEET_MAX_ROWS),
      columnCount: Math.max(range.e.c + 2, SHEET_MAX_COLS),
      cellData,
    };
  });
  return { sheetOrder, sheets };
}

/** Univer snapshot → xlsx 字节(SheetJS 写出;Excel 打开时重算公式) */
export async function snapshotToXlsxBytes(snapshot: UniverWorkbookSnapshot): Promise<ArrayBuffer> {
  const XLSX = await import("@e965/xlsx");
  const book = XLSX.utils.book_new();
  const order = snapshot.sheetOrder?.length ? snapshot.sheetOrder : Object.keys(snapshot.sheets);
  order.forEach((sheetId, index) => {
    const sheet = snapshot.sheets[sheetId];
    if (!sheet) return;
    const rows: Array<Array<string | number | boolean | null>> = [];
    const formulaCells: Array<{ r: number; c: number; f: string }> = [];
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
          rows[r][c] = null;
          formulaCells.push({ r, c, f: cell.f });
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
      ws[addr] = { ...(ws[addr] || { t: "n" }), f: fc.f };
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
