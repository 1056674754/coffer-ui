/**
 * @coffer-ui/docs — Plate 53 block editor for Coffer documents.
 *
 * Public entry exports the editor, its collaboration/provider primitives and
 * the plain-text helpers. Host-specific concerns (loading/saving bytes, auth,
 * embed renderers) belong to the host adapters in @coffer-ui/core.
 */
export { DocsPlateEditor, resolveInitialEditorValue } from "./editor/DocsPlateEditor";
export type { DocsRemoteCollaboration, DocsSyncState } from "./editor/DocsPlateEditor";

export { DocsDocumentView } from "./editor/DocsDocumentView";
export type { DocsDocumentViewProps } from "./editor/DocsDocumentView";
export { DocsHeaderActions } from "./editor/DocsHeaderActions";
export type { DocsHeaderActionsProps } from "./editor/DocsHeaderActions";
export { DocsOutline } from "./editor/DocsOutline";
export type { DocsOutlineProps } from "./editor/DocsOutline";

export { DocsSlashMenu, SLASH_ITEMS, UPCOMING_ITEMS, filteredItems } from "./editor/DocsSlashMenu";
export { DocsWorkspace } from "./editor/DocsWorkspaceShell";
export type { DocsWorkspaceProps } from "./editor/DocsWorkspaceShell";
export { DocsLinkCard, DOCS_LINK_CARD_TYPE, describeUrl, FileTypeIcon } from "./editor/DocsLinkCard";
export { DocsEmbedPlaceholder } from "./editor/DocsEmbedPlaceholder";
export { DocsContentEmbed, DOCS_EMBED_META } from "./editor/DocsContentEmbed";
export type { DocsEmbedKindMeta } from "./editor/DocsContentEmbed";
export { DocsImageEmbed, DOCS_IMAGE_EMBED_TYPE } from "./editor/DocsImageEmbed";
export { DocsFormulaBlock, DOCS_FORMULA_BLOCK_TYPE } from "./editor/DocsFormulaBlock";
export { DocsBlockRemove } from "./editor/DocsBlockRemove";
export type { DocsHostAdapter, DocsEmbedKind, DocsEmbedCandidate, DocsEmbedRenderArgs, DocsUploadKind } from "./editor/DocsHost";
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
