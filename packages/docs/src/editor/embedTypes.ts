/**
 * Node types for doc embed blocks.
 *
 * The doc editor registers these node types so the slash menu can insert them;
 * the actual renderers live in the sibling packages (@coffer-ui/sheet,
 * @coffer-ui/bitable, @coffer-ui/slides). Until a host injects a renderer,
 * DocsEmbedPlaceholder renders a neutral placeholder card.
 */
export const DOCS_BITABLE_EMBED_TYPE = "docs-bitable-embed";
export const DOCS_SHEET_EMBED_TYPE = "docs-sheet-embed";
export const DOCS_SLIDES_EMBED_TYPE = "docs-slides-embed";
