import React, { useCallback, useEffect, useRef, useState } from "react";

import { DocsHeaderActions } from "./DocsHeaderActions";
import { DocsIcon } from "./DocsIcon";
import { DocsOutline } from "./DocsOutline";
import { DocsPlateEditor, type DocsRemoteCollaboration, type DocsSyncState } from "./DocsPlateEditor";
import type { DocsHostAdapter } from "./DocsHost";

export type DocsDocumentViewProps = {
  readonly documentId: string;
  readonly title: string;
  readonly updatedAt?: string | number | null;
  readonly workspaceLabel?: string;
  readonly userName?: string;
  /** Host-level read-only (for example an archived project). */
  readonly readOnly?: boolean;
  readonly syncKey: string;
  readonly remote?: DocsRemoteCollaboration;
  /** 宿主适配器：内容嵌入块渲染 / 图片与文件上传（Coffer 内容中心注入） */
  readonly host?: DocsHostAdapter;
  readonly onTitleChange?: (title: string) => void;
  readonly onTitleCommit?: () => void;
  readonly onSyncStateChange?: (state: DocsSyncState) => void;
  readonly onCreateDocument?: () => void;
  readonly onDeleteDocument?: () => void;
  readonly canDeleteDocument?: boolean;
  readonly onShare?: () => void;
  readonly theme?: "dark" | "light";
  readonly onThemeChange?: () => void;
  readonly className?: string;
};

function formatUpdatedAt(value: string | number | null | undefined): string {
  if (value === null || value === undefined || value === "") return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  return date.toLocaleString("zh-CN", { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

function syncLabel(state: DocsSyncState, readOnly: boolean): string {
  if (readOnly) return "只读";
  if (state === "loading") return "正在载入";
  if (state === "syncing") return "正在同步";
  if (state === "failed") return "本机同步失败";
  return "已同步";
}

/**
 * Complete single-document view: original eduhub toolbar + header actions,
 * editable title/meta heading, outline (TOC) and the Plate editor.
 * Unlike the old page, every DOM lookup is scoped to this view so several
 * documents can stay mounted (tab keep-alive) at the same time.
 */
export function DocsDocumentView(props: DocsDocumentViewProps) {
  const {
    documentId,
    title,
    updatedAt,
    workspaceLabel = "项目文档",
    userName = "",
    readOnly = false,
    syncKey,
    remote,
    host,
    onTitleChange,
    onTitleCommit,
    onSyncStateChange,
    onCreateDocument,
    onDeleteDocument,
    canDeleteDocument = true,
    onShare,
    theme = "dark",
    onThemeChange,
    className,
  } = props;

  const rootRef = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState(false);
  const [syncState, setSyncState] = useState<DocsSyncState>("loading");
  const [findOpen, setFindOpen] = useState(false);
  const [findText, setFindText] = useState("");
  const [findHint, setFindHint] = useState("");
  const findInputRef = useRef<HTMLInputElement>(null);
  const effectiveReadOnly = readOnly || reading;

  const handleSyncStateChange = useCallback((state: DocsSyncState) => {
    setSyncState(state);
    onSyncStateChange?.(state);
  }, [onSyncStateChange]);

  useEffect(() => {
    if (!findOpen) return;
    window.requestAnimationFrame(() => findInputRef.current?.focus());
  }, [findOpen]);

  const closeFind = () => {
    setFindOpen(false);
    setFindHint("");
  };

  const runFind = (backwards: boolean) => {
    const query = findText.trim();
    if (!query) return;
    const find = (window as unknown as { find?: (text: string, caseSensitive?: boolean, backwards?: boolean, wrapAround?: boolean) => boolean }).find;
    if (typeof find !== "function") {
      setFindHint("浏览器不支持页内查找");
      return;
    }
    const hit = find.call(window, query, false, backwards, true);
    setFindHint(hit ? "" : "未找到");
  };

  const modified = formatUpdatedAt(updatedAt);
  const rootClass = ["docs-workspace", "docs-doc-view", className].filter(Boolean).join(" ");

  return (
    <div className={rootClass} data-theme={theme} ref={rootRef}>
      <div className="docs-workbench">
        <header className="docs-toolbar">
          <div className="docs-toolbar__identity">
            <div className="docs-toolbar__breadcrumb">
              <span>{workspaceLabel}</span>
              <span aria-hidden="true" className="docs-toolbar__separator">
                <DocsIcon name="chevron" size="small" />
              </span>
              <strong>{title || "未命名文档"}</strong>
            </div>
            {modified ? <span className="docs-toolbar__modified">最近修改：{modified}</span> : null}
          </div>
          <span className={`docs-save-state docs-save-state--${syncState}`} role="status">
            {syncLabel(syncState, effectiveReadOnly)}
          </span>
          <DocsHeaderActions
            canDeleteDocument={canDeleteDocument}
            canEdit={!readOnly}
            containerRef={rootRef}
            editing={!effectiveReadOnly}
            onCreateDocument={onCreateDocument}
            onDeleteDocument={onDeleteDocument}
            onEditingChange={(editing) => setReading(!editing)}
            onOpenSearch={() => setFindOpen((open) => !open)}
            onShare={onShare}
            onThemeChange={onThemeChange}
            theme={theme}
            title={title}
          />
        </header>
        {findOpen ? (
          <div className="docs-find-bar" role="search">
            <DocsIcon name="search" size="small" />
            <input
              aria-label="查找正文"
              onChange={(event) => {
                setFindText(event.target.value);
                setFindHint("");
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  runFind(event.shiftKey);
                } else if (event.key === "Escape") {
                  event.preventDefault();
                  closeFind();
                }
              }}
              placeholder="查找正文，回车下一个"
              ref={findInputRef}
              spellCheck={false}
              value={findText}
            />
            {findHint ? <span className="docs-find-bar__hint">{findHint}</span> : null}
            <button aria-label="关闭查找" className="docs-icon-button" onClick={closeFind} type="button">
              <DocsIcon name="close" size="small" />
            </button>
          </div>
        ) : null}
        <main className="docs-editor" aria-label="文档编辑器">
          <DocsOutline containerRef={rootRef} documentId={documentId} />
          <article className="docs-page">
            <div className="docs-page__heading">
              <input
                aria-label="文档标题"
                className="docs-title-input"
                onBlur={() => onTitleCommit?.()}
                onChange={(event) => onTitleChange?.(event.currentTarget.value)}
                placeholder="未命名文档"
                readOnly={effectiveReadOnly}
                value={title}
              />
              <div className="docs-document-meta">
                <span aria-hidden="true" className="docs-document-meta__avatar">{userName ? userName.slice(0, 1).toUpperCase() : "文"}</span>
                <span>{userName ? `${userName} · 项目文档` : "项目文档"}</span>
                <span aria-hidden="true" className="docs-document-meta__divider" />
                <span>{effectiveReadOnly ? "只读" : "自动保存"}</span>
                {modified ? <><span aria-hidden="true" className="docs-document-meta__divider" /><span>{modified} 修改</span></> : null}
              </div>
            </div>
            <DocsPlateEditor
              documentId={documentId}
              host={host}
              onSyncStateChange={handleSyncStateChange}
              readOnly={effectiveReadOnly}
              remote={remote}
              syncKey={syncKey}
            />
          </article>
        </main>
      </div>
    </div>
  );
}
