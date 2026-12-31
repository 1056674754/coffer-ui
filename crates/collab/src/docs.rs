//! Hocuspocus-compatible docs collab server, wrapping `hocuspocu-rs` with SQLite
//! persistence and optional shared-token auth.
//!
//! Notes (from spike ①): `hocuspocu-rs` binds its own TCP port, so it runs beside
//! (not inside) the axum router. Put it behind a reverse proxy path such as
//! `/ws/docs` for production.

use std::sync::Arc;

use async_trait::async_trait;
use hocuspocu_rs::{
    Configuration, Extension, HookResult, LoadDocumentResult, LoadedDocument,
    OnAuthenticatePayload, OnLoadDocumentPayload, OnStoreDocumentPayload, Server,
    ServerConfiguration,
};
use rusqlite::Connection;
use tokio::sync::Mutex;

#[derive(Debug, Clone)]
pub struct DocsCollabConfig {
    pub port: u16,
    pub address: String,
    pub db_path: String,
    /// SQLite table name (alphanumeric + underscore); created when missing.
    pub table: String,
    pub token: Option<String>,
    /// 若设置，则要求连接 token 命中同一 SQLite 库中的票据表
    /// （collab_tickets: token/room/uid/role/expires_ms），并与 document_name 绑定。
    pub ticket_table: Option<String>,
    pub debounce_ms: u64,
    pub max_debounce_ms: u64,
}

impl Default for DocsCollabConfig {
    fn default() -> Self {
        Self {
            port: 8088,
            address: "127.0.0.1".to_string(),
            db_path: "collab.db".to_string(),
            table: "docs_live".to_string(),
            token: None,
            ticket_table: None,
            debounce_ms: 200,
            max_debounce_ms: 1000,
        }
    }
}

struct SqliteDocsStore {
    conn: Arc<Mutex<Connection>>,
    table: String,
    expected_token: Option<String>,
    ticket_table: Option<String>,
}

#[async_trait]
impl Extension for SqliteDocsStore {
    fn name(&self) -> &str {
        "CofferSqliteDocsStore"
    }

    async fn on_authenticate(&self, p: &OnAuthenticatePayload) -> HookResult {
        if let Some(expected) = &self.expected_token {
            if &p.token != expected {
                return Err("unauthorized".into());
            }
        }
        if let Some(ticket_table) = &self.ticket_table {
            if p.token.trim().is_empty() {
                return Err("missing collab ticket".into());
            }
            let now_ms = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis() as i64)
                .unwrap_or(0);
            let conn = self.conn.lock().await;
            let sql = format!(
                "SELECT room, role, expires_ms FROM {} WHERE token = ?1",
                ticket_table
            );
            let row = conn.query_row(&sql, [&p.token], |r| {
                Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, i64>(2)?))
            });
            match row {
                Ok((room, role, expires_ms)) => {
                    if room != p.document_name {
                        return Err("collab ticket room mismatch".into());
                    }
                    if expires_ms < now_ms {
                        return Err("collab ticket expired".into());
                    }
                    if !matches!(role.as_str(), "owner" | "member") {
                        return Err("read-only member cannot join collab".into());
                    }
                }
                Err(_) => return Err("invalid collab ticket".into()),
            }
        }
        Ok(None)
    }

    async fn on_load_document(&self, payload: &OnLoadDocumentPayload) -> LoadDocumentResult {
        let conn = self.conn.lock().await;
        let sql = format!("SELECT data FROM {} WHERE name = ?1", self.table);
        let mut stmt = conn.prepare(&sql)?;
        let mut rows = stmt.query([&payload.document_name])?;
        match rows.next()? {
            Some(row) => {
                let update: Vec<u8> = row.get(0)?;
                Ok(Some(LoadedDocument::Update(update)))
            }
            None => Ok(None),
        }
    }

    async fn on_store_document(&self, payload: &OnStoreDocumentPayload) -> HookResult {
        let update = payload.document.encode_state_as_update();
        let conn = self.conn.lock().await;
        let sql = format!(
            "INSERT INTO {}(name, data) VALUES (?1, ?2)
             ON CONFLICT(name) DO UPDATE SET data = excluded.data",
            self.table
        );
        conn.execute(&sql, rusqlite::params![payload.document_name, update])?;
        Ok(None)
    }
}

/// Create the backing table if needed. Returns the open connection for reuse.
pub fn prepare_docs_db(cfg: &DocsCollabConfig) -> rusqlite::Result<Connection> {
    if cfg.table.is_empty() || !cfg.table.chars().all(|c| c.is_ascii_alphanumeric() || c == '_') {
        return Err(rusqlite::Error::InvalidParameterName(cfg.table.clone()));
    }
    let conn = Connection::open(&cfg.db_path)?;
    conn.execute_batch(&format!(
        "CREATE TABLE IF NOT EXISTS {} (name TEXT PRIMARY KEY, data BLOB NOT NULL)",
        cfg.table
    ))?;
    Ok(conn)
}

/// Build the hocuspocu-rs server ready to `listen(None).await`.
pub fn build_server(cfg: DocsCollabConfig, conn: Connection) -> Arc<Server> {
    let store = Arc::new(SqliteDocsStore {
        conn: Arc::new(Mutex::new(conn)),
        table: cfg.table.clone(),
        expected_token: cfg.token.clone(),
        ticket_table: cfg.ticket_table.clone(),
    });
    Server::with_config(ServerConfiguration {
        port: cfg.port,
        address: cfg.address.clone(),
        stop_on_signals: false,
        config: Configuration {
            // hocuspocu 的连接空闲计时若沿用默认 60s，长文档静置也会被断开；
            // 这里显式放宽到 10 分钟（客户端仍会在网络异常时自动重连）。
            timeout: 600_000,
            debounce: cfg.debounce_ms,
            max_debounce: cfg.max_debounce_ms,
            extensions: vec![store],
            ..Configuration::default()
        },
    })
}

/// Convenience: prepare DB + server and spawn its listener as a background task.
pub fn spawn_docs_server(cfg: DocsCollabConfig) -> rusqlite::Result<tokio::task::JoinHandle<()>> {
    let conn = prepare_docs_db(&cfg)?;
    let server = build_server(cfg, conn);
    Ok(tokio::spawn(async move {
        if let Err(e) = server.listen(None).await {
            eprintln!("[coffer-collab] docs server error: {e}");
        }
    }))
}
