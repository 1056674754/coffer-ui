//! Standalone open-source docs collaboration server.
//!
//! Wraps `coffer_collab::docs` (Hocuspocus-compatible WebSocket protocol via
//! `hocuspocu-rs`) with SQLite persistence and an optional shared token.
//!
//! Environment:
//! - `DOCS_PORT` (default 8788)
//! - `DOCS_ADDR` (default 127.0.0.1)
//! - `DOCS_DB` (default `./coffer-docs.db`)
//! - `DOCS_TABLE` (default `coffer_docs`)
//! - `DOCS_TOKEN` (optional; when set clients must pass the same token)
//! - `DOCS_DEBOUNCE_MS` / `DOCS_MAX_DEBOUNCE_MS` (default 200 / 1000)

use coffer_collab::docs::{spawn_docs_server, DocsCollabConfig};

#[tokio::main]
async fn main() {
    let port = std::env::var("DOCS_PORT").ok().and_then(|v| v.parse().ok()).unwrap_or(8788);
    let address = std::env::var("DOCS_ADDR").unwrap_or_else(|_| "127.0.0.1".to_string());
    let db_path = std::env::var("DOCS_DB").unwrap_or_else(|_| "coffer-docs.db".to_string());
    let table = std::env::var("DOCS_TABLE").unwrap_or_else(|_| "coffer_docs".to_string());
    let token = std::env::var("DOCS_TOKEN").ok().filter(|t| !t.is_empty());
    let debounce_ms = std::env::var("DOCS_DEBOUNCE_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(200);
    let max_debounce_ms = std::env::var("DOCS_MAX_DEBOUNCE_MS").ok().and_then(|v| v.parse().ok()).unwrap_or(1000);

    if let Some(dir) = std::path::Path::new(&db_path).parent() {
        if !dir.as_os_str().is_empty() {
            let _ = std::fs::create_dir_all(dir);
        }
    }
    println!("[coffer-docs-server] ws://{address}:{port} db={db_path} table={table} token={}", if token.is_some() { "on" } else { "off" });
    match spawn_docs_server(DocsCollabConfig { port, address, db_path, table, token, debounce_ms, max_debounce_ms }) {
        Ok(handle) => {
            if let Err(e) = handle.await {
                eprintln!("[coffer-docs-server] server task panicked: {e}");
                std::process::exit(1);
            }
        }
        Err(e) => {
            eprintln!("[coffer-docs-server] failed to start: {e}");
            std::process::exit(1);
        }
    }
}
