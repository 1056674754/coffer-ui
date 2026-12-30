//! coffer-ui spike ①: Hocuspocus-compatible WS server on top of hocuspocu-rs.
//! Validates auth + SQLite persistence + debounced store against @hocuspocus/provider 3.4.4.

use std::sync::Arc;

use async_trait::async_trait;
use hocuspocu_rs::{
    Configuration, Extension, HookResult, LoadDocumentResult, LoadedDocument,
    OnAuthenticatePayload, OnLoadDocumentPayload, OnStoreDocumentPayload, Server,
    ServerConfiguration,
};
use rusqlite::Connection;
use tokio::sync::Mutex;

struct SqliteStore {
    conn: Arc<Mutex<Connection>>,
    expected_token: String,
}

#[async_trait]
impl Extension for SqliteStore {
    fn name(&self) -> &str {
        "SqliteStore"
    }

    async fn on_authenticate(&self, p: &OnAuthenticatePayload) -> HookResult {
        if p.token != self.expected_token {
            return Err("unauthorized".into());
        }
        println!("[auth] ok document={}", p.document_name);
        Ok(None)
    }

    async fn on_load_document(&self, payload: &OnLoadDocumentPayload) -> LoadDocumentResult {
        let conn = self.conn.lock().await;
        let mut stmt = conn.prepare("SELECT data FROM docs WHERE name = ?1")?;
        let rows: Vec<Vec<u8>> = stmt
            .query_map([&payload.document_name], |row| row.get(0))?
            .collect::<Result<_, _>>()?;
        drop(stmt);
        drop(conn);
        match rows.into_iter().next() {
            Some(update) => {
                println!("[load] hit document={} bytes={}", payload.document_name, update.len());
                Ok(Some(LoadedDocument::Update(update)))
            }
            None => {
                println!("[load] miss document={}", payload.document_name);
                Ok(None)
            }
        }
    }

    async fn on_store_document(&self, payload: &OnStoreDocumentPayload) -> HookResult {
        let update = payload.document.encode_state_as_update();
        let conn = self.conn.lock().await;
        conn.execute(
            "INSERT INTO docs(name, data) VALUES (?1, ?2)
             ON CONFLICT(name) DO UPDATE SET data = excluded.data",
            rusqlite::params![payload.document_name, update],
        )?;
        println!("[store] document={} bytes={}", payload.document_name, update.len());
        Ok(None)
    }
}

#[tokio::main]
async fn main() {
    let port: u16 = std::env::var("HP_PORT").ok().and_then(|p| p.parse().ok()).unwrap_or(8088);
    let db_path = std::env::var("HP_DB").unwrap_or_else(|_| "/tmp/coffer-spike-hocuspocu/docs.db".to_string());
    let token = std::env::var("HP_TOKEN").unwrap_or_else(|_| "secret".to_string());

    let conn = Connection::open(&db_path).expect("open sqlite");
    conn.execute_batch("CREATE TABLE IF NOT EXISTS docs (name TEXT PRIMARY KEY, data BLOB NOT NULL)").expect("schema");

    let store = Arc::new(SqliteStore { conn: Arc::new(Mutex::new(conn)), expected_token: token });

    let server = Server::with_config(ServerConfiguration {
        port,
        address: "127.0.0.1".to_string(),
        stop_on_signals: true,
        config: Configuration {
            debounce: 100,
            max_debounce: 500,
            extensions: vec![store],
            ..Configuration::default()
        },
    });

    println!("hocuspocu-rs spike listening on ws://127.0.0.1:{port} db={db_path}");
    if let Err(e) = server.listen(None).await {
        eprintln!("server error: {e}");
    }
}
