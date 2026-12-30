/**
 * Host adapter contracts shared by all Coffer UI packages.
 *
 * Rule: UI packages never call fetch() directly. The host (Coffer server,
 * a demo, or another app) injects an adapter object that implements the
 * slice it needs. Packages ship a default fetch adapter only as a
 * convenience for standalone use.
 *
 * All ids are opaque strings. "assetId" refers to a stored binary (xlsx /
 * pptx / file); "nodeId" refers to an entry in the docs tree.
 */

/** Permission role of the local member in a collaboration session. */
export type CollabRole = "owner" | "editor" | "viewer";

/** Connection info for a document-level collaboration room. */
export interface DocsCollabConfig {
  /** Hocuspocus-compatible WebSocket URL, e.g. ws://host/ws/docs/<docId>?token=… */
  readonly wsUrl: string;
  /** Document id == Hocuspocus document name (cross-checked by the server). */
  readonly docId: string;
  /** Short-lived token used in the WS handshake. */
  readonly token?: string;
  /** Role of the local member. Defaults to "editor". */
  readonly role?: CollabRole;
}

export type DocsNodeKind =
  | "doc"
  | "folder"
  | "file"
  | "sheet"
  | "slides"
  | "table";

export interface DocsTreeNode {
  readonly id: string;
  readonly parentId: string | null;
  readonly kind: DocsNodeKind;
  readonly title: string;
  readonly sortOrder: number;
  /** For binary-backed kinds (sheet / slides / table): the stored asset id. */
  readonly assetId?: string;
}

/**
 * Docs host (文档 / 文档树 / 协同 / 嵌入块资产).
 * Mirrors the REST surface planned for Coffer:
 *   GET    /api/projects/:pid/docs/tree
 *   POST   /api/projects/:pid/docs
 *   PATCH  /api/docs/:id
 *   DELETE /api/docs/:id
 *   GET    /api/docs/:id/snapshot      (Yjs update bytes)
 *   WS     /ws/docs/:docId             (Hocuspocus-compatible, via collab())
 */
export interface DocsHost {
  listTree(scopeId: string): Promise<DocsTreeNode[]>;
  createNode(input: {
    scopeId: string;
    parentId?: string | null;
    kind: DocsNodeKind;
    title?: string;
  }): Promise<DocsTreeNode>;
  renameNode(nodeId: string, title: string): Promise<void>;
  deleteNode(nodeId: string): Promise<void>;
  moveNode?(
    nodeId: string,
    target: { parentId: string | null; sortOrder: number },
  ): Promise<void>;

  /** Yjs update/snapshot bytes for a doc; null when the doc is empty. */
  getSnapshot(docId: string): Promise<Uint8Array | null>;
  /** Optional plain-text digest (search / fallback rendering). */
  getPlainText?(docId: string): Promise<string | null>;
  savePlainText?(docId: string, plainText: string): Promise<void>;
  /** Collaboration endpoint for a document (Hocuspocus-compatible WS). */
  collab(docId: string): Promise<DocsCollabConfig>;

  /** Asset helpers used by embed blocks (sheet / slides / bitable). */
  uploadAsset?(
    file: File,
    kind: "sheet" | "slides" | "file",
  ): Promise<{ assetId: string; name?: string }>;
  assetUrl?(assetId: string): Promise<string>;
}

/* ------------------------------------------------------------------ */
/* Sheet (Univer 电子表格)                                              */
/* ------------------------------------------------------------------ */

export interface SheetCollabConfig {
  /**
   * Changeset WebSocket endpoint, e.g. ws://host/ws/sheet/<docId>?token=…
   * Speaks Coffer's changeset protocol built on Univer OSS collab seams
   * (onMutationExecutedForCollab / fromCollab / @univerjs/protocol IChangeset).
   */
  readonly wsUrl: string;
  readonly docId: string;
  readonly token?: string;
  readonly role?: CollabRole;
}

/**
 * Sheet host: xlsx bytes + changeset collaboration.
 *   GET  /api/assets/:assetId/bytes
 *   PUT  /api/assets/:assetId/bytes
 *   WS   /ws/sheet/:docId
 */
export interface SheetHost {
  loadBytes(assetId: string): Promise<Uint8Array | null>;
  saveBytes(assetId: string, bytes: Uint8Array): Promise<void>;
  collab(assetId: string): Promise<SheetCollabConfig>;
  /** Periodic workbook snapshot pushed by the elected owner. */
  saveSnapshot?(docId: string, snapshot: Uint8Array): Promise<void>;
}

/* ------------------------------------------------------------------ */
/* Slides (pptx viewer 幻灯片)                                          */
/* ------------------------------------------------------------------ */

export interface SlidesCollabConfig {
  /**
   * y-websocket-compatible endpoint used by pptx-viewer's built-in Yjs
   * collaboration, e.g. ws://host/ws/yjs/<roomId>?token=…
   */
  readonly wsUrl: string;
  /** Room id (alphanumeric / - / _). */
  readonly roomId: string;
  readonly token?: string;
  readonly role?: CollabRole;
}

/**
 * Slides host: pptx bytes + Yjs collaboration (y-websocket transport).
 *   GET  /api/assets/:assetId/bytes
 *   PUT  /api/assets/:assetId/bytes
 *   WS   /ws/yjs/:roomId
 */
export interface SlidesHost {
  loadBytes(assetId: string): Promise<Uint8Array | null>;
  saveBytes(assetId: string, bytes: Uint8Array): Promise<void>;
  collab(assetId: string): Promise<SlidesCollabConfig>;
}

/* ------------------------------------------------------------------ */
/* Bitable (多维表格)                                                   */
/* ------------------------------------------------------------------ */

export interface BitableCollabConfig {
  /** Row-level live events endpoint, e.g. ws://host/ws/bitable/<tableId>?token=… */
  readonly wsUrl: string;
  readonly tableId: string;
  readonly token?: string;
  readonly role?: CollabRole;
}

/* ------------------------------------------------------------------ */
/* Create (飞书式「＋新建」)                                             */
/* ------------------------------------------------------------------ */

export type CreateNodeKind =
  | "doc"
  | "folder"
  | "slides"
  | "sheet"
  | "table"
  | "app";

export type CreateItemStatus = "ready" | "soon";

/** One row inside the Feishu-style 「＋新建 ▾」 menu. */
export interface CreateMenuItem {
  readonly id: string;
  readonly label: string;
  /** Name of an icon in the coffer-ui icon set (or a host-provided icon key). */
  readonly icon?: string;
  /** Optional grouping key ("create" | "import" | "soon" …). */
  readonly group?: string;
  /** "soon" renders disabled with a hint, matching the Feishu parity menu. */
  readonly status?: CreateItemStatus;
  readonly soonHint?: string;
  readonly disabled?: boolean;
  readonly onSelect?: () => void | Promise<void>;
}

export interface CreateMenuSection {
  readonly id: string;
  readonly items: readonly CreateMenuItem[];
}

export interface CreateTemplate {
  readonly id: string;
  readonly title: string;
  readonly description?: string;
  readonly kind: CreateNodeKind;
}

/**
 * Create host: the Feishu-style create flow (immediate create with default
 * name → inline rename in the tree; templates; upload; link).
 */
export interface CreateHost {
  /** Create a node immediately with a server-provided default title. */
  createNode(
    kind: CreateNodeKind,
    input: { parentId?: string | null },
  ): Promise<{ id: string; defaultTitle: string }>;
  renameNode(nodeId: string, title: string): Promise<void>;
  uploadFile?(
    file: File,
    parentId?: string | null,
  ): Promise<{ id: string; title?: string }>;
  addLink?(
    url: string,
    parentId?: string | null,
  ): Promise<{ id: string; title?: string }>;
  templates?(): Promise<CreateTemplate[]>;
}
