# @coffer-ui/docs

Plate 53 document editor extracted from eduhub `kbdocs` (`apps/web/src/pages/docs`).

## What's in the package

- `DocsPlateEditor` — Plate 53 editor (basic blocks, marks, lists, code block, link card, slash menu, block handle/DnD) wired to Yjs.
- Collaboration providers: `KbHocuspocusProvider` (Hocuspocus WS, remote), `DocsBroadcastProvider` (same-origin tabs), `DocsIndexedDbProvider` (offline persistence).
- `DocsOutline` — heading outline (DOM-driven, reads `[aria-label="文档正文"]`).
- `DocsSlashMenu` — Feishu-style `/` insert menu (57 items), incl. embed nodes.
- `DocsLinkCard` — file/web link card block.
- `DocsEmbedPlaceholder` — neutral renderer for sheet / bitable / slides embed nodes until the sibling packages land.
- Plain-text helpers: `serializeDocsPlainText` / `parseDocsPlainText`.
- Demo seeds and storage keys in `docsWorkspace.ts` (prefix `coffer_ui_docs_*`).

## Integration status

- Used by Coffer through `examples/coffer-content-island`: `DocsPlateEditor` connects to the Rust Hocuspocus-compatible server (`crates/collab` `docs`), real-time sync across browsers verified.
- Still open: host-side `DocsHost`/`DocsWorkspace` wrapper (editors currently receive `wsUrl/docId/token/snapshot` directly), real embed renderers from sibling packages, and pruning `styles/docs.css` onto `--cf-*` tokens.

## Usage

```ts
import { DocsPlateEditor } from "@coffer-ui/docs";
import "@coffer-ui/docs/styles.css";
```

Requires React ≥ 18.3 as a peer dependency.
