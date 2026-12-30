use std::sync::Arc;

use coffer_file_server::{router, FileState};

#[tokio::main]
async fn main() {
    let addr = std::env::var("FILE_SERVER_ADDR").unwrap_or_else(|_| "127.0.0.1:8790".to_string());
    let dir = std::env::var("FILE_SERVER_DIR").unwrap_or_else(|_| "./coffer-files".to_string());
    let db = std::env::var("FILE_SERVER_DB").unwrap_or_else(|_| "./coffer-files.db".to_string());
    let token = std::env::var("FILE_SERVER_TOKEN").ok().filter(|t| !t.is_empty());
    let mut state = FileState::open(&dir, &db).expect("open file store");
    if let Some(t) = token {
        state = state.with_token(t);
    }
    let state = Arc::new(state);
    let listener = tokio::net::TcpListener::bind(&addr).await.expect("bind");
    println!("[coffer-file-server] http://{addr} dir={dir} db={db}");
    axum::serve(listener, router(state)).await.expect("serve");
}
