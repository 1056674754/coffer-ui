import React, { useCallback, useEffect, useRef, useState } from "react";

import { KEYS } from "platejs";
import { PlateElement, useReadOnly, type PlateElementProps } from "platejs/react";

import { DocsBlockRemove } from "./DocsBlockRemove";
import { DocsUploadStateCard, readUploadFields } from "./DocsFileCard";
import { removeFailedBlock, retryUpload } from "./DocsFileUpload";
import { readEmbedItemId, refocusDocsEditor, useDocsEditorRoot, useDocsHost, type DocsEmbedCandidate, type DocsEmbedKind } from "./DocsHost";
import { DocsIcon } from "./DocsIcon";
import { FileTypeIcon } from "./DocsLinkCard";
import { DOCS_BITABLE_EMBED_TYPE, DOCS_SHEET_EMBED_TYPE, DOCS_SLIDES_EMBED_TYPE } from "./embedTypes";

type DocsEmbedElement = {
  readonly type?: unknown;
  readonly itemId?: unknown;
  readonly title?: unknown;
  readonly fileName?: unknown;
  readonly uploadId?: unknown;
  readonly uploadError?: unknown;
  readonly embedHeight?: unknown;
  readonly children?: ReadonlyArray<{ readonly text?: string }>;
};

export type DocsEmbedKindMeta = {
  readonly kind: DocsEmbedKind;
  readonly label: string;
  readonly iconKind: "bitable" | "sheet" | "slides";
  readonly iconLabel: string;
  readonly defaultName: string;
  readonly accept: string;
  readonly placeholder: string;
};

export const DOCS_EMBED_META: Record<DocsEmbedKind, DocsEmbedKindMeta> = {
  table: {
    kind: "table",
    label: "多维表格",
    iconKind: "bitable",
    iconLabel: "BIT",
    defaultName: "多维表格",
    accept: "",
    placeholder: "搜索项目里的多维表格（Esc 取消）",
  },
  sheet: {
    kind: "sheet",
    label: "电子表格",
    iconKind: "sheet",
    iconLabel: "XLS",
    defaultName: "表格.xlsx",
    accept: ".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    placeholder: "搜索项目里的电子表格，或上传 .xlsx（Esc 取消）",
  },
  slides: {
    kind: "slides",
    label: "幻灯片",
    iconKind: "slides",
    iconLabel: "PPT",
    defaultName: "幻灯片.pptx",
    accept: ".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation",
    placeholder: "搜索项目里的幻灯片，或上传 .pptx（Esc 取消）",
  },
};

export function embedKindFromNodeType(type: unknown): DocsEmbedKind | null {
  if (type === DOCS_BITABLE_EMBED_TYPE) return "table";
  if (type === DOCS_SHEET_EMBED_TYPE) return "sheet";
  if (type === DOCS_SLIDES_EMBED_TYPE) return "slides";
  return null;
}

type PickerState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly items: readonly DocsEmbedCandidate[] }
  | { readonly kind: "error"; readonly message: string };

/**
 * 内容嵌入块（多维表格 / 电子表格 / 幻灯片）的统一块壳。
 *
 * 包内负责：选择面板（项目内已有内容项 + 可选上传 .xlsx/.pptx）、上传中/失败
 * 状态、页脚与名称、悬浮编辑/删除按钮。真正的内容渲染与存储由宿主的
 * `DocsHostAdapter.renderEmbed` / `uploadContentFile` 接入（Coffer 内容中心复用
 * SheetPane / SlidesPane / BitablePane 实时协同组件）。
 */
export function DocsContentEmbed(props: PlateElementProps) {
  const element = props.element as DocsEmbedElement;
  const editor = props.editor as any;
  const readOnly = useReadOnly();
  const rootRef = useDocsEditorRoot();
  const host = useDocsHost();
  const kind = embedKindFromNodeType(element.type) ?? "sheet";
  const meta = DOCS_EMBED_META[kind];
  const itemId = readEmbedItemId(element as unknown as Record<string, unknown>);
  const committed = itemId !== null;
  const [editing, setEditing] = useState(!committed);
  const [picker, setPicker] = useState<PickerState>({ kind: "idle" });
  const [query, setQuery] = useState("");
  const [pickerError, setPickerError] = useState("");
  const [busy, setBusy] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [draftHeight, setDraftHeight] = useState<number | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const prevCommittedRef = useRef(committed);

  // 拖/粘上传完成：itemId 从无到有 → 自动退出编辑态（编辑已有块时不受影响）
  useEffect(() => {
    if (committed && !prevCommittedRef.current) setEditing(false);
    prevCommittedRef.current = committed;
  }, [committed]);

  useEffect(() => {
    if (editing && !readOnly) {
      panelRef.current?.focus();
      inputRef.current?.focus();
    }
  }, [editing, readOnly]);

  // 打开面板时拉取项目内候选内容
  useEffect(() => {
    if (!editing || readOnly) return;
    if (!host.listEmbedCandidates) {
      setPicker({ kind: "ready", items: [] });
      return;
    }
    let active = true;
    setPicker({ kind: "loading" });
    setQuery("");
    setPickerError("");
    void host
      .listEmbedCandidates(kind)
      .then((items) => {
        if (active) setPicker({ kind: "ready", items });
      })
      .catch((err: unknown) => {
        if (active) setPicker({ kind: "error", message: err instanceof Error ? err.message : `${meta.label}列表加载失败` });
      });
    return () => {
      active = false;
    };
  }, [editing, host, kind, meta.label, readOnly]);

  const embedPath = useCallback(() => editor.api.findPath(props.element), [editor, props.element]);

  const persistedHeight = (() => {
    const raw = element.embedHeight;
    const n = typeof raw === "number" ? raw : Number(raw);
    return Number.isFinite(n) && n > 0 ? Math.min(1200, Math.max(240, Math.round(n))) : 420;
  })();
  const shellHeight = draftHeight ?? persistedHeight;
  const startResize = (event: React.PointerEvent<HTMLDivElement>) => {
    if (readOnly || maximized) return;
    event.preventDefault();
    event.stopPropagation();
    const startY = event.clientY;
    const startHeight = shellHeight;
    let next = startHeight;
    const target = event.currentTarget;
    try { target.setPointerCapture(event.pointerId); } catch { /* noop */ }
    const onMove = (ev: PointerEvent) => {
      next = Math.min(1200, Math.max(240, Math.round(startHeight - (ev.clientY - startY))));
      setDraftHeight(next);
    };
    const onUp = () => {
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerup", onUp);
      window.removeEventListener("pointercancel", onUp);
      setDraftHeight(null);
      const path = embedPath();
      if (path && next !== persistedHeight) editor.tf.setNodes({ embedHeight: next }, { at: path });
    };
    window.addEventListener("pointermove", onMove);
    window.addEventListener("pointerup", onUp);
    window.addEventListener("pointercancel", onUp);
  };

  useEffect(() => {
    if (!maximized) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        setMaximized(false);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [maximized]);

  const refocusNextParagraph = (path: number[]) => {
    const lastIndex = path[path.length - 1] ?? 0;
    const nextPath = [...path.slice(0, -1), lastIndex + 1];
    if (editor.children[lastIndex + 1] === undefined) {
      editor.tf.insertNodes({ children: [{ text: "" }], type: editor.getType(KEYS.p) }, { at: nextPath });
    }
    refocusDocsEditor(rootRef, editor, editor.api.start(nextPath) ?? undefined);
  };

  const commitAttrs = (attrs: Record<string, unknown>) => {
    if (editor.dom?.readOnly) return;
    const path = embedPath();
    if (!path) return;
    editor.tf.setNodes(attrs, { at: path });
    editor.tf.unsetNodes("uploadError", { at: path });
    setEditing(false);
    refocusNextParagraph(path);
  };

  const cancelEdit = () => {
    if (editor.dom?.readOnly) return;
    if (committed) {
      setEditing(false);
      return;
    }
    const path = embedPath();
    if (!path) return;
    editor.tf.setNodes({ type: editor.getType(KEYS.p) }, { at: path });
    editor.tf.unsetNodes("itemId", { at: path });
    editor.tf.unsetNodes("title", { at: path });
    editor.tf.unsetNodes("fileName", { at: path });
    refocusDocsEditor(rootRef, editor, editor.api.start(path) ?? undefined);
  };

  const handlePickFile = async (file: File) => {
    if (editor.dom?.readOnly || kind === "table") return;
    const lower = file.name.toLowerCase();
    if (kind === "sheet" && !lower.endsWith(".xlsx")) {
      setPickerError("电子表格嵌入仅支持 .xlsx 文件");
      return;
    }
    if (kind === "slides" && !lower.endsWith(".pptx")) {
      setPickerError("幻灯片嵌入仅支持 .pptx 文件");
      return;
    }
    if (!host.uploadContentFile) {
      setPickerError("当前宿主未接入文件上传");
      return;
    }
    setBusy(true);
    setPickerError("");
    try {
      const res = await host.uploadContentFile(kind, file);
      commitAttrs({ itemId: res.itemId, title: res.title, fileName: file.name });
    } catch (err) {
      setPickerError(err instanceof Error ? err.message : "上传失败");
    } finally {
      setBusy(false);
    }
  };

  // 上传中 / 失败状态（拖入/粘贴 .xlsx/.pptx 时由状态机接管）
  {
    const { uploadId, uploadError } = readUploadFields(element);
    if (uploadId || uploadError) {
      return (
        <PlateElement as="div" className={`docs-embed docs-embed--${kind} docs-sheet--uploading`} {...props}>
          <DocsUploadStateCard
            error={uploadError}
            fileName={typeof element.fileName === "string" && element.fileName ? element.fileName : meta.defaultName}
            label={meta.iconLabel}
            onRemove={() => removeFailedBlock(editor, props.element as never, rootRef)}
            onRetry={uploadId && uploadError && kind !== "table" ? () => retryUpload(editor, uploadId, kind) : undefined}
          />
        {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
      );
    }
  }

  if (readOnly && !committed) {
    return (
      <PlateElement as="div" className={`docs-embed docs-embed--${kind}`} {...props}>
        <div className="docs-embed__readonly" contentEditable={false}>{meta.label}尚未设置 · 只读</div>
      {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
    );
  }

  if ((editing || !committed) && !readOnly) {
    const keyword = query.trim().toLowerCase();
    const items = picker.kind === "ready" ? picker.items : [];
    const visible = keyword ? items.filter((item) => item.title.toLowerCase().includes(keyword)) : items;
    const canUpload = kind !== "table" && !!host.uploadContentFile;
    return (
      <PlateElement as="div" className={`docs-embed docs-embed--${kind} docs-embed--editing`} {...props}>
        <div
          className="docs-bitable-picker"
          contentEditable={false}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancelEdit();
            }
          }}
          ref={panelRef}
          tabIndex={-1}
        >
          <div className="docs-bitable-picker__head">
            <span className="docs-bitable__badge">
              <FileTypeIcon kind={meta.iconKind} label={meta.iconLabel} size={22} />
            </span>
            <input
              className="docs-bitable__input"
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                event.stopPropagation();
                if (event.key === "Enter") {
                  event.preventDefault();
                  const first = visible[0];
                  if (first) commitAttrs({ itemId: first.id, title: first.title });
                }
                if (event.key === "Escape") {
                  event.preventDefault();
                  cancelEdit();
                }
              }}
              placeholder={meta.placeholder}
              ref={inputRef}
              spellCheck={false}
              type="text"
              value={query}
            />
          </div>
          {canUpload ? (
            <div className="docs-embed-picker__upload">
              <button
                className="docs-embed-picker__upload-btn"
                disabled={busy}
                onClick={() => fileRef.current?.click()}
                onMouseDown={(event) => event.preventDefault()}
                type="button"
              >
                <DocsIcon name="add" size="small" />
                <span>{busy ? "正在上传…" : kind === "sheet" ? "上传 .xlsx 新建电子表格并嵌入" : "上传 .pptx 新建幻灯片并嵌入"}</span>
              </button>
              <input
                accept={meta.accept}
                contentEditable={false}
                hidden
                onChange={(event) => {
                  const file = event.target.files?.[0];
                  if (file) void handlePickFile(file);
                  event.target.value = "";
                }}
                ref={fileRef}
                type="file"
              />
            </div>
          ) : null}
          <div className="docs-bitable-picker__body">
            <div className="docs-bitable-picker__list">
              {picker.kind === "loading" ? <p className="docs-bitable-picker__hint">正在加载项目里的{meta.label}…</p> : null}
              {picker.kind === "error" ? <p className="docs-bitable-picker__hint">{picker.message}</p> : null}
              {picker.kind === "ready" && items.length === 0 ? (
                <p className="docs-bitable-picker__hint">
                  项目里还没有{meta.label}{kind === "table" ? "，可先在内容中心新建一个多维表格" : "，可上传文件自动新建，或在内容中心新建"}。
                </p>
              ) : null}
              {picker.kind === "ready" && items.length > 0 && visible.length === 0 ? (
                <p className="docs-bitable-picker__hint">没有匹配「{query.trim()}」的{meta.label}。</p>
              ) : null}
              {visible.map((item) => (
                <button
                  className="docs-bitable-picker__row"
                  key={item.id}
                  onClick={() => commitAttrs({ itemId: item.id, title: item.title })}
                  onMouseDown={(event) => event.preventDefault()}
                  type="button"
                >
                  <span className="docs-bitable-picker__row-icon">
                    <FileTypeIcon kind={meta.iconKind} label={meta.iconLabel} size={16} />
                  </span>
                  <span className="docs-bitable-picker__row-name">{item.title || "未命名"}</span>
                </button>
              ))}
            </div>
            {pickerError ? <p className="docs-sheet__hint docs-sheet__hint--error">{pickerError}</p> : null}
          </div>
        </div>
      {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
    );
  }

  const titleAttr = typeof element.title === "string" && element.title ? element.title : null;
  const fileNameAttr = typeof element.fileName === "string" && element.fileName ? element.fileName : null;
  const footerTitle = titleAttr || fileNameAttr || meta.defaultName;
  const hostBody = itemId !== null && host.renderEmbed
    ? host.renderEmbed({
        kind,
        itemId,
        attrs: element as unknown as Record<string, unknown>,
        readOnly,
        update: (next) => {
          if (editor.dom?.readOnly) return;
          const path = embedPath();
          if (path) editor.tf.setNodes(next, { at: path });
        },
        remove: () => {
          if (editor.dom?.readOnly) return;
          const path = embedPath();
          if (!path) return;
          editor.tf.removeNodes({ at: path });
          refocusNextParagraph(path);
        },
        openPicker: () => setEditing(true),
      })
    : null;

  return (
    <PlateElement as="div" className={`docs-embed docs-embed--${kind}`} {...props}>
      <div className={`docs-embed-shell${maximized ? " docs-embed-shell--maximized" : ""}`} contentEditable={false}>
        {hostBody ? (
          <div
            className={`docs-embed__body docs-embed__body--${kind}`}
            style={maximized ? undefined : { height: `${shellHeight}px` }}
          >{hostBody}</div>
        ) : (
          <div className="docs-embed__fallback">
            <span className="docs-embed__fallback-title">嵌入块 · {meta.label}</span>
            <span className="docs-embed__fallback-hint">当前宿主未接入渲染组件</span>
          </div>
        )}
        <div className="docs-embed-shell__footer">
          <span className="docs-embed-shell__footer-icon">
            <FileTypeIcon kind={meta.iconKind} label={meta.iconLabel} size={16} />
          </span>
          {host.openContent && itemId !== null ? (
            <button
              className="docs-embed-shell__footer-name docs-embed-shell__footer-name--link"
              onClick={() => host.openContent?.(kind, itemId)}
              onMouseDown={(event) => event.preventDefault()}
              title={`打开${meta.label}`}
              type="button"
            >
              {footerTitle}
            </button>
          ) : (
            <span className="docs-embed-shell__footer-name">{footerTitle}</span>
          )}
          <button
            aria-label={maximized ? "还原嵌入块" : "最大化嵌入块"}
            className="docs-embed-shell__footer-open docs-embed__open"
            onClick={() => setMaximized((v) => !v)}
            onMouseDown={(event) => event.preventDefault()}
            title={maximized ? "还原（Esc）" : "最大化"}
            type="button"
          >
            <DocsIcon name={maximized ? "close" : "expand"} size="small" />
          </button>
          {host.openContent && itemId !== null ? (
            <button
              aria-label={`打开${meta.label}`}
              className="docs-embed-shell__footer-open docs-embed__open"
              onClick={() => host.openContent?.(kind, itemId)}
              onMouseDown={(event) => event.preventDefault()}
              title={`在标签页打开${meta.label}`}
              type="button"
            >
              <DocsIcon name="external" size="small" />
            </button>
          ) : null}
        </div>
        {!readOnly && !maximized ? (
          <div
            aria-label="拖动调整嵌入块高度"
            className="docs-embed-shell__resize"
            onPointerDown={startResize}
            role="separator"
            title="拖动调整高度"
          />
        ) : null}
      </div>
      {!readOnly ? (
        <button
          aria-label={`更换${meta.label}`}
          className="docs-embed__edit"
          contentEditable={false}
          onClick={() => setEditing(true)}
          onMouseDown={(event) => event.preventDefault()}
          type="button"
        >
          <DocsIcon name="edit" size="small" />
        </button>
      ) : null}
      <DocsBlockRemove {...props} />
    {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
  );
}

// Backward-compatible name used by earlier exports.
export const DocsEmbedPlaceholder = DocsContentEmbed;

// Unused type guard kept internal for callers that build custom embed pickers.
export function docsEmbedMeta(kind: DocsEmbedKind): DocsEmbedKindMeta {
  return DOCS_EMBED_META[kind];
}
