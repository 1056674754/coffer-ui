/**
 * Node types for doc embed blocks.
 *
 * The doc editor registers these node types so the slash menu can insert them;
 * host-specific renderers are supplied through `DocsHostAdapter` (Coffer's
 * content island wires sheet / slides / bitable live collab panes). Image and
 * formula blocks are self-contained in this package.
 */
export const DOCS_BITABLE_EMBED_TYPE = "docs-bitable-embed";
export const DOCS_SHEET_EMBED_TYPE = "docs-sheet-embed";
export const DOCS_SLIDES_EMBED_TYPE = "docs-slides-embed";
export const DOCS_IMAGE_EMBED_TYPE = "docs-image-embed";
export const DOCS_FORMULA_BLOCK_TYPE = "docs-formula-block";
