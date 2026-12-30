/**
 * @coffer-ui/docs — Plate 53 block editor for Coffer documents.
 *
 * Public entry exports the editor, its collaboration/provider primitives and
 * the plain-text helpers. Host-specific concerns (loading/saving bytes, auth,
 * embed renderers) belong to the host adapters in @coffer-ui/core.
 */
export { DocsPlateEditor, resolveInitialEditorValue } from "./editor/DocsPlateEditor";
export type { DocsRemoteCollaboration, DocsSyncState } from "./editor/DocsPlateEditor";

export { DocsOutline } from "./editor/DocsOutline";
export type { DocsOutlineProps } from "./editor/DocsOutline";

export { DocsSlashMenu, SLASH_ITEMS, UPCOMING_ITEMS, filteredItems } from "./editor/DocsSlashMenu";
export { DocsWorkspace } from "./editor/DocsWorkspaceShell";
export type { DocsWorkspaceProps } from "./editor/DocsWorkspaceShell";
export { DocsLinkCard, DOCS_LINK_CARD_TYPE, describeUrl, FileTypeIcon } from "./editor/DocsLinkCard";
export { DocsEmbedPlaceholder } from "./editor/DocsEmbedPlaceholder";
export {
  DOCS_BITABLE_EMBED_TYPE,
  DOCS_SHEET_EMBED_TYPE,
  DOCS_SLIDES_EMBED_TYPE,
} from "./editor/embedTypes";

export { DocsBroadcastProvider } from "./editor/DocsBroadcastProvider";
export { DocsIndexedDbProvider } from "./editor/DocsIndexedDbProvider";
export type { DocsPersistenceState } from "./editor/DocsIndexedDbProvider";
export { KB_CLOUD_UPDATE_ORIGIN, KbHocuspocusProvider } from "./editor/KbHocuspocusProvider";
export type { KbCloudStatus } from "./editor/KbHocuspocusProvider";

export { parseDocsPlainText, serializeDocsPlainText } from "./editor/docsPlainText";
export {
  DOCS_STORAGE_PREFIX,
  DOCS_SYNC_PREFIX,
  createDocument,
  createInitialValue,
  createSeedDocuments,
  documentSyncKey,
  parseDocuments,
  storageKey,
  updateDocument,
} from "./editor/docsWorkspace";
export type { WorkspaceDocument } from "./editor/docsWorkspace";
