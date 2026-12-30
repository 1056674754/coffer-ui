# coffer-collab (Rust)

Real-time collaboration servers shared by Coffer and reusable by other hosts. MIT licensed.

- **`sheet`** — JSON changeset rooms at `/ws/sheet/{doc_id}`: `join/welcome/cs/ack/presence/resync`, stale `baseRev` reassigned by server, append-only SQLite `sheet_changesets`.
- **`yjs`** — y-websocket-compatible rooms at `/ws/yjs/{room_id}` built on `yrs-axum` (Yjs document sync + awareness), periodic SQLite flush (`slides_yjs`).
- **`docs`** — Hocuspocus-compatible WebSocket server wrapping `hocuspocu-rs` (document sync + awareness, SQLite persistence, optional token). Exposes `prepare_docs_db`, `build_server`, `spawn_docs_server`, `DocsCollabConfig`. Listens on its own TCP port (the library cannot be mounted into an axum `Router`).

## Example

`cargo run --example collab_server` starts sheet/yjs on `COLLAB_PORT` (default 8787) and docs on `DOCS_PORT` (default 8788), storing into `COLLAB_DB` and table `collab_docs`.

## Tests / spikes

- `cargo test --tests --examples` — axum WS integration tests for sheet rooms.
- `spike/sheet_client.mjs`, `spike/yjs_client.mjs` — Node clients (`y-websocket`/`yjs` in the workspace root) used to verify real clients: sheet ack/broadcast/rev/presence/resync, yjs two-way sync + restart persistence, docs sync + token rejection.
