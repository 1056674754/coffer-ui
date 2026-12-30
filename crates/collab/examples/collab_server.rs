//! Example: run all three Coffer collab endpoints locally.
//!
//! ```bash
//! COLLAB_PORT=8787 DOCS_PORT=8788 cargo run --example collab_server
//! ```
//! - sheet changeset rooms: ws://127.0.0.1:{COLLAB_PORT}/ws/sheet/{docId}
//! - slides y-websocket rooms: ws://127.0.0.1:{COLLAB_PORT}/ws/yjs/{roomId}
//! - docs Hocuspocus-compatible server: ws://127.0.0.1:{DOCS_PORT}

use coffer_collab::docs::{spawn_docs_server, DocsCollabConfig};
use coffer_collab::{sheet, yjs};
use axum::Router;

#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("COLLAB_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8787);
    let docs_port: u16 = std::env::var("DOCS_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8788);
    let db = std::env::var("COLLAB_DB").unwrap_or_else(|_| "/tmp/coffer-collab/collab.db".to_string());
    if let Some(dir) = std::path::Path::new(&db).parent() {
        let _ = std::fs::create_dir_all(dir);
    }
    let token = std::env::var("COLLAB_TOKEN").ok();

    let mut sheet_state = sheet::SheetCollabState::open(&db).expect("open collab db");
    let mut yjs_state = yjs::YjsCollabState::open(&db).expect("open collab db");
    if let Some(t) = &token {
        sheet_state = sheet_state.with_token(t.clone());
        yjs_state = yjs_state.with_token(t.clone());
    }
    let app = Router::new()
        .merge(sheet::router(sheet_state))
        .merge(yjs::router(yjs_state));
    let listener = tokio::net::TcpListener::bind(("127.0.0.1", port)).await.expect("bind");
    println!("coffer-collab listening: sheet/yjs on 127.0.0.1:{port}, db={db}");

    spawn_docs_server(DocsCollabConfig {
        port: docs_port,
        address: "127.0.0.1".to_string(),
        db_path: db.clone(),
        table: "collab_docs".to_string(),
        token: token.clone(),
        ..DocsCollabConfig::default()
    })
    .expect("docs server");
    println!("coffer-collab docs (hocuspocu-rs) on 127.0.0.1:{docs_port}");

    axum::serve(listener, app).await.expect("serve");
}
