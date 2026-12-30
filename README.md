# coffer-ui

Reusable UI packages for [Coffer](../coffer): docs, sheet, slides, create, bitable — extracted from eduhub / portal and decoupled from their hosts.

Every package talks to its host through adapter contracts in `@coffer-ui/core`; UI code never calls `fetch()` directly.

## Packages

| Package / crate | Status | What it is |
| --- | --- | --- |
| `@coffer-ui/core` | ✅ P0 | design tokens (`--cf-*`) + host adapter contracts |
| `@coffer-ui/docs` | ✅ P1/P1b | Plate 53 doc editor + Yjs providers (Hocuspocus WS / BroadcastChannel / IndexedDB), slash menu, block handle, link cards |
| `@coffer-ui/slides` | ✅ P2 | pptx viewer/editor wrapper (vendored `pptx-react-viewer` fork), built-in Yjs collab + owner write-back |
| `@coffer-ui/sheet` | ✅ P3 | Univer spreadsheet (`<XlsxEditor>`) + `SheetCollabClient` changeset rooms |
| `@coffer-ui/create` | ✅ P4 | Feishu-style 「+ 新建」 menu, inline rename, template scaffolding |
| `@coffer-ui/bitable` | ✅ P5 | multi-dimensional table grid + client + live WS updates |
| `crates/bitable` | ✅ P5 | Rust bitable backend (axum + rusqlite, REST + `/ws/bitable`) |
| `crates/collab` | ✅ P1b–P3 | Rust collaboration servers: docs (Hocuspocus-compatible), slides (`y-websocket` via yrs-axum), sheet (changeset rooms), SQLite persistence |
| `examples/coffer-content-island` | ✅ P1b–P5 | Coffer 「文档」 tab React island integrating all packages; reference host integration |

Roadmap and design decisions live in the Coffer repo: `docs/research/coffer-ui封装与文档能力-计划-2026-12-30.md`.

### Status (2026-12-30)

- P0–P6 implemented in this repository; `examples/coffer-content-island` is embedded into Coffer's project 「文档」 tab and verified end to end in headless Chrome (docs real-time sync between two pages, bitable row creation over live WS, sheet Univer mount + room connection, slides pane mount).
- P7 (deferred) items and their current state are tracked in the Coffer plan doc: whiteboard ↔ doc references, bitable second batch (10M-row benchmark, hooks, formula/lookup fields, forms), open-sourcing the legacy `docs-server`/file service, upstreaming the pptx-viewer fork patches.

## Development

Requires Node ≥ 22 and pnpm (via `corepack pnpm`).

```bash
corepack pnpm install
corepack pnpm build
corepack pnpm test
```

## License

MIT — see `LICENSE`. Third-party attributions (Apache-2.0: Univer, SheetJS, pptx-viewer fork; MIT Rust crates: axum, tokio, rusqlite, yrs, yrs-axum, hocuspocu-rs) — see `NOTICE`.
