# coffer-ui

Reusable UI packages for [Coffer](../coffer): docs, sheet, slides, create, bitable — extracted from eduhub / portal and decoupled from their hosts.

Every package talks to its host through adapter contracts in `@coffer-ui/core`; UI code never calls `fetch()` directly.

## Packages

| Package | Status | What it is |
| --- | --- | --- |
| `@coffer-ui/core` | ✅ scaffolded (P0) | design tokens (`--cf-*`) + host adapter contracts |
| `@coffer-ui/docs` | 🟡 P1 in progress | Plate 53 doc editor + providers extracted (eduhub-decoupled); host wiring, embed renderers, CSS trim, demo pending |
| `@coffer-ui/slides` | ⏳ P2 | pptx viewer/editor wrapper (pptx-react-viewer fork), built-in Yjs collab |
| `@coffer-ui/sheet` | ⏳ P3 | Univer spreadsheet (`<XlsxEditor>`), changeset collaboration |
| `@coffer-ui/create` | ⏳ P4 | Feishu-style create menu / inline naming / template pickers |
| `@coffer-ui/bitable` + `crates/bitable` | ⏳ P5 | multi-dimensional table UI + Rust backend (axum + rusqlite) |

Roadmap and design decisions live in the Coffer repo: `docs/research/coffer-ui封装与文档能力-计划-2026-12-30.md`.

## Development

Requires Node ≥ 22 and pnpm (via `corepack pnpm`).

```bash
corepack pnpm install
corepack pnpm build
corepack pnpm test
```

## License

MIT — see `LICENSE`. Third-party attributions (Apache-2.0: Univer, SheetJS, pptx-viewer fork) — see `NOTICE`.
