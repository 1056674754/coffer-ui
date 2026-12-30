# @coffer-ui/docs

Plate 53 document editor extracted from eduhub `kbdocs` (`apps/web/src/pages/docs`).

## What's in the package

- `DocsPlateEditor` — Plate 53 editor (basic blocks, marks, lists, code block, link card, slash menu, block handle/DnD) wired to Yjs.
- Collaboration providers: `KbHocuspocusProvider` (Hocuspocus WS, remote), `DocsBroadcastProvider` (same-origin tabs), `DocsIndexedDbProvider` (offline persistence).
- `DocsWorkspace` — host-side document workspace: navigator (search / new / switch / delete), inline title rename, outline, sync status and `DocsPlateEditor` in one embeddable component. Controlled (`documents` / `activeDocumentId` + callbacks) or uncontrolled (`defaultDocuments`).
- `DocsOutline` — heading outline (DOM-driven, reads `[aria-label="文档正文"]`).
- `DocsSlashMenu` — Feishu-style `/` insert menu: **57 items total** — 13 insertable (`SLASH_ITEMS`) + 44 upcoming greyed-out entries (`UPCOMING_ITEMS`, searchable but not selectable).
- `DocsLinkCard` — file/web link card block.
- `DocsEmbedPlaceholder` — neutral renderer for sheet / bitable / slides embed nodes until the sibling packages land.
- Plain-text helpers: `serializeDocsPlainText` / `parseDocsPlainText`.
- Demo seeds and storage keys in `docsWorkspace.ts` (prefix `coffer_ui_docs_*`).

## Integration status

- Used by Coffer through `examples/coffer-content-island`: `DocsPlateEditor` connects to the Rust Hocuspocus-compatible server (`crates/collab` `docs`), real-time sync across browsers verified.
- `DocsWorkspace` ships as the host wrapper (document navigator + title + outline + editor + sync status); Coffer's content island keeps using the lower-level `DocsPlateEditor` because its navigator is hosted by Coffer's own content center.
- Still open: real embed renderers from sibling packages and pruning `styles/docs.css` onto `--cf-*` tokens.

## Usage

```ts
import { DocsPlateEditor } from "@coffer-ui/docs";
import "@coffer-ui/docs/styles.css";
```

Requires React ≥ 18.3 as a peer dependency.
