import React, { createContext, useContext } from "react";

/** Content kinds that can be embedded inline inside a document. */
export type DocsEmbedKind = "sheet" | "slides" | "table";

/** File kinds that can be dropped or pasted into the editor to create blocks. */
export type DocsUploadKind = "image" | "sheet" | "slides";

export type DocsEmbedCandidate = {
  readonly id: number;
  readonly title: string;
};

export type DocsEmbedRenderArgs = {
  readonly kind: DocsEmbedKind;
  readonly itemId: number;
  readonly attrs: Readonly<Record<string, unknown>>;
  readonly readOnly: boolean;
  readonly update: (attrs: Record<string, unknown>) => void;
  readonly remove: () => void;
  readonly openPicker: () => void;
};

/**
 * Host adapter for embedded document blocks.
 *
 * The docs package owns the block model, pickers, upload state and chrome.
 * A host (Coffer's content island, or another app) supplies storage and the
 * actual sheet / slides / bitable renderers, so documents never depend on a
 * particular backend.
 */
export type DocsHostAdapter = {
  /** Upload an image asset; returns a URL usable in an `<img src>`. */
  readonly uploadDocAsset?: (file: File) => Promise<{ readonly url: string; readonly name?: string }>;
  /** Create a project content item from an uploaded .xlsx / .pptx file. */
  readonly uploadContentFile?: (
    kind: "sheet" | "slides",
    file: File,
  ) => Promise<{ readonly itemId: number; readonly title: string }>;
  /**
   * Drag/paste upload entry. Returns attributes to merge into the file block
   * once the upload settles (e.g. `{ url, fileName }` or `{ itemId, title, fileName }`).
   */
  readonly uploadFile?: (kind: DocsUploadKind, file: File) => Promise<Record<string, unknown>>;
  /** List existing project items that can be embedded for the given kind. */
  readonly listEmbedCandidates?: (kind: DocsEmbedKind) => Promise<readonly DocsEmbedCandidate[]>;
  /** Render the embedded content body inside the document block. */
  readonly renderEmbed?: (args: DocsEmbedRenderArgs) => React.ReactNode;
  /** Open the referenced content item in the host (for example, in a workspace tab). */
  readonly openContent?: (kind: DocsEmbedKind, itemId: number) => void;
};

export const DocsHostContext = createContext<DocsHostAdapter | null>(null);

export function useDocsHost(): DocsHostAdapter {
  return useContext(DocsHostContext) ?? {};
}

/**
 * Scoped editor root: several documents can stay mounted at once (tab
 * keep-alive), so block helpers must never use `document.querySelector`.
 */
export const DocsEditorRootContext = createContext<{ readonly current: HTMLElement | null }>({ current: null });

export function useDocsEditorRoot(): { readonly current: HTMLElement | null } {
  return useContext(DocsEditorRootContext);
}

export function refocusDocsEditor(
  rootRef: { readonly current: HTMLElement | null } | null | undefined,
  editor: { tf?: { select?: (point: unknown) => void } } | null | undefined,
  point?: unknown,
): void {
  const editable = rootRef?.current?.querySelector('[data-slate-editor="true"]');
  if (editable instanceof HTMLElement) editable.focus({ preventScroll: true });
  if (point) editor?.tf?.select?.(point);
}

export function readEmbedItemId(attrs: Readonly<Record<string, unknown>>): number | null {
  const raw = attrs.itemId;
  if (typeof raw === "number" && Number.isFinite(raw)) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) return Number(raw.trim());
  return null;
}
