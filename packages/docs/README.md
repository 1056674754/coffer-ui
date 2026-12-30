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

## Not yet done (P1/P1b)

- Host-side load/save wiring (bytes / snapshot / auth) through `@coffer-ui/core` `DocsHost` — currently the editor still takes `wsUrl/docId/token/snapshot/initialPlainText`.
- Real embed renderers plugged in from `@coffer-ui/sheet` / `@coffer-ui/bitable` / `@coffer-ui/slides`.
- Stylesheet cleanup: `src/styles/docs.css` is the eduhub `DocsWorkspacePage.css` (1872 lines) including workspace chrome; needs pruning to editor-only + `--cf-*` token mapping.
- Demo app (`examples/docs`) booting two tabs against a local collab endpoint.

## Usage

```ts
import { DocsPlateEditor } from "@coffer-ui/docs";
import "@coffer-ui/docs/styles.css";
```

Requires React ≥ 18.3 as a peer dependency.
