# coffer-ui

Reusable UI packages for [Coffer](../coffer): docs, sheet, slides, create, bitable — extracted from eduhub / portal and decoupled from their hosts.

Every package talks to its host through adapter contracts in `@coffer-ui/core`; UI code never calls `fetch()` directly.

## Packages

| Package / crate | Status | What it is |
| --- | --- | --- |
| `@coffer-ui/core` | ✅ P0 | design tokens (`--cf-*`) + host adapter contracts |
| `@coffer-ui/docs` | ✅ P1/P1b | Plate 53 doc editor + Yjs providers (Hocuspocus WS / BroadcastChannel / IndexedDB), 57-item slash menu (13 live + 44 upcoming), `DocsWorkspace` wrapper, block handle, link cards |
| `@coffer-ui/slides` | ✅ P2 | pptx viewer/editor wrapper (vendored `pptx-react-viewer` fork), built-in Yjs collab + owner write-back |
| `@coffer-ui/sheet` | ✅ P3 | Univer spreadsheet (`<XlsxEditor>`) + `SheetCollabClient` changeset rooms |
| `@coffer-ui/create` | ✅ P4 | Feishu-style 「+ 新建」 menu, inline rename, template scaffolding |
| `@coffer-ui/bitable` | ✅ P5 | multi-dimensional table grid + client + live WS updates |
| `crates/bitable` | ✅ P5 | Rust bitable backend (axum + rusqlite, REST + `/ws/bitable`) |
| `crates/collab` | ✅ P1b–P3 | Rust collaboration servers: docs (Hocuspocus-compatible), slides (`y-websocket` via yrs-axum), sheet (changeset rooms), SQLite persistence |
| `crates/docs-server` | ✅ P7 | standalone Hocuspocus-compatible docs server binary (`DOCS_PORT` / `DOCS_DB` / `DOCS_TOKEN`) |
| `crates/file-server` | ✅ P7 | minimal open-source file service (upload / download / list / delete, disk + SQLite, optional token) |
| `examples/coffer-content-island` | ✅ P1b–P5 | Coffer 「文档」 tab React island integrating all packages; reference host integration |

Roadmap and design decisions live in the Coffer repo: `docs/research/coffer-ui封装与文档能力-计划-2026-12-30.md`.

### Status (2026-12-30)

- **P0–P6 complete**, published at <https://github.com/1056674754/coffer-ui>. `examples/coffer-content-island` is embedded into Coffer's project 「文档」 tab and verified end to end in headless Chrome: docs real-time sync between two pages, slides rendering + live title edit on two pages, sheet real cell edits synced to the peer and persisted, bitable live row creation.
- **P7 complete**:
  - whiteboard ↔ doc references (`doc` board card, `doc_title` join, double-click deep-link to the doc tab);
  - bitable second batch: 10M-row keyset window benchmark, `formula` / `lookup` / `rollup` computed fields, hooks/webhooks with deliveries + `hook.fired` live events;
  - standalone `crates/docs-server` and optional minimal `crates/file-server` open-source services;
  - pptx-viewer fork patches published to <https://github.com/1056674754/pptx-viewer> (branch `suis/3.0.5-suis.7`, `PATCHES.md` included). The upstream `ChristopherVR/pptx-viewer` repository is archived (read-only), so a pull request cannot be opened; the fork branch is the upstreaming handoff point.

Roadmap and verification records live in the Coffer repo: `docs/research/coffer-ui封装与文档能力-计划-2026-12-30.md`.

## Development

Requires Node ≥ 22 and pnpm (via `corepack pnpm`).

```bash
corepack pnpm install
corepack pnpm build
corepack pnpm test
```

## License

MIT — see `LICENSE`. Third-party attributions (Apache-2.0: Univer, SheetJS, pptx-viewer fork; MIT Rust crates: axum, tokio, rusqlite, yrs, yrs-axum, hocuspocu-rs) — see `NOTICE`.
