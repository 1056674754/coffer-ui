import React, { useEffect, useRef, useState } from "react";
import { ICommandService } from "@univerjs/core";

/**
 * Univer 电子表格编辑器(KB 文档 Excel 嵌入块的内核)。
 *
 * 移植自 portal src/ai/components/KnowledgeXlsxUniverEditor.tsx(gitlab/main,
 * 270 行自包含),差异:
 *  - 去掉 antd(Spin/message/Typography)→ 本仓自制骨架屏/状态文字;
 *  - 去掉 portal i18n → 直接中文字面量;
 *  - 保存职责外移:本组件只负责「加载 xlsx 字节 → 编辑 → 吐出新的 xlsx 字节」,
 *    由宿主(DocsSheetEmbed)决定存哪(eduhub 存 control-plane S3)。
 *  - 保留 portal 版的数据格式(SheetJS ↔ Univer snapshot,值+公式)。
 *
 * Univer 全套走动态 import:独立 chunk,不拖累编辑器主包(167MB 依赖树只
 * 在真正插入 Excel 块时才加载)。
 */

type UniverCell = { v?: string | number | boolean; f?: string };
type UniverSheetData = {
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
function sheetRenderDefaults(): Omit<UniverSheetData, "name" | "rowCount" | "columnCount" | "cellData"> {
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
type UniverWorkbookSnapshot = {
  id?: string;
  sheetOrder?: string[];
  sheets: Record<string, UniverSheetData>;
};

const CONTAINER_PREFIX = "docs-univer-xlsx-";
let containerSeq = 0;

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
      rowCount: Math.max(range.e.r + 2, 20),
      columnCount: Math.max(range.e.c + 2, 10),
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
function uiIsDark(containerId: string): boolean {
  try {
    const root = document.getElementById(containerId);
    const section = root?.querySelector('section[class*="dark:"]');
    if (!section) return true;
    const bg = getComputedStyle(section).backgroundColor;
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)/.exec(bg);
    if (!m) return true;
    return (Number(m[1]) + Number(m[2]) + Number(m[3])) / 3 < 128;
  } catch {
    return true;
  }
}

export type XlsxEditorMutation = { id: string; params: Record<string, unknown> };

export type XlsxEditorHandle = {
  /** 取当前编辑内容为 xlsx 字节;未就绪返回 null */
  toXlsxBytes: () => Promise<ArrayBuffer | null>;
  /** 应用来自协同对端的 mutation 序列（fromCollab，不回声给本地监听器） */
  applyRemoteMutations: (mutations: readonly XlsxEditorMutation[]) => Promise<void>;
};

export type XlsxEditorProps = {
  /** 初始内容;null = 空白新表 */
  initialBytes: Uint8Array | null;
  /** 保存回调:宿主负责上传(拿 objectKey) */
  onSave: (bytes: ArrayBuffer) => Promise<void>;
  /** 本地 mutation（单元格编辑等）→ 宿主提交到协同房间；来自对端的回放不会触发 */
  onLocalMutations?: (mutations: XlsxEditorMutation[]) => void;
  onReady?: (handle: XlsxEditorHandle) => void;
  readonly className?: string;
};

export function XlsxEditor({ initialBytes, onSave, onLocalMutations, onReady, className }: XlsxEditorProps) {
  const containerId = useRef(`${CONTAINER_PREFIX}${Date.now()}_${containerSeq++}`);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const univerApiRef = useRef<any>(null);
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState("");
  const [saving, setSaving] = useState(false);
  const [saveNote, setSaveNote] = useState("");
  const savingRef = useRef(false);
  const onSaveRef = useRef(onSave);
  onSaveRef.current = onSave;
  const onLocalMutationsRef = useRef(onLocalMutations);
  onLocalMutationsRef.current = onLocalMutations;
  const commandServiceRef = useRef<any>(null);

  useEffect(() => {
    let disposed = false;
    (async () => {
      setBooting(true);
      setBootError("");
      try {
        const [{ createUniver, defaultTheme, LocaleType }, UniverSheetsCorePresetMod, XLSX] = await Promise.all([
          import("@univerjs/presets"),
          import("@univerjs/preset-sheets-core"),
          import("@e965/xlsx"),
        ]);
        const UniverPresetLocale = (await import("@univerjs/preset-sheets-core/locales/zh-CN")).default;
        await import("@univerjs/preset-sheets-core/lib/index.css");
        if (disposed) return;

        const snapshot = initialBytes
          ? workbookToSnapshot(XLSX.read(initialBytes, { type: "array" }))
          : {
              sheetOrder: ["sheet-0"],
              sheets: {
                "sheet-0": { ...sheetRenderDefaults(), id: "sheet-0", name: "Sheet1", rowCount: 20, columnCount: 10, cellData: {} },
              },
            };

        const { univer, univerAPI } = createUniver({
          locale: LocaleType.ZH_CN,
          locales: { [LocaleType.ZH_CN]: UniverPresetLocale },
          theme: defaultTheme,
          presets: [
            UniverSheetsCorePresetMod.UniverSheetsCorePreset({
              container: containerId.current,
              // 预览态(1005 owner 定调):嵌入块是"看"的不是"编辑页"——去掉
              // 顶部功能带/格式工具栏/公式栏/底部页签条,只留表格网格本体。
              // 编辑仍可用(双击单元格),但不再摆出完整编辑器外观。
              header: false,
              toolbar: false,
              formulaBar: false,
              // 底部**保留工作表页签**(多 sheet 必须能切换);只关缩放条与
              // 统计栏,并去掉「加表」按钮(预览态不新增表)
              footer: {
                sheetBar: true,
                zoomSlider: false,
                statisticBar: false,
                menus: false,
                addSheetButtonConfig: { show: false },
              },
            }),
          ],
        });
        if (disposed) {
          univerAPI.dispose();
          return;
        }
        univerAPI.createWorkbook(snapshot as never);
        univerApiRef.current = univerAPI;

        // 协同：Univer 1.7 的 ICommandService 暴露 onMutationExecutedForCollab，
        // 只回调需要同步的 mutation（含 syncOnly）；fromCollab 回放不再回声。
        try {
          const injector = (univer as any).__getInjector?.();
          const commandService = injector?.get?.(ICommandService) as any;
          if (commandService?.onMutationExecutedForCollab) {
            commandServiceRef.current = commandService;
            commandService.onMutationExecutedForCollab((info: any, options: any) => {
              if (options?.fromCollab) return;
              if (!info || typeof info.id !== "string" || info.params == null) return;
              // 只同步工作簿内容/结构的 mutation：富文本编辑器的内部 doc 缓冲与公式
              // 计算进度属于本机 UI 状态，不适合跨端重放（会干扰对端选区/编辑态）。
              if (info.id.startsWith("doc.mutation.") || info.id.startsWith("formula.mutation.")) return;
              onLocalMutationsRef.current?.([{ id: info.id, params: info.params }]);
            });
          }
        } catch {
          /* 协同钩子不可用则退化为单机编辑 */
        }

        // 自动保存(飞书式,1005 owner 定调:手动保存=风险更高):工作簿内容变更
        // 后 2s 防抖存一次。Ctrl+S 只作兜底,文案明说"已自动保存"。
        try {
          const wb = univerAPI.getActiveWorkbook?.();
          wb?.onCommandExecuted?.(() => scheduleAutoSaveRef.current?.());
        } catch {
          /* 命令钩子不可用则退化为仅 Ctrl+S */
        }
      } catch (err) {
        if (!disposed) setBootError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!disposed) setBooting(false);
      }
    })();
    return () => {
      disposed = true;
      try {
        univerApiRef.current?.dispose();
      } catch {
        /* noop */
      }
      univerApiRef.current = null;
      commandServiceRef.current = null;
    };
  }, [initialBytes]);

  const handleSave = async (manual = false) => {
    const apiRef = univerApiRef.current;
    if (!apiRef || savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setSaveNote("");
    try {
      const workbook = apiRef.getActiveWorkbook?.();
      const snapshot = workbook?.save?.() as UniverWorkbookSnapshot | undefined;
      if (!snapshot) throw new Error("表格尚未就绪");
      const bytes = await snapshotToXlsxBytes(snapshot);
      await onSaveRef.current(bytes);
      // 手动 Ctrl+S 才提示(自动保存静默);文案告诉用户本来就自动存
      if (manual) setSaveNote("已自动保存，无需手动保存");
    } catch (err) {
      setSaveNote(`保存失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      savingRef.current = false;
      setSaving(false);
      if (manual) window.setTimeout(() => setSaveNote(""), 2600);
    }
  };

  // 自动保存防抖入口:命令执行后 2s 落盘(内容连续变更只在停顿后存一次)
  const autoTimerRef = useRef<number | undefined>(undefined);
  const scheduleAutoSaveRef = useRef<(() => void) | undefined>(undefined);
  scheduleAutoSaveRef.current = () => {
    window.clearTimeout(autoTimerRef.current);
    autoTimerRef.current = window.setTimeout(() => void handleSave(false), 2000);
  };
  useEffect(
    () => () => {
      window.clearTimeout(autoTimerRef.current);
    },
    [],
  );

  // 主题跟随(移植自 portal 主线,2026-09-26 实锤并上产):唯一可靠路径=
  // 工作簿创建后 univerAPI.toggleDarkMode(createUniver 的 theme 进不到画布),
  // 且引擎接受切换的内部时机晚于首帧、无公开信号 → 读 section 真实背景亮度
  // 校验,不匹配则 250ms 重试(上限 6s)。
  useEffect(() => {
    if (booting || bootError) return;
    const host = containerRef.current?.closest("[data-theme]");
    if (!host) return;
    let tries = 0;
    let timer: number | undefined;
    let disposed = false;
    const apply = () => {
      if (disposed) return;
      const isDark = host.getAttribute("data-theme") === "dark";
      const apiRef = univerApiRef.current;
      if (!apiRef?.toggleDarkMode) return;
      try {
        apiRef.toggleDarkMode(isDark);
      } catch {
        /* noop */
      }
      if (uiIsDark(containerId.current) === isDark || tries++ > 24) return;
      timer = window.setTimeout(apply, 250);
    };
    apply();
    // 主题是宿主 React state 写的 data-theme 属性:文档内切主题时本组件不在
    // 其 React 树内,只能靠属性变化探测重放(Univer 不认宿主 CSS 变量)。
    const observer = new MutationObserver(() => {
      tries = 0;
      apply();
    });
    observer.observe(host, { attributes: true, attributeFilter: ["data-theme"] });
    return () => {
      disposed = true;
      observer.disconnect();
      window.clearTimeout(timer);
    };
  }, [booting, bootError]);

  // Ctrl/Cmd+S 保存(portal 同款:不设保存按钮，键盘直达)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && (e.key === "s" || e.key === "S")) {
        e.preventDefault();
        void handleSave(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  useEffect(() => {
    onReady?.({
      toXlsxBytes: async () => {
        const workbook = univerApiRef.current?.getActiveWorkbook?.();
        const snapshot = workbook?.save?.() as UniverWorkbookSnapshot | undefined;
        return snapshot ? snapshotToXlsxBytes(snapshot) : null;
      },
      applyRemoteMutations: async (mutations) => {
        const cmd = commandServiceRef.current;
        if (!cmd) return;
        // Univer 每次 createWorkbook 生成随机 unitId，mutation params 里带的是
        // 发起端 unitId；回放到本页前必须改成本页工作簿 id，否则命令静默不生效。
        const localUnitId = univerApiRef.current?.getActiveWorkbook?.()?.getId?.();
        for (const m of mutations) {
          try {
            const params: Record<string, unknown> = { ...(m.params || {}) };
            if (localUnitId && typeof params.unitId === "string") params.unitId = localUnitId;
            await cmd.executeCommand(m.id, params, { fromCollab: true });
          } catch {
            /* 单个 mutation 不兼容不阻塞后续 */
          }
        }
      },
    });
  }, [onReady]);

  return (
    <div className={`cf-xlsx${className ? ` ${className}` : ""}`}>
      <div className="cf-xlsx__stage">
      {booting ? (
        <div className="cf-xlsx__overlay">
          <p className="cf-xlsx__hint">正在加载表格…</p>
        </div>
      ) : null}
      {bootError ? (
        <div className="cf-xlsx__overlay">
          <p className="cf-xlsx__hint cf-xlsx__hint--error">表格加载失败：{bootError}</p>
        </div>
      ) : null}
      {saveNote || saving ? (
        <span className="cf-xlsx__save-note" role="status">
          {saving ? "正在保存…" : saveNote}
        </span>
      ) : null}
      <div
        className="cf-xlsx__canvas"
        id={containerId.current}
        ref={containerRef}
        style={{ visibility: booting || bootError ? "hidden" : "visible" }}
      />
      </div>
    </div>
  );
}
