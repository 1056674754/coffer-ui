import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { DocsIcon } from "./DocsIcon";
import { DocsOutline } from "./DocsOutline";
import { DocsPlateEditor, type DocsRemoteCollaboration, type DocsSyncState } from "./DocsPlateEditor";
import { createDocument, createSeedDocuments, type WorkspaceDocument } from "./docsWorkspace";

export type DocsWorkspaceProps = {
  /** Controlled document list; omit to use internal state seeded from `defaultDocuments`. */
  readonly documents?: readonly WorkspaceDocument[];
  /** Seed list when uncontrolled; defaults to `createSeedDocuments()`. */
  readonly defaultDocuments?: readonly WorkspaceDocument[];
  /** Controlled active document id; omit to use internal state. */
  readonly activeDocumentId?: string;
  readonly onActiveDocumentChange?: (documentId: string) => void;
  readonly onCreateDocument?: (document: WorkspaceDocument) => void;
  readonly onRenameDocument?: (documentId: string, title: string) => void;
  readonly onDeleteDocument?: (document: WorkspaceDocument) => void;
  /** Collaboration config for the active document (or a resolver per document). */
  readonly remote?: DocsRemoteCollaboration | ((document: WorkspaceDocument) => DocsRemoteCollaboration | undefined);
  readonly onSyncStateChange?: (state: DocsSyncState) => void;
  readonly title?: string;
  readonly userName?: string;
  readonly readOnly?: boolean;
  readonly theme?: "dark" | "light";
  /** Sync key prefix passed to the editor (defaults to `coffer-ui-docs`). */
  readonly syncKeyPrefix?: string;
  readonly className?: string;
};

function formatUpdatedAt(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`;
}

/**
 * Host-side document workspace: navigator (search / create / switch / delete),
 * title editing, outline and the Plate editor in one embeddable component.
 *
 * Uncontrolled by default (`defaultDocuments` + internal active id); hosts can
 * control `documents` / `activeDocumentId` and persist changes through the
 * callbacks. Collaboration is per-document via `remote`.
 */
export function DocsWorkspace(props: DocsWorkspaceProps) {
  const {
    documents: controlledDocuments,
    defaultDocuments,
    activeDocumentId: controlledActiveId,
    onActiveDocumentChange,
    onCreateDocument,
    onRenameDocument,
    onDeleteDocument,
    remote,
    onSyncStateChange,
    title = "文档",
    userName = "我",
    readOnly = false,
    theme = "dark",
    syncKeyPrefix = "coffer-ui-docs",
    className,
  } = props;

  const [internalDocuments, setInternalDocuments] = useState<readonly WorkspaceDocument[]>(
    () => controlledDocuments ?? defaultDocuments ?? createSeedDocuments(),
  );
  // Keep in sync with controlled list, but keep local optimistic edits when uncontrolled.
  useEffect(() => {
    if (controlledDocuments) setInternalDocuments(controlledDocuments);
  }, [controlledDocuments]);
  const docs = controlledDocuments ?? internalDocuments;

  const [internalActiveId, setInternalActiveId] = useState<string>(() => docs[0]?.id ?? "");
  const activeId = controlledActiveId ?? internalActiveId;
  useEffect(() => {
    if (controlledActiveId && controlledActiveId !== internalActiveId) setInternalActiveId(controlledActiveId);
  }, [controlledActiveId, internalActiveId]);
  // Fall back to the first remaining document when the active one disappears.
  useEffect(() => {
    const first = docs[0];
    if (first && !docs.some((d) => d.id === activeId)) {
      setActiveId(first.id);
    }
  }, [docs, activeId]);

  const active = docs.find((d) => d.id === activeId) ?? docs[0] ?? null;

  const [query, setQuery] = useState("");
  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return docs;
    return docs.filter((d) => d.title.toLowerCase().includes(q) || d.id.toLowerCase().includes(q));
  }, [docs, query]);

  const [syncState, setSyncState] = useState<DocsSyncState>("loading");
  const handleSyncState = useCallback((state: DocsSyncState) => {
    setSyncState(state);
    onSyncStateChange?.(state);
  }, [onSyncStateChange]);

  const sequenceRef = useRef(docs.length + 1);
  function setActiveId(id: string) {
    if (controlledActiveId === undefined) setInternalActiveId(id);
    onActiveDocumentChange?.(id);
  }

  function createNewDocument() {
    const doc = createDocument(sequenceRef.current++);
    if (!controlledDocuments) setInternalDocuments((prev) => [doc, ...prev]);
    setActiveId(doc.id);
    onCreateDocument?.(doc);
  }

  function renameDocument(id: string, nextTitle: string) {
    if (!controlledDocuments) {
      setInternalDocuments((prev) => prev.map((d) => (d.id === id ? { ...d, title: nextTitle, updatedAt: new Date().toISOString() } : d)));
    }
    onRenameDocument?.(id, nextTitle);
  }

  function deleteDocument(doc: WorkspaceDocument) {
    if (docs.length <= 1) return;
    if (!controlledDocuments) setInternalDocuments((prev) => prev.filter((d) => d.id !== doc.id));
    if (doc.id === active?.id) {
      const next = docs.find((d) => d.id !== doc.id);
      if (next) setActiveId(next.id);
    }
    onDeleteDocument?.(doc);
  }

  const activeRemote = useMemo(() => {
    if (!active) return undefined;
    const resolved = typeof remote === "function" ? remote(active) : remote;
    if (!resolved) return undefined;
    return {
      ...resolved,
      onCloudStatusChange: (status: NonNullable<DocsRemoteCollaboration["onCloudStatusChange"]> extends (s: infer S) => void ? S : never) => {
        resolved.onCloudStatusChange?.(status);
      },
    } as DocsRemoteCollaboration;
  }, [active, remote]);

  const syncLabel = syncState === "synced" ? "已同步" : syncState === "syncing" ? "同步中…" : syncState === "failed" ? "同步失败（本地已保存）" : "加载中…";
  const rootClass = ["docs-workspace", className].filter(Boolean).join(" ");

  return (
    <div className={rootClass} data-theme={theme}>
      <aside className="docs-navigator" aria-label="文档导航">
        <div className="docs-navigator__header">
          <div className="docs-navigator__brand">
            <strong>{title}</strong>
          </div>
          {!readOnly ? (
            <button className="docs-icon-button" aria-label="新建文档" onClick={createNewDocument} type="button">
              <DocsIcon name="add" size="small" />
            </button>
          ) : null}
        </div>
        <div className="docs-navigator__workspace">
          <span>D</span>
          <strong>{userName} 的文档</strong>
        </div>
        <label className="docs-search">
          <DocsIcon name="search" size="small" />
          <input
            aria-label="搜索文档"
            onChange={(e) => setQuery(e.target.value)}
            placeholder="搜索文档"
            value={query}
          />
        </label>
        <div className="docs-navigator__section">
          <span>文档</span>
          <span>{docs.length}</span>
        </div>
        <ul className="docs-list" role="listbox" aria-label="文档列表">
          {filtered.length === 0 ? (
            <li className="docs-list-empty">没有匹配的文档</li>
          ) : (
            filtered.map((doc) => (
              <li key={doc.id}>
                <div className={`docs-list-item${doc.id === active?.id ? " is-active" : ""}`} role="presentation">
                  <button
                    aria-current={doc.id === active?.id ? "true" : undefined}
                    aria-label={`打开文档 ${doc.title || "未命名文档"}`}
                    className="docs-list-item__open"
                    onClick={() => setActiveId(doc.id)}
                    type="button"
                  >
                    <DocsIcon name="document" size="small" />
                    <span>{doc.title || "未命名文档"}</span>
                  </button>
                  {!readOnly && docs.length > 1 ? (
                    <button
                      aria-label={`删除文档 ${doc.title || "未命名文档"}`}
                      className="docs-list-item__delete"
                      onClick={() => deleteDocument(doc)}
                      title="删除文档"
                      type="button"
                    >
                      <DocsIcon name="close" size="small" />
                    </button>
                  ) : null}
                </div>
              </li>
            ))
          )}
        </ul>
        <p className="docs-local-note">本地优先 · 自动保存</p>
      </aside>

      <section className="docs-workbench" aria-label="文档工作区">
        <header className="docs-toolbar">
          <div className="docs-toolbar__identity">
            <strong>{active?.title || "未命名文档"}</strong>
            <span className="docs-toolbar__modified">更新于 {active ? formatUpdatedAt(active.updatedAt) : "—"}</span>
          </div>
          <span className={`docs-save-state${syncState === "failed" ? " docs-save-state--failed" : ""}`} role="status" aria-live="polite">
            {syncLabel}
          </span>
        </header>
        {active ? (
          <div className="docs-editor">
            <DocsOutline documentId={active.id} />
            <main className="docs-page">
              <input
                aria-label="文档标题"
                className="docs-title-input"
                onChange={(e) => renameDocument(active.id, e.target.value)}
                placeholder="未命名文档"
                readOnly={readOnly}
                value={active.title}
              />
              <div className="docs-document-meta">
                <span className="docs-document-meta__avatar">{userName.slice(0, 1).toUpperCase()}</span>
                <span>{userName}</span>
                <span className="docs-document-meta__divider" />
                <span>{readOnly ? "只读" : "可编辑"}</span>
              </div>
              <DocsPlateEditor
                documentId={active.id}
                onSyncStateChange={handleSyncState}
                readOnly={readOnly}
                remote={activeRemote}
                syncKey={`${syncKeyPrefix}:${active.id}`}
              />
            </main>
          </div>
        ) : (
          <div className="docs-editor">
            <main className="docs-page">
              <p className="docs-list-empty">还没有文档，点击左上角「+」新建。</p>
            </main>
          </div>
        )}
      </section>
    </div>
  );
}
