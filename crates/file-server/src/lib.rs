//! Minimal open-source file service for Coffer-style studio apps.
//!
//! - `POST /api/files?name=foo.png` (raw bytes body) -> stores on disk + SQLite metadata
//! - `GET /api/files` -> list metadata
//! - `GET /api/files/{id}` -> download bytes (with content-type / content-disposition)
//! - `DELETE /api/files/{id}` -> remove metadata + blob
//! - `GET /health`
//!
//! Auth is an optional shared token (`FILE_SERVER_TOKEN` / `with_token`), passed
//! as `Authorization: Bearer <token>` or `?token=<token>`.

use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{SystemTime, UNIX_EPOCH};

use axum::body::Bytes;
use axum::extract::{DefaultBodyLimit, Path as AxPath, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::{Json, Router};
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use serde_json::json;

static SEQ: AtomicU64 = AtomicU64::new(1);
const MAX_UPLOAD_BYTES: usize = 256 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
pub struct FileMeta {
    pub id: String,
    pub name: String,
    pub content_type: String,
    pub size: i64,
    pub created_at: i64,
}

pub struct FileState {
    conn: Mutex<Connection>,
    dir: PathBuf,
    token: Option<String>,
}

impl FileState {
    pub fn open(dir: impl AsRef<Path>, db_path: impl AsRef<Path>) -> Result<Self, String> {
        let dir = dir.as_ref().to_path_buf();
        std::fs::create_dir_all(&dir).map_err(|e| format!("create dir: {e}"))?;
        if let Some(parent) = db_path.as_ref().parent() {
            if !parent.as_os_str().is_empty() {
                let _ = std::fs::create_dir_all(parent);
            }
        }
        let conn = Connection::open(db_path).map_err(|e| format!("open db: {e}"))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS files (
                id TEXT PRIMARY KEY,
                name TEXT NOT NULL,
                content_type TEXT NOT NULL,
                size INTEGER NOT NULL,
                created_at INTEGER NOT NULL
            );",
        )
        .map_err(|e| format!("migrate: {e}"))?;
        Ok(Self { conn: Mutex::new(conn), dir, token: None })
    }

    pub fn with_token(mut self, token: impl Into<String>) -> Self {
        self.token = Some(token.into());
        self
    }

    fn authorized(&self, headers: &HeaderMap, query: &std::collections::HashMap<String, String>) -> bool {
        let Some(expected) = &self.token else { return true };
        if let Some(auth) = headers.get(header::AUTHORIZATION).and_then(|v| v.to_str().ok()) {
            if auth.strip_prefix("Bearer ").map(|t| t.trim() == expected).unwrap_or(false) {
                return true;
            }
        }
        query.get("token").map(|t| t == expected).unwrap_or(false)
    }

    fn blob_path(&self, id: &str) -> PathBuf {
        self.dir.join(format!("{id}.bin"))
    }
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn new_id() -> String {
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("f_{:x}{:04x}", now_ms(), n & 0xffff)
}

fn err(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

fn query_map(q: &std::collections::HashMap<String, String>) -> &std::collections::HashMap<String, String> {
    q
}

pub async fn health() -> Json<serde_json::Value> {
    Json(json!({ "ok": true, "service": "coffer-file-server" }))
}

pub async fn upload(
    State(state): State<Arc<FileState>>,
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
    body: Bytes,
) -> Response {
    if !state.authorized(&headers, query_map(&query)) {
        return err(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    if body.len() > MAX_UPLOAD_BYTES {
        return err(StatusCode::PAYLOAD_TOO_LARGE, "file exceeds 256MB limit");
    }
    let name = query
        .get("name")
        .cloned()
        .or_else(|| headers.get("x-file-name").and_then(|v| v.to_str().ok()).map(|s| s.to_string()))
        .map(|s| s.trim().trim_matches('/').to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "untitled".to_string());
    let content_type = headers
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("application/octet-stream")
        .to_string();
    let id = new_id();
    let path = state.blob_path(&id);
    if let Err(e) = tokio::fs::write(&path, &body).await {
        return err(StatusCode::INTERNAL_SERVER_ERROR, format!("write failed: {e}"));
    }
    let meta = FileMeta { id: id.clone(), name, content_type, size: body.len() as i64, created_at: now_ms() };
    let res = state
        .conn
        .lock()
        .unwrap()
        .execute(
            "INSERT INTO files(id, name, content_type, size, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![meta.id, meta.name, meta.content_type, meta.size, meta.created_at],
        );
    if let Err(e) = res {
        let _ = std::fs::remove_file(&path);
        return err(StatusCode::INTERNAL_SERVER_ERROR, format!("db failed: {e}"));
    }
    (StatusCode::CREATED, Json(json!({ "file": meta }))).into_response()
}

pub async fn list_files(
    State(state): State<Arc<FileState>>,
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    if !state.authorized(&headers, query_map(&query)) {
        return err(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    let conn = state.conn.lock().unwrap();
    let mut stmt = match conn.prepare("SELECT id, name, content_type, size, created_at FROM files ORDER BY created_at DESC, id DESC") {
        Ok(s) => s,
        Err(e) => return err(StatusCode::INTERNAL_SERVER_ERROR, format!("db failed: {e}")),
    };
    let rows = stmt.query_map([], |r| {
        Ok(FileMeta { id: r.get(0)?, name: r.get(1)?, content_type: r.get(2)?, size: r.get(3)?, created_at: r.get(4)? })
    });
    let files: Vec<FileMeta> = rows.and_then(|it| it.collect::<Result<Vec<_>, _>>()).unwrap_or_default();
    Json(json!({ "files": files })).into_response()
}

pub async fn download(
    State(state): State<Arc<FileState>>,
    AxPath(id): AxPath<String>,
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    if !state.authorized(&headers, query_map(&query)) {
        return err(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    let meta: Option<FileMeta> = {
        let conn = state.conn.lock().unwrap();
        conn.query_row(
            "SELECT id, name, content_type, size, created_at FROM files WHERE id = ?1",
            [&id],
            |r| Ok(FileMeta { id: r.get(0)?, name: r.get(1)?, content_type: r.get(2)?, size: r.get(3)?, created_at: r.get(4)? }),
        )
        .optional()
        .unwrap_or(None)
    };
    let Some(meta) = meta else { return err(StatusCode::NOT_FOUND, "file not found") };
    match tokio::fs::read(state.blob_path(&meta.id)).await {
        Ok(bytes) => {
            let mut res = Bytes::from(bytes).into_response();
            res.headers_mut().insert(header::CONTENT_TYPE, header::HeaderValue::from_str(&meta.content_type).unwrap_or(header::HeaderValue::from_static("application/octet-stream")));
            let safe_name = meta.name.replace('"', "");
            if let Ok(v) = header::HeaderValue::from_str(&format!("inline; filename=\"{safe_name}\"")) {
                res.headers_mut().insert(header::CONTENT_DISPOSITION, v);
            }
            res
        }
        Err(_) => err(StatusCode::NOT_FOUND, "file blob missing"),
    }
}

pub async fn delete_file(
    State(state): State<Arc<FileState>>,
    AxPath(id): AxPath<String>,
    headers: HeaderMap,
    Query(query): Query<std::collections::HashMap<String, String>>,
) -> Response {
    if !state.authorized(&headers, query_map(&query)) {
        return err(StatusCode::UNAUTHORIZED, "unauthorized");
    }
    let changed = state.conn.lock().unwrap().execute("DELETE FROM files WHERE id = ?1", [&id]).unwrap_or(0);
    if changed == 0 {
        return err(StatusCode::NOT_FOUND, "file not found");
    }
    let _ = std::fs::remove_file(state.blob_path(&id));
    Json(json!({ "ok": true })).into_response()
}

pub fn router(state: Arc<FileState>) -> Router {
    Router::new()
        .route("/health", get(health))
        .route("/api/files", get(list_files).post(upload))
        .route("/api/files/{id}", get(download).delete(delete_file))
        .layer(DefaultBodyLimit::max(MAX_UPLOAD_BYTES))
        .with_state(state)
}
