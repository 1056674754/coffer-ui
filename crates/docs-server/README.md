# coffer-docs-server

Standalone Hocuspocus-compatible document collaboration server, extracted from Coffer UI's
`coffer-collab` crate (wraps `hocuspocu-rs` with SQLite persistence). MIT licensed.

```bash
DOCS_PORT=8788 DOCS_DB=./coffer-docs.db cargo run --release
# optional shared token:
DOCS_TOKEN=secret DOCS_PORT=8788 cargo run --release
```

| env | default | meaning |
| --- | --- | --- |
| `DOCS_ADDR` | `127.0.0.1` | bind address |
| `DOCS_PORT` | `8788` | WebSocket port (Hocuspocus protocol) |
| `DOCS_DB` | `coffer-docs.db` | SQLite database path |
| `DOCS_TABLE` | `coffer_docs` | table for Yjs document state |
| `DOCS_TOKEN` | *(unset)* | optional shared token checked during `onAuthenticate` |
| `DOCS_DEBOUNCE_MS` | `200` | store debounce |
| `DOCS_MAX_DEBOUNCE_MS` | `1000` | max store debounce |

Put it behind a reverse proxy (e.g. `/ws/docs`) in production; `hocuspocu-rs` listens on
its own TCP port and cannot be merged into an axum `Router`.
