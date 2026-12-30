# Spike ① — Hocuspocus-compatible WS server in Rust (hocuspocu-rs)

**Question**: can the Coffer Rust backend host a Hocuspocus-compatible `/ws/docs` endpoint that our existing `@hocuspocus/provider` 3.4.4 client talks to unchanged?

**Result: yes (with one integration caveat).**

- Crate: [`hocuspocu-rs`](https://crates.io/crates/hocuspocu-rs) 4.1.0 (MIT, port of `@hocuspocus/server` 4.1.0, built on `yrs` + `tokio-tungstenite`).
- Client: `@hocuspocus/provider` 3.4.4 + `yjs` (same as `@coffer-ui/docs` / eduhub).

Verified in this spike (`src/main.rs`):

1. Two providers on one document sync both ways: A→B and B→A text edits arrive in real time.
2. Offline merge: disconnect A, edit A and B independently, reconnect A → both docs converge (CRDT, no lost edits).
3. Token auth: `on_authenticate` accepts `HP_TOKEN` (default `secret`); wrong token fails the provider handshake (`onAuthenticationFailed` fires, connection not synced).
4. SQLite persistence: `on_store_document` (debounced 100 ms) writes `encode_state_as_update()` into a bundled-SQLite table; after killing and restarting the process, a fresh client loads the stored update (`on_load_document`) and reads the text back.

**Caveat / integration note**: `hocuspocu-rs::Server::listen` binds its own TCP port with a tungstenite accept loop — it is not an axum `Router` that can be mounted directly into Coffer's axum 0.8 server. Options for P1b:

- run it on a loopback port in-process (`127.0.0.1:<internal>`) and reverse-proxy `/ws/docs/:docId` from the main axum router (or expose the port), reusing its `on_authenticate` hook to validate Coffer tokens against the shared SQLite state;
- or write a thin axum 0.8 WS handler on `yrs` + `y-sync` (hocuspocu-rs source is the reference) if single-port mounting is required.

Gotcha found: `update` is a reserved keyword in SQLite — column renamed to `data`.

## Run

```bash
# terminal 1 — server (from this directory)
cargo run            # listens ws://127.0.0.1:8088, DB /tmp/coffer-spike-hocuspocu/docs.db
# env: HP_PORT, HP_DB, HP_TOKEN, HP_DEBOUNCE

# terminal 2 — run from packages/docs (so imports resolve)
cd ../..
node spikes/hocuspocu/client-sync.mjs            # sync + offline merge → SPIKE_OK
node spikes/hocuspocu/client-persist.mjs write   # write via token, wait for debounce store
# restart server, then:
node spikes/hocuspocu/client-persist.mjs read    # PERSIST_OK
node spikes/hocuspocu/client-persist.mjs badtoken # AUTH_REJECT_OK
```
