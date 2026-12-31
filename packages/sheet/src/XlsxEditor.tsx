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

import {
  SHEET_MAX_COLS,
  SHEET_MAX_ROWS,
  sheetRenderDefaults,
  snapshotToXlsxBytes,
  workbookToSnapshot,
  type UniverSheetData,
  type UniverWorkbookSnapshot,
} from "./workbookSnapshot";
export { workbookToSnapshot, snapshotToXlsxBytes } from "./workbookSnapshot";

const CONTAINER_PREFIX = "docs-univer-xlsx-";
let containerSeq = 0;

/** 与 Excel 一致的工作表上限：行号/列标始终可继续延伸，不会停在 20×10 还要留一大块空白 */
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

/** Coffer neutral dark palette for Univer (pure grayscale, no blue sash). */
function neutralUniverTheme(base: any) {
  return {
    ...base,
    primary: {
      ...base.primary,
      50: "#f7f7f7",
      100: "#eeeeee",
      200: "#e3e3e3",
      300: "#d6d6d6",
      400: "#c9c9c9",
      500: "#bdbdbd",
      600: "#b3b3b3",
      700: "#8f8f8f",
      800: "#616161",
      900: "#333333",
    },
    gray: {
      ...base.gray,
      0: "#ffffff",
      50: "#f7f7f7",
      100: "#ededed",
      200: "#dedede",
      300: "#b3b3b3",
      400: "#8f8f8f",
      500: "#636363",
      600: "#3d3d3d",
      700: "#2b2b2b",
      800: "#1f1f1f",
      900: "#171717",
      1000: "#000000",
    },
  };
}

export type XlsxEditorMutation = { id: string; params: Record<string, unknown> };

export type XlsxEditorHandle = {
  /** 取当前编辑内容为 xlsx 字节;未就绪返回 null */
  toXlsxBytes: () => Promise<ArrayBuffer | null>;
  /** 应用来自协同对端的 mutation 序列（fromCollab，不回声给本地监听器） */
  applyRemoteMutations: (mutations: readonly XlsxEditorMutation[]) => Promise<void>;
  /** 新增工作表，返回新表名 */
  addSheet: (name?: string) => string | null;
  /** 重命名当前（或指定）工作表，返回错误文案或 null */
  renameSheet: (name: string, sheetId?: string) => string | null;
  /** 删除当前（或指定）工作表，至少保留一张 */
  deleteSheet: (sheetId?: string) => string | null;
};

export type XlsxEditorProps = {
  /** 初始内容;null = 空白新表 */
  initialBytes: Uint8Array | null;
  /** 保存回调:宿主负责上传(拿 objectKey) */
  onSave: (bytes: ArrayBuffer) => Promise<void>;
  /** 本地 mutation（单元格编辑等）→ 宿主提交到协同房间；来自对端的回放不会触发 */
  onLocalMutations?: (mutations: XlsxEditorMutation[]) => void;
  onReady?: (handle: XlsxEditorHandle) => void;
  /** 只读态（归档项目、文档阅读模式等）：禁止编辑/协同/保存，保留选择、滚动与查看。 */
  readonly readOnly?: boolean;
  readonly className?: string;
  /** 显示工作簿工具条（新增/重命名/删除工作表、导出 xlsx） */
  readonly workbookTools?: boolean;
  /** 导出 xlsx 的默认文件名（不含扩展名） */
  readonly fileName?: string;
};

/** 大表解析优先放到 Worker；不支持/失败/超时时回退主线程解析。 */
async function parseXlsxSnapshot(bytes: Uint8Array): Promise<UniverWorkbookSnapshot> {
  if (typeof Worker !== "undefined") {
    try {
      const snapshot = await new Promise<UniverWorkbookSnapshot>((resolve, reject) => {
        const worker = new Worker("/coffer-ui/chunks/xlsx-parse-worker.js");
        const timer = window.setTimeout(() => {
          worker.terminate();
          reject(new Error("xlsx worker timeout"));
        }, 20000);
        worker.onmessage = (ev: MessageEvent) => {
          window.clearTimeout(timer);
          worker.terminate();
          const data = ev.data || {};
          if (data.error) reject(new Error(String(data.error)));
          else resolve(data.snapshot as UniverWorkbookSnapshot);
        };
        worker.onerror = (ev) => {
          window.clearTimeout(timer);
          worker.terminate();
          reject(new Error(ev.message || "xlsx worker failed"));
        };
        const copy = bytes.slice().buffer;
        worker.postMessage({ buffer: copy }, [copy]);
      });
      if (snapshot && snapshot.sheets) return snapshot;
    } catch {
      /* 回退主线程 */
    }
  }
  const XLSX = await import("@e965/xlsx");
  return workbookToSnapshot(XLSX.read(bytes, { type: "array" }));
}

export function XlsxEditor({ initialBytes, onSave, onLocalMutations, onReady, readOnly = false, className, workbookTools = false, fileName }: XlsxEditorProps) {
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
  const readOnlyRef = useRef(readOnly);
  readOnlyRef.current = readOnly;
  const commandServiceRef = useRef<any>(null);

  useEffect(() => {
    let disposed = false;
    let rafId = 0;
    let cleanupVirtual: (() => void) | null = null;
    (async () => {
      setBooting(true);
      setBootError("");
      try {
        const [{ createUniver, defaultTheme, LocaleType }, UniverSheetsCorePresetMod, { IRenderManagerService }] = await Promise.all([
          import("@univerjs/presets"),
          import("@univerjs/preset-sheets-core"),
          import("@univerjs/engine-render"),
        ]);
        const UniverPresetLocale = (await import("@univerjs/preset-sheets-core/locales/zh-CN")).default;
        if (disposed) return;

        const snapshot = initialBytes
          ? await parseXlsxSnapshot(initialBytes)
          : {
              sheetOrder: ["sheet-0"],
              sheets: {
                "sheet-0": { ...sheetRenderDefaults(), id: "sheet-0", name: "Sheet1", rowCount: SHEET_MAX_ROWS, columnCount: SHEET_MAX_COLS, cellData: {} },
              },
            };
        const sheetBounds = new Map<string, { rows: number; cols: number }>();
        for (const [id, sheet] of Object.entries(snapshot.sheets)) {
          let rows = 0;
          let cols = 0;
          const cd = (sheet as UniverSheetData).cellData || {};
          for (const rk of Object.keys(cd)) {
            const r = Number(rk);
            rows = Math.max(rows, r + 1);
            for (const ck of Object.keys(cd[r] || {})) cols = Math.max(cols, Number(ck) + 1);
          }
          sheetBounds.set(id, { rows, cols });
        }

        const neutralTheme = neutralUniverTheme(defaultTheme);
        const { univer, univerAPI } = createUniver({
          locale: LocaleType.ZH_CN,
          locales: { [LocaleType.ZH_CN]: UniverPresetLocale },
          theme: neutralTheme,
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
        univerAPI.setTheme?.(neutralTheme);
        univerAPI.createWorkbook(snapshot as never);
        univerApiRef.current = univerAPI;
        try {
          univerAPI.getActiveWorkbook?.()?.setEditable?.(!readOnlyRef.current);
        } catch {
          /* 权限 API 不可用时仍由输入层与保存层兜底 */
        }

        // 只有滚动条的“虚拟范围”按需增长，工作表本身始终是 1,048,576 × 16,384：
        // 初始 ScrollBar content 只取当前视口 + 少量余量（滑块接近满格，类似 WPS 新表）；
        // 滚到边缘后把虚拟 content 延伸到当前位置；滚轮/键盘/滚动条拖动都不受这个虚拟范围限制，
        // 不改 worksheet 的 rowCount/columnCount，也不会触发协同 mutation 或自动保存。
        const injector = (univer as any).__getInjector?.();
        const renderManager = injector?.get?.(IRenderManagerService);
        const installVirtualScrollbar = (): boolean => {
          if (disposed) return true;
          const wb = univerAPI.getActiveWorkbook?.();
          const unitId = wb?.getId?.();
          if (!unitId || !renderManager) return false;
          let render = renderManager.getRenderUnitById?.(unitId) ?? renderManager.getRender?.(unitId);
          if (!render) {
            const all = Array.from((renderManager.getRenderAll?.() as Map<string, any> | undefined)?.values?.() || []);
            render = all[all.length - 1];
          }
          const scene = render?.scene;
          const viewport = scene?.getMainViewport?.() ?? scene?.getViewport?.("viewMain");
          const bar = viewport?.getScrollBar?.();
          if (!viewport || !bar) return false;
          if ((bar as any).__cofferVirtualScroll) return true;

          const origResize = bar.resize.bind(bar);
          let vw = 0;
          let vh = 0;
          let cw = 0;
          let ch = 0;
          let virtualRows = 0;
          let virtualCols = 0;
          let busy = false;

          const activeBounds = () => {
            const sheetId = univerAPI.getActiveWorkbook?.()?.getActiveSheet?.()?.getSheetId?.();
            return (sheetId && sheetBounds.get(sheetId)) || { rows: 0, cols: 0 };
          };
          const desired = () => {
            if (!(vw > 0) || !(vh > 0) || !(cw > 0) || !(ch > 0)) return null;
            const rowUnit = ch / SHEET_MAX_ROWS;
            const colUnit = cw / SHEET_MAX_COLS;
            if (!(rowUnit > 0) || !(colUnit > 0)) return null;
            const scaleY = Math.abs(scene?.scaleY || 1);
            const scaleX = Math.abs(scene?.scaleX || 1);
            const startRow = Math.max(0, (viewport.viewportScrollY * scaleY) / rowUnit);
            const startCol = Math.max(0, (viewport.viewportScrollX * scaleX) / colUnit);
            const visRows = Math.max(1, vh / rowUnit);
            const visCols = Math.max(1, vw / colUnit);
            const used = activeBounds();
            const bufferRows = Math.max(3, Math.round(visRows * 0.15));
            const bufferCols = Math.max(2, Math.round(visCols * 0.2));
            return {
              rowUnit,
              colUnit,
              wantRows: Math.min(SHEET_MAX_ROWS, Math.max(used.rows + 1, Math.ceil(startRow + visRows + bufferRows))),
              wantCols: Math.min(SHEET_MAX_COLS, Math.max(used.cols + 1, Math.ceil(startCol + visCols + bufferCols))),
            };
          };
          const remapScroll = () => {
            try {
              const mapped = viewport.transViewportScroll2ScrollValue(viewport.viewportScrollX, viewport.viewportScrollY);
              viewport.scrollX = Math.max(0, Math.min(mapped.x, bar.limitX ?? mapped.x));
              viewport.scrollY = Math.max(0, Math.min(mapped.y, bar.limitY ?? mapped.y));
            } catch {
              /* noop */
            }
          };
          const applyVirtualSizes = () => {
            if (busy) return;
            const d = desired();
            if (!d) return;
            const nextRows = Math.max(virtualRows, d.wantRows);
            const nextCols = Math.max(virtualCols, d.wantCols);
            if (nextRows === virtualRows && nextCols === virtualCols) return;
            virtualRows = nextRows;
            virtualCols = nextCols;
            busy = true;
            try {
              origResize(vw, vh, Math.min(cw, virtualCols * d.colUnit), Math.min(ch, virtualRows * d.rowUnit));
              remapScroll();
              bar.makeDirty?.(true, true);
            } finally {
              busy = false;
            }
          };
          bar.resize = function (vwIn: number, vhIn: number, cwIn: number, chIn: number) {
            if (!(vwIn > 0) || !(vhIn > 0)) {
              origResize(vwIn, vhIn, cwIn, chIn);
              return;
            }
            vw = vwIn;
            vh = vhIn;
            cw = cwIn;
            ch = chIn;
            const d = desired();
            if (!d) {
              origResize(vw, vh, cw, ch);
              return;
            }
            virtualRows = Math.max(virtualRows, d.wantRows);
            virtualCols = Math.max(virtualCols, d.wantCols);
            busy = true;
            try {
              origResize(vw, vh, Math.min(cw, virtualCols * d.colUnit), Math.min(ch, virtualRows * d.rowUnit));
              remapScroll();
              bar.makeDirty?.(true, true);
            } finally {
              busy = false;
            }
          };
          (bar as any).__cofferVirtualScroll = true;

          let scrollSub: { unsubscribe?: () => void } | null = null;
          try {
            scrollSub = viewport.onScrollAfter$?.subscribeEvent?.(() => applyVirtualSizes()) ?? null;
          } catch {
            /* noop */
          }
          // Univer 可能已先完成一次布局 resize：把当时真实的 content 尺寸接进来再套虚拟范围
          vw = bar._viewportW || vw;
          vh = bar._viewportH || vh;
          cw = bar._contentW || cw;
          ch = bar._contentH || ch;
          applyVirtualSizes();
          cleanupVirtual = () => {
            try {
              scrollSub?.unsubscribe?.();
            } catch {
              /* noop */
            }
          };
          return true;
        };
        const waitForViewport = () => {
          if (disposed) return;
          try {
            if (installVirtualScrollbar()) return;
          } catch {
            /* 等下一帧再试 */
          }
          rafId = requestAnimationFrame(waitForViewport);
        };
        waitForViewport();

        // 协同：Univer 1.7 的 ICommandService 暴露 onMutationExecutedForCollab，
        // 只回调需要同步的 mutation（含 syncOnly）；fromCollab 回放不再回声。
        try {
          const injector = (univer as any).__getInjector?.();
          const commandService = injector?.get?.(ICommandService) as any;
          if (commandService?.onMutationExecutedForCollab) {
            commandServiceRef.current = commandService;
            commandService.onMutationExecutedForCollab((info: any, options: any) => {
              if (options?.fromCollab) return;
              if (readOnlyRef.current) return;
              if (!info || typeof info.id !== "string" || info.params == null) return;
              // 只同步工作簿内容/结构的 mutation：富文本编辑器的内部 doc 缓冲与公式
              // 计算进度属于本机 UI 状态，不适合跨端重放（会干扰对端选区/编辑态）。
              if (info.id.startsWith("doc.mutation.") || info.id.startsWith("formula.mutation.")) return;
              onLocalMutationsRef.current?.([{ id: info.id, params: info.params }]);
              // 只有真正的工作簿内容 mutation 才触发自动保存；滚动/选区/悬停等视图命令不落盘。
              scheduleAutoSaveRef.current?.();
            });
          }
        } catch {
          /* 协同钩子不可用则退化为单机编辑 */
        }

        // 自动保存改由上方内容 mutation 钩子触发（滚动/选区等视图命令不触发）；
        // Ctrl+S 仍作为手动兜底，提示明说"已自动保存"。
      } catch (err) {
        if (!disposed) setBootError(err instanceof Error ? err.message : String(err));
      } finally {
        if (!disposed) setBooting(false);
      }
    })();
    return () => {
      disposed = true;
      if (rafId) cancelAnimationFrame(rafId);
      try { cleanupVirtual?.(); } catch { /* noop */ }
      cleanupVirtual = null;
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
    if (!apiRef || savingRef.current || readOnlyRef.current) return;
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

  // 只读态切换（例如文档在编辑/阅读模式间切换）：直接切换 Univer 工作簿可编辑权限。
  useEffect(() => {
    if (booting || bootError) return;
    try {
      univerApiRef.current?.getActiveWorkbook?.()?.setEditable?.(!readOnly);
    } catch {
      /* noop */
    }
  }, [readOnly, booting, bootError]);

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
        if (!readOnlyRef.current) void handleSave(true);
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
      addSheet: (name) => {
        const wb = univerApiRef.current?.getActiveWorkbook?.();
        if (!wb) return null;
        const existing = new Set<string>((wb.getSheets?.() || []).map((s: any) => String(s.getSheetName?.() || "")));
        let next = (name || "").trim();
        if (!next) {
          let i = existing.size + 1;
          while (existing.has(`Sheet${i}`)) i += 1;
          next = `Sheet${i}`;
        }
        if (existing.has(next)) return null;
        try {
          const sheet = wb.insertSheet(next);
          if (sheet?.activate) sheet.activate();
          scheduleAutoSaveRef.current?.();
          return next;
        } catch {
          return null;
        }
      },
      renameSheet: (name, sheetId) => {
        const wb = univerApiRef.current?.getActiveWorkbook?.();
        if (!wb) return "表格尚未就绪";
        const next = name.trim();
        if (!next) return "工作表名称不能为空";
        if (next.length > 31) return "工作表名称不能超过 31 个字符";
        if (/[\\/?*\[\]:]/.test(next)) return "工作表名称不能包含 \\ / ? * [ ] :";
        const sheets = wb.getSheets?.() || [];
        const target = sheetId ? sheets.find((s: any) => s.getSheetId?.() === sheetId) : wb.getActiveSheet?.();
        if (!target) return "未找到工作表";
        if (sheets.some((s: any) => s !== target && s.getSheetName?.() === next)) return "已存在同名工作表";
        try {
          target.setName(next);
          scheduleAutoSaveRef.current?.();
          return null;
        } catch (err) {
          return err instanceof Error ? err.message : "重命名失败";
        }
      },
      deleteSheet: (sheetId) => {
        const wb = univerApiRef.current?.getActiveWorkbook?.();
        if (!wb) return "表格尚未就绪";
        const sheets = wb.getSheets?.() || [];
        if (sheets.length <= 1) return "至少保留一张工作表";
        const target = sheetId ? sheets.find((s: any) => s.getSheetId?.() === sheetId) : wb.getActiveSheet?.();
        if (!target) return "未找到工作表";
        try {
          wb.deleteSheet(target);
          scheduleAutoSaveRef.current?.();
          return null;
        } catch (err) {
          return err instanceof Error ? err.message : "删除工作表失败";
        }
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

  const runWorkbookOp = (op: "add" | "rename" | "delete" | "export") => {
    const apiRef = univerApiRef.current;
    if (!apiRef) return;
    try {
      if (op === "export") {
        void (async () => {
          const wb = apiRef.getActiveWorkbook?.();
          const snapshot = wb?.save?.() as UniverWorkbookSnapshot | undefined;
          if (!snapshot) return;
          const bytes = await snapshotToXlsxBytes(snapshot);
          const blob = new Blob([bytes], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `${(fileName || "工作簿").replace(/\.xlsx$/i, "")}.xlsx`;
          document.body.appendChild(a);
          a.click();
          a.remove();
          window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        })();
        return;
      }
      if (readOnlyRef.current) return;
      const wb = apiRef.getActiveWorkbook?.();
      if (!wb) return;
      if (op === "add") {
        const sheets = wb.getSheets?.() || [];
        const existing = new Set<string>(sheets.map((s: any) => String(s.getSheetName?.() || "")));
        let i = sheets.length + 1;
        while (existing.has(`Sheet${i}`)) i += 1;
        const sheet = wb.insertSheet(`Sheet${i}`);
        sheet?.activate?.();
        scheduleAutoSaveRef.current?.();
      } else if (op === "rename") {
        const sheet = wb.getActiveSheet?.();
        if (!sheet) return;
        const current = String(sheet.getSheetName?.() || "");
        const next = window.prompt("重命名工作表", current);
        if (next == null || next.trim() === current) return;
        const trimmed = next.trim();
        if (!trimmed) { setSaveNote("工作表名称不能为空"); return; }
        if (trimmed.length > 31) { setSaveNote("工作表名称不能超过 31 个字符"); return; }
        if (/[\\/?*\[\]:]/.test(trimmed)) { setSaveNote("工作表名称不能包含 \\ / ? * [ ] :"); return; }
        const dup = (wb.getSheets?.() || []).some((s: any) => s !== sheet && s.getSheetName?.() === trimmed);
        if (dup) { setSaveNote("已存在同名工作表"); return; }
        sheet.setName(trimmed);
        scheduleAutoSaveRef.current?.();
      } else if (op === "delete") {
        const sheets = wb.getSheets?.() || [];
        if (sheets.length <= 1) { setSaveNote("至少保留一张工作表"); return; }
        const sheet = wb.getActiveSheet?.();
        if (!sheet) return;
        wb.deleteSheet(sheet);
        scheduleAutoSaveRef.current?.();
      }
    } catch (err) {
      setSaveNote(`操作失败：${err instanceof Error ? err.message : String(err)}`);
    }
  };

  return (
    <div className={`cf-xlsx${className ? ` ${className}` : ""}`}>
      {workbookTools ? (
        <div className="cf-xlsx__toolbar" role="toolbar" aria-label="工作表操作">
          {!readOnly ? (
            <>
              <button className="cf-xlsx__tool" type="button" onClick={() => runWorkbookOp("add")} title="新增工作表">新增工作表</button>
              <button className="cf-xlsx__tool" type="button" onClick={() => runWorkbookOp("rename")} title="重命名当前工作表">重命名</button>
              <button className="cf-xlsx__tool" type="button" onClick={() => runWorkbookOp("delete")} title="删除当前工作表（至少保留一张）">删除工作表</button>
            </>
          ) : null}
          <button className="cf-xlsx__tool" type="button" onClick={() => runWorkbookOp("export")} title="导出为 .xlsx">导出 xlsx</button>
        </div>
      ) : null}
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
