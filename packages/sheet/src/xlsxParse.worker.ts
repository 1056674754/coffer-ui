import * as XLSX from "@e965/xlsx";
import { workbookToSnapshot } from "./workbookSnapshot.js";
import { parseXlsxExtras } from "./xlsxFidelity.js";

// 大表格 xlsx 解析 Worker：在主线程之外完成 SheetJS 解析 + Univer snapshot 转换。
const ctx: any = self;
ctx.onmessage = async (ev: MessageEvent) => {
  const data = ev.data || {};
  try {
    const bytes = new Uint8Array(data.buffer);
    const book = XLSX.read(bytes, { type: "array" });
    const extras = await parseXlsxExtras(bytes);
    const snapshot = workbookToSnapshot(book, extras);
    ctx.postMessage({ snapshot });
  } catch (err) {
    ctx.postMessage({ error: err instanceof Error ? err.message : String(err) });
  }
};
