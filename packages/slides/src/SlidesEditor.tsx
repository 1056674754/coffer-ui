import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";

import type { CollabRole, SlidesHost } from "@coffer-ui/core";
import { PowerPointViewer, defaultThemeColors, themeToCssVars } from "pptx-react-viewer";
import type { PowerPointViewerHandle, ViewerTheme } from "pptx-react-viewer";

import { buildSlidesCollaboration, type SlidesViewerCollaboration } from "./collab";
import { SlidesContextPanel, SlidesNewSlideButton, SlidesToolbar, type KbDrawTool } from "./SlidesToolbar";
import {
  SIMPLE_MODE_HIDDEN_ACTIONS,
  readStoredEditorMode,
  storeEditorMode,
  type SlidesEditorMode,
} from "./editorMode";

export type { SlidesEditorMode } from "./editorMode";

export interface SlidesEditorProps {
  readonly host: SlidesHost;
  /** Asset id of the .pptx bytes. */
  readonly assetId: string;
  readonly userName: string;
  readonly userColor?: string;
  readonly role?: CollabRole;
  readonly writeBackDebounceMs?: number;
  /** 只读本地模式：不连协同 WS、不写回（只读成员 / 归档项目） */
  readonly localOnly?: boolean;
  /** 默认精简模式（飞书式压缩编辑器）；"pro" 恢复完整 PowerPoint 功能面板 */
  readonly mode?: SlidesEditorMode;
  readonly className?: string;
  readonly onSaved?: (bytes: Uint8Array) => void;
  readonly onError?: (message: string) => void;
  /** Extra props forwarded to pptx-react-viewer (fonts, autosave, …). */
  readonly viewerProps?: Record<string, unknown>;
}

type ViewerCollabProp = React.ComponentProps<typeof PowerPointViewer>["collaboration"];

/* 飞书式布局常量（沿用 Eduhub KbSlidesPane）：工具栏行高 / 右栏格式面板宽 */
const KB_SLIDES_TOOLBAR_H = 50;
const KB_SLIDES_PANEL_W = 290;

/**
 * <SlidesEditor> — 沿用 Eduhub KbSlidesPane / KbSlidesToolbar / KbSlidesContextPanel
 * 的飞书式拼装：左侧缩略图 + 顶部 50px 插入/格式/历史/缩放工具栏 + 右侧常开格式面板；
 * 只把数据读写/协同适配到 Coffer SlidesHost，并保留内置 Yjs 协同与 owner 写回。
 */
export function SlidesEditor(props: SlidesEditorProps) {
  const { host, assetId, userName, userColor, role, writeBackDebounceMs, mode, className, onSaved, onError, viewerProps, localOnly = false } = props;
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [collab, setCollab] = useState<SlidesViewerCollaboration | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const [editorMode, setEditorModeState] = useState<SlidesEditorMode>(() => mode ?? readStoredEditorMode());
  /* 右栏格式面板：默认常开（Eduhub 飞书位）；工具栏「格式」可手动收，收后画布自动让位不空留 */
  const [formatOpen, setFormatOpen] = useState(true);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [drawTool, setDrawTool] = useState<KbDrawTool>("select");
  const [contentRev, setContentRev] = useState(0);
  const [deckKey, setDeckKey] = useState(0);
  const [newSlideHost, setNewSlideHost] = useState<HTMLElement | null>(null);
  const newSlideHostRef = useRef<HTMLElement | null>(null);
  const viewerRef = useRef<PowerPointViewerHandle | null>(null);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const hiddenPanelRef = useRef<Array<{ el: HTMLElement; display: string }>>([]);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const onErrorRef = useRef(onError);
  onErrorRef.current = onError;

  const editable = role !== "viewer";
  const editableRef = useRef(editable);
  editableRef.current = editable;
  const simpleMode = editorMode === "simple";

  const {
    onActiveSlideChange,
    onZoomChange,
    onSlideCountChange,
    chromeLayout: viewerChromeLayout,
    hiddenActions: viewerHiddenActions,
    ...restViewerProps
  } = (viewerProps || {}) as Record<string, any>;
  /* 文档内嵌块用 chromeLayout="host"：只保留放映画布，不叠完整编辑器 chrome */
  const embedded = viewerChromeLayout === "host";

  const viewerTheme = useMemo<ViewerTheme>(
    () => ({
      colors: {
        ...defaultThemeColors,
        background: "#111111",
        foreground: "#f0f0f0",
        card: "#181818",
        cardForeground: "#f0f0f0",
        popover: "#1c1c1c",
        popoverForeground: "#f0f0f0",
        primary: "#e5e5e5",
        primaryForeground: "#111111",
        secondary: "#1f1f1f",
        secondaryForeground: "#f0f0f0",
        muted: "#242424",
        mutedForeground: "#a3a3a3",
        accent: "#262626",
        accentForeground: "#f5f5f5",
        destructive: "#e5484d",
        destructiveForeground: "#ffffff",
        border: "#2e2e2e",
        input: "#2e2e2e",
        ring: "#a3a3a3",
      },
    }),
    [],
  );
  const paneVars = useMemo(() => themeToCssVars(viewerTheme), [viewerTheme]);

  useEffect(() => {
    if (mode) setEditorModeState(mode);
  }, [mode]);

  const setEditorMode = useCallback((next: SlidesEditorMode) => {
    setEditorModeState(next);
    storeEditorMode(next);
  }, []);

  const handleContentChanged = useCallback(() => {
    setContentRev((v) => v + 1);
  }, []);

  useEffect(() => {
    let cancelled = false;
    setBytes(null);
    setCollab(null);
    setError(null);
    setSelectedIds([]);
    (async () => {
      try {
        const loaded = await host.loadBytes(assetId);
        if (cancelled) return;
        setBytes(loaded);
        setDeckKey((k) => k + 1);
        if (localOnly) {
          setCollab(null);
          return;
        }
        const config = await host.collab(assetId);
        if (cancelled) return;
        setCollab(
          buildSlidesCollaboration(config, {
            userName,
            userColor,
            role,
            writeBackDebounceMs,
            onWriteBack: async (next) => {
              await host.saveBytes(assetId, next);
              onSavedRef.current?.(next);
            },
          }),
        );
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
        onErrorRef.current?.(message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [assetId, host, localOnly, role, userColor, userName, writeBackDebounceMs]);

  const viewerCollab = useMemo(() => (collab ? (collab as unknown as ViewerCollabProp) : undefined), [collab]);

  /* 精简档 DOM 样式（沿用 Eduhub KbSlidesPane 的 vendor 类名契约）：隐藏内核标题栏、
     Ribbon、备注/状态栏；左缩略图下移给工具栏让出 50px；画布按右栏宽度真实让位。 */
  const simpleChromeCss = useMemo(() => {
    if (!simpleMode || embedded) return null;
    return [
      `.cf-slides div[class*="h-9"][class*="bg-secondary"]{display:none!important}`,
      `.cf-slides div[class*="z-20"][class*="border-b"][class*="bg-secondary"]{display:none!important}`,
      `.cf-slides div[class*="items-center"][class*="border-b"][class*="px-1"][class*="border-border\\/60"]{display:none!important}`,
      `.cf-slides div[class*="border-t"][class*="bg-background"][class*="select-none"]{display:none!important}`,
      `.cf-slides div[class*="border-t"][class*="bg-secondary\\/50"]{display:none!important}`,
      `.cf-slides aside[class*="h-full"] > div:first-child{margin-top:var(--cf-chrome-top,0px)!important}`,
      `.cf-slides div[class*="flex-1"][class*="overflow-auto"]{margin-right:var(--cf-canvas-mr,0px);padding-top:var(--cf-chrome-top,0px);display:grid}`,
      `.cf-slides aside[class*="h-full"] > div[class*="border-t"]{display:none!important}`,
      `.cf-slides aside[class*="h-full"] button[class*="cursor-pointer"]{border-radius:5px!important;overflow:hidden!important}`,
      `.cf-slides aside[class*="h-full"] [class*="space-y-1"] > *{align-items:flex-start!important}`,
      `.cf-slides aside[class*="h-full"]{background:var(--pptx-secondary)!important}`,
    ].join("\n");
  }, [simpleMode, embedded]);

  /* 精简档：隐藏内核右侧检查面板（含外层 flex-shrink-0 定宽容器，释放 ~288px 死空位） */
  const hideKernelPanel = useCallback(() => {
    const root = paneRef.current;
    if (!root) return;
    const propBtn = Array.from(root.querySelectorAll("button")).find((e) =>
      ["属性", "Properties"].includes((e.textContent || "").trim()),
    );
    const panel = propBtn?.closest('[class*="border-l"]') as HTMLElement | null;
    if (!panel) return;
    hiddenPanelRef.current = hiddenPanelRef.current.filter((r) => r.el.isConnected);
    if (panel.style.display !== "none") {
      if (!hiddenPanelRef.current.some((r) => r.el === panel)) hiddenPanelRef.current.push({ el: panel, display: panel.style.display });
      panel.style.display = "none";
    }
    const wrapper = panel.parentElement;
    if (wrapper && wrapper !== root && root.contains(wrapper) && /flex-shrink-0/.test(wrapper.className)) {
      if (wrapper.style.display !== "none") {
        if (!hiddenPanelRef.current.some((r) => r.el === wrapper)) hiddenPanelRef.current.push({ el: wrapper, display: wrapper.style.display });
        wrapper.style.display = "none";
      }
    }
  }, []);

  /* 精简档画布/缩略图/幽灵「新建幻灯片」尾项巡逻（沿用 Eduhub 方案：MutationObserver + 轮询幂等重申） */
  useEffect(() => {
    if (!simpleMode || embedded || !bytes) return;
    const root = paneRef.current;
    if (!root) return;
    const boxMarginRight = `${formatOpen && editableRef.current ? KB_SLIDES_PANEL_W : 0}px`;
    const ensureNewSlideTile = () => {
      if (!editableRef.current) {
        root.querySelector("[data-kb-new-slide-tile]")?.remove();
        if (newSlideHostRef.current) {
          newSlideHostRef.current = null;
          setNewSlideHost(null);
        }
        return;
      }
      const thumbs = root.querySelectorAll<HTMLElement>(
        'aside[class*="h-full"] button[class*="cursor-pointer"]:not([data-kb-new-slide-tile])',
      );
      const last = thumbs[thumbs.length - 1];
      const listEl = last?.parentElement;
      if (!last || !listEl) return;
      let host = listEl.querySelector<HTMLElement>(":scope > [data-kb-new-slide-tile]");
      if (!host) {
        host = document.createElement("div");
        host.setAttribute("data-kb-new-slide-tile", "");
        host.style.cssText = "display:block;flex:0 0 auto;box-sizing:border-box;";
        listEl.appendChild(host);
      }
      const w = Math.round(last.getBoundingClientRect().width);
      if (w > 40) {
        const widthCss = `${w}px`;
        if (host.style.width !== widthCss) host.style.width = widthCss;
      }
      if (newSlideHostRef.current !== host) {
        newSlideHostRef.current = host;
        setNewSlideHost(host);
      }
    };

    const apply = () => {
      hideKernelPanel();
      const canvases = root.querySelectorAll('div[class*="flex-1"][class*="overflow-auto"]');
      for (const el of Array.from(canvases)) {
        if (el.getBoundingClientRect().width < 200) continue;
        const box = el as HTMLElement;
        if (box.style.display !== "grid") box.style.display = "grid";
        const padTop = `var(--cf-chrome-top, 0px)`;
        if (box.style.paddingTop !== padTop) box.style.paddingTop = padTop;
        if (box.style.marginRight !== boxMarginRight) box.style.marginRight = boxMarginRight;
        const stage = box.firstElementChild as HTMLElement | null;
        if (stage && stage.style.margin !== "auto") stage.style.margin = "auto";
        const pages = Array.from(box.querySelectorAll<HTMLElement>('div[class*="shadow-2xl"]')).filter(
          (e) => e.getBoundingClientRect().width > 200,
        );
        const page = pages[0];
        if (page) {
          if (page.style.borderRadius !== "16px") page.style.borderRadius = "16px";
          if (page.style.overflow !== "hidden") page.style.overflow = "hidden";
          const soft = "0 2px 10px rgba(15,23,42,0.08)";
          if (page.style.boxShadow !== soft) page.style.boxShadow = soft;
          const pr = page.getBoundingClientRect();
          const ratio = pr.height > 0 ? pr.width / pr.height : 0;
          if (ratio > 0) {
            const thumbs = root.querySelectorAll<HTMLElement>('aside[class*="h-full"] button[class*="cursor-pointer"]');
            thumbs.forEach((btn) => {
              const frame = btn.querySelector('div[class*="flex-1"], div[data-flex-1]');
              if (!(frame instanceof HTMLElement)) return;
              const w = frame.clientWidth;
              if (w < 40) return;
              const innerH = Math.round((w - 2) / ratio);
              const frameH = `${innerH + 2}px`;
              if (frame.style.height !== frameH) frame.style.height = frameH;
              if (frame.style.borderRadius !== "5px") frame.style.borderRadius = "5px";
              const numCol = btn.firstElementChild as HTMLElement | null;
              if (numCol && numCol.className.includes("w-5")) {
                if (numCol.style.display !== "none") numCol.style.display = "none";
                const span = numCol.querySelector("span");
                if (span && span.parentElement !== btn) btn.appendChild(span);
                if (span) {
                  if (btn.style.position !== "relative") btn.style.position = "relative";
                  span.style.cssText =
                    "position:absolute;right:10px;bottom:8px;z-index:3;" +
                    "font-size:10px;line-height:1;color:var(--pptx-muted-foreground);" +
                    "font-variant-numeric:tabular-nums;pointer-events:none;" +
                    "text-shadow:0 0 3px var(--pptx-card),0 0 3px var(--pptx-card),0 0 3px var(--pptx-card);";
                }
              }
              const l1 = frame.firstElementChild as HTMLElement | null;
              if (l1 && l1.style.height !== `${innerH}px`) l1.style.height = `${innerH}px`;
              const l2 = l1?.firstElementChild as HTMLElement | null;
              if (l2 && l2.style.height !== `${innerH}px`) l2.style.height = `${innerH}px`;
              const scaled = frame.querySelector('div[class*="origin-top-left"]');
              if (scaled instanceof HTMLElement) {
                const sc = `scale(${((w - 2) / 1280).toFixed(5)})`;
                if (scaled.style.transform !== sc) scaled.style.transform = sc;
              }
            });
          }
        }
      }
      ensureNewSlideTile();
    };

    apply();
    const mo = new MutationObserver(() => apply());
    mo.observe(root, { childList: true, subtree: true });
    const iv = window.setInterval(apply, 1200);
    const ro = new ResizeObserver(() => apply());
    ro.observe(root);
    return () => {
      mo.disconnect();
      ro.disconnect();
      window.clearInterval(iv);
      /* 退出精简档/卸载时还原内联修改，避免专业档残留显示:none 或画布让位 */
      hiddenPanelRef.current.forEach(({ el, display }) => {
        if (el.isConnected) el.style.display = display;
      });
      hiddenPanelRef.current = [];
      newSlideHostRef.current = null;
      setNewSlideHost(null);
      root.querySelectorAll<HTMLElement>('div[class*="flex-1"][class*="overflow-auto"]').forEach((box) => {
        box.style.marginRight = "";
        box.style.paddingTop = "";
        if (box.style.display === "grid") box.style.display = "";
      });
      root.querySelectorAll<HTMLElement>('div[class*="shadow-2xl"]').forEach((page) => {
        if (page.style.borderRadius === "16px") page.style.borderRadius = "";
        if (page.style.overflow === "hidden") page.style.overflow = "";
        if (page.style.boxShadow === "0 2px 10px rgba(15,23,42,0.08)") page.style.boxShadow = "";
      });
      root.querySelectorAll<HTMLElement>('aside[class*="h-full"] button[class*="cursor-pointer"]').forEach((btn) => {
        const frame = btn.querySelector<HTMLElement>('div[class*="flex-1"], div[data-flex-1]');
        if (frame) {
          frame.style.height = "";
          if (frame.style.borderRadius === "5px") frame.style.borderRadius = "";
          const l1 = frame.firstElementChild as HTMLElement | null;
          if (l1) l1.style.height = "";
          const l2 = l1?.firstElementChild as HTMLElement | null;
          if (l2) l2.style.height = "";
          const scaled = frame.querySelector<HTMLElement>('div[class*="origin-top-left"]');
          if (scaled) scaled.style.transform = "";
        }
        btn.style.position = "";
      });
      root.querySelectorAll("[data-kb-new-slide-tile]").forEach((el) => el.remove());
    };
  }, [simpleMode, embedded, bytes, deckKey, formatOpen, hideKernelPanel, handleContentChanged]);

  if (error) {
    return (
      <div className={`cf-slides cf-slides--error${className ? ` ${className}` : ""}`} role="alert">
        幻灯片加载失败：{error}
      </div>
    );
  }
  if (!bytes || collab === undefined) {
    return <div className={`cf-slides cf-slides--loading${className ? ` ${className}` : ""}`}>正在加载幻灯片…</div>;
  }

  const rootStyle = {
    ...paneVars,
    "--cf-canvas-mr": formatOpen && editable && !embedded ? `${KB_SLIDES_PANEL_W}px` : "0px",
    "--cf-chrome-top": simpleMode && !embedded && editable ? `${KB_SLIDES_TOOLBAR_H}px` : "0px",
  } as React.CSSProperties;

  const viewerChromeProps: Record<string, unknown> = embedded
    ? { chromeLayout: "host", hiddenActions: viewerHiddenActions }
    : simpleMode
      ? { hiddenActions: SIMPLE_MODE_HIDDEN_ACTIONS }
      : { hiddenActions: viewerHiddenActions };

  return (
    <div
      className={`cf-slides ${simpleMode ? "cf-slides--simple" : "cf-slides--pro"}${embedded ? " cf-slides--embedded" : ""}${editable ? "" : " cf-slides--readonly"}${className ? ` ${className}` : ""}`}
      ref={paneRef}
      style={rootStyle}
    >
      {simpleChromeCss ? <style data-cf-slides-chrome>{simpleChromeCss}</style> : null}
      {newSlideHost && simpleMode && editable && !embedded
        ? createPortal(<SlidesNewSlideButton handleRef={viewerRef} onChanged={handleContentChanged} />, newSlideHost)
        : null}

      {!embedded && !simpleMode && (editable || !editable) ? (
        <div className="cf-slides__probar">
          <span className="cf-slides__probar-label">专业模式</span>
          <span className="cf-slides__probar-spacer" />
          <button type="button" className="cf-slides__probar-btn" onClick={() => setEditorMode("simple")}>
            返回精简版
          </button>
        </div>
      ) : null}

      <div className="cf-slides__stage">
        <PowerPointViewer
          key={`${assetId}:${deckKey}`}
          ref={viewerRef}
          content={bytes}
          fileName={`${assetId}.pptx`}
          filePath={`coffer-slides/${assetId}`}
          canEdit={editable}
          theme={viewerTheme}
          collaboration={viewerCollab}
          autosave={editable}
          autosaveIntervalMs={15000}
          {...restViewerProps}
          {...viewerChromeProps}
          onActiveSlideChange={(index: number) => {
            onActiveSlideChange?.(index);
          }}
          onZoomChange={(value: number) => onZoomChange?.(value)}
          onSlideCountChange={(count: number) => onSlideCountChange?.(count)}
          onSelectionChange={(ids: string[]) => setSelectedIds(ids || [])}
          onActiveToolChange={(tool: unknown) => setDrawTool((tool as KbDrawTool) || "select")}
        />

        {!embedded && simpleMode && editable ? (
          <>
            <div
              className="cf-slides__chrome-toolbar"
              style={{
                position: "absolute",
                left: 0,
                top: 0,
                right: formatOpen ? KB_SLIDES_PANEL_W : 0,
                height: KB_SLIDES_TOOLBAR_H,
                zIndex: 30,
              }}
            >
              <SlidesToolbar
                handleRef={viewerRef}
                onChanged={handleContentChanged}
                drawTool={drawTool}
                formatOpen={formatOpen}
                onToggleFormat={() => setFormatOpen((v) => !v)}
                deckKey={deckKey}
                onPresent={() => {
                  try {
                    viewerRef.current?.setMode?.("present");
                  } catch {
                    /* ignore */
                  }
                }}
                onSwitchMode={() => setEditorMode("pro")}
              />
            </div>
            {formatOpen ? (
              <div
                className="cf-slides__format-panel"
                style={{
                  position: "absolute",
                  right: 0,
                  top: 0,
                  bottom: 0,
                  width: KB_SLIDES_PANEL_W,
                  zIndex: 30,
                  borderLeft: "1px solid var(--pptx-border)",
                  background: "var(--pptx-card)",
                  overflowY: "auto",
                }}
                data-rev={contentRev}
              >
                <SlidesContextPanel handleRef={viewerRef} onChanged={handleContentChanged} selectedIds={selectedIds} />
              </div>
            ) : null}
          </>
        ) : null}

        {!embedded && !editable ? (
          <div className="cf-slides__readonly-bar" aria-label="只读">
            只读
          </div>
        ) : null}
      </div>
    </div>
  );
}
