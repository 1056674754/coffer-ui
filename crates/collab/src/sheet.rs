//! Sheet changeset collab rooms (`/ws/sheet/{doc_id}`), JSON protocol shared with
//! `@coffer-ui/sheet`'s `SheetCollabClient`.
//!
//! Mutations are stored append-only (`sheet_changesets`), server assigns consecutive
//! `rev` numbers in arrival order and rebases stale `baseRev` changesets.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use futures_util::{SinkExt, StreamExt};
use rusqlite::Connection;
use serde_json::{json, Value};
use tokio::sync::{broadcast, Mutex};

struct Inner {
    conn: Mutex<Connection>,
    token: Option<String>,
    rooms: Mutex<HashMap<String, Arc<Room>>>,
}

struct Room {
    rev: Mutex<i64>,
    tx: broadcast::Sender<String>,
}

#[derive(Clone)]
pub struct SheetCollabState {
    inner: Arc<Inner>,
}

impl SheetCollabState {
    pub fn open(path: &str) -> rusqlite::Result<Self> {
        let conn = Connection::open(path)?;
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        Self::init(conn, None)
    }

    pub fn open_in_memory() -> rusqlite::Result<Self> {
        let conn = Connection::open_in_memory()?;
        Self::init(conn, None)
    }

    pub fn with_token(mut self, token: impl Into<String>) -> Self {
        let inner = Arc::get_mut(&mut self.inner).expect("state not shared yet");
        inner.token = Some(token.into());
        self
    }

    fn init(conn: Connection, token: Option<String>) -> rusqlite::Result<Self> {
        conn.busy_timeout(std::time::Duration::from_secs(5))?;
        conn.execute_batch(
            "CREATE TABLE IF NOT EXISTS sheet_changesets (
                 doc_id TEXT NOT NULL,
                 rev INTEGER NOT NULL,
                 base_rev INTEGER NOT NULL,
                 client_id TEXT NOT NULL,
                 mutations_json TEXT NOT NULL,
                 created_at INTEGER NOT NULL,
                 PRIMARY KEY (doc_id, rev)
             );
             CREATE TABLE IF NOT EXISTS sheet_snapshots (
                 doc_id TEXT PRIMARY KEY,
                 rev INTEGER NOT NULL,
                 snapshot BLOB NOT NULL,
                 updated_at INTEGER NOT NULL
             );",
        )?;
        Ok(Self {
            inner: Arc::new(Inner {
                conn: Mutex::new(conn),
                token,
                rooms: Mutex::new(HashMap::new()),
            }),
        })
    }

    async fn room(&self, doc_id: &str) -> rusqlite::Result<Arc<Room>> {
        let mut rooms = self.inner.rooms.lock().await;
        if let Some(room) = rooms.get(doc_id) {
            return Ok(room.clone());
        }
        let rev: i64 = {
            let conn = self.inner.conn.lock().await;
            conn.query_row(
                "SELECT COALESCE(MAX(rev), 0) FROM sheet_changesets WHERE doc_id = ?1",
                [doc_id],
                |row| row.get(0),
            )?
        };
        let (tx, _) = broadcast::channel(256);
        let room = Arc::new(Room {
            rev: Mutex::new(rev),
            tx,
        });
        rooms.insert(doc_id.to_string(), room.clone());
        Ok(room)
    }

    fn check_token(&self, candidate: Option<&str>) -> bool {
        match &self.inner.token {
            None => true,
            Some(expected) => candidate == Some(expected.as_str()),
        }
    }
}

pub fn router(state: SheetCollabState) -> Router {
    Router::new()
        .route("/ws/sheet/{doc_id}", get(ws_handler))
        .with_state(state)
}

async fn ws_handler(
    Path(doc_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    State(state): State<SheetCollabState>,
    ws: WebSocketUpgrade,
) -> Response {
    let query_token = query.get("token").cloned();
    let query_ok = state.check_token(query_token.as_deref());
    if state.inner.token.is_some() && !query_ok && query_token.is_some() {
        return (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    }
    ws.on_upgrade(move |socket| handle_socket(socket, doc_id, state, query_token))
}

async fn handle_socket(socket: WebSocket, doc_id: String, state: SheetCollabState, query_token: Option<String>) {
    let (mut sink, mut stream) = socket.split();
    let room = match state.room(&doc_id).await {
        Ok(room) => room,
        Err(e) => {
            let _ = sink.send(Message::Text(json!({"t":"error","message":e.to_string()}).to_string().into())).await;
            return;
        }
    };
    let mut rx = room.tx.subscribe();
    let mut joined = false;
    let mut my_client_id = String::new();
    // 本次 welcome 已经下发的最高 rev：广播里 <= 该值的 changeset 不再重复投递。
    let mut joined_rev: i64 = -1;

    loop {
        tokio::select! {
            incoming = stream.next() => {
                let Some(Ok(msg)) = incoming else { break };
                let Message::Text(text) = msg else { continue };
                let Ok(value) = serde_json::from_str::<Value>(&text) else { continue };
                let t = value.get("t").and_then(Value::as_str).unwrap_or_default();
                match t {
                    "join" => {
                        let token = value.get("token").and_then(Value::as_str).map(str::to_string).or_else(|| query_token.clone());
                        if !state.check_token(token.as_deref()) {
                            let _ = sink.send(Message::Text(json!({"t":"error","message":"unauthorized"}).to_string().into())).await;
                            let _ = sink.send(Message::Close(None)).await;
                            break;
                        }
                        my_client_id = value.get("clientId").and_then(Value::as_str).unwrap_or_default().to_string();
                        joined = true;
                        // 客户端带上本地 blob 对应的 sheet rev（lastRev），welcome 直接下发其后的完整增量，
                        // 刷新/重连/离线恢复时无需再单独 resync 就能补齐远端变更。
                        let last_rev = value.get("lastRev").and_then(Value::as_i64).unwrap_or(0).max(0);
                        let (rev, changesets) = {
                            let rev_guard = room.rev.lock().await;
                            let rev = *rev_guard;
                            let from_rev = last_rev.min(rev);
                            let changesets = load_changesets(&state.inner.conn, &doc_id, from_rev).await;
                            (rev, changesets)
                        };
                        joined_rev = rev;
                        let welcome = json!({"t":"welcome","rev":rev,"docId":doc_id,"changesets":changesets});
                        if sink.send(Message::Text(welcome.to_string().into())).await.is_err() { break; }
                    }
                    "cs" if joined => {
                        let client_id = value.get("clientId").and_then(Value::as_str).unwrap_or(&my_client_id).to_string();
                        let base_rev = value.get("baseRev").and_then(Value::as_i64).unwrap_or(0);
                        let req_id = value.get("reqId").and_then(Value::as_str).unwrap_or_default().to_string();
                        let mutations = value.get("mutations").cloned().unwrap_or_else(|| json!([]));
                        let mutations_json = mutations.to_string();
                        let new_rev = {
                            let mut rev = room.rev.lock().await;
                            let new_rev = *rev + 1;
                            let conn = state.inner.conn.lock().await;
                            let now = now_ms();
                            let inserted = conn.execute(
                                "INSERT INTO sheet_changesets(doc_id, rev, base_rev, client_id, mutations_json, created_at) VALUES (?1,?2,?3,?4,?5,?6)",
                                rusqlite::params![doc_id, new_rev, base_rev, client_id, mutations_json, now],
                            );
                            drop(conn);
                            if let Err(e) = inserted {
                                drop(rev);
                                let _ = sink.send(Message::Text(json!({"t":"error","message":e.to_string()}).to_string().into())).await;
                                continue;
                            }
                            *rev = new_rev;
                            new_rev
                        };
                        let _ = room.tx.send(json!({
                            "t":"cs",
                            "changeset":{"rev":new_rev,"baseRev":base_rev,"mutations":mutations,"clientId":client_id}
                        }).to_string());
                        let ack = json!({"t":"ack","reqId":req_id,"rev":new_rev});
                        if sink.send(Message::Text(ack.to_string().into())).await.is_err() { break; }
                    }
                    "resync" if joined => {
                        let from_rev = value.get("fromRev").and_then(Value::as_i64).unwrap_or(0);
                        let changesets = load_changesets(&state.inner.conn, &doc_id, from_rev).await;
                        let msg = json!({"t":"resync","changesets":changesets});
                        if sink.send(Message::Text(msg.to_string().into())).await.is_err() { break; }
                    }
                    "presence" if joined => {
                        let _ = room.tx.send(value.to_string());
                    }
                    _ => {}
                }
            }
            broadcast = rx.recv() => {
                match broadcast {
                    Ok(text) => {
                        if !joined { continue; }
                        if let Ok(v) = serde_json::from_str::<Value>(&text) {
                            let from = v.get("clientId").and_then(Value::as_str)
                                .or_else(|| v.pointer("/changeset/clientId").and_then(Value::as_str));
                            if from == Some(my_client_id.as_str()) && !my_client_id.is_empty() { continue; }
                            if v.get("t").and_then(Value::as_str) == Some("cs") {
                                let cs_rev = v.pointer("/changeset/rev").and_then(Value::as_i64).unwrap_or(0);
                                if cs_rev <= joined_rev { continue; }
                            }
                        }
                        if sink.send(Message::Text(text.into())).await.is_err() { break; }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
        }
    }
    if joined && !my_client_id.is_empty() {
        let _ = room.tx.send(json!({"t":"presence.leave","clientId": my_client_id}).to_string());
    }
}

async fn load_changesets(conn: &Mutex<Connection>, doc_id: &str, from_rev: i64) -> Vec<Value> {
    let conn = conn.lock().await;
    let Ok(mut stmt) = conn.prepare(
        "SELECT rev, base_rev, client_id, mutations_json FROM sheet_changesets WHERE doc_id = ?1 AND rev > ?2 ORDER BY rev ASC",
    ) else {
        return Vec::new();
    };
    let rows = stmt.query_map(rusqlite::params![doc_id, from_rev], |row| {
        Ok((
            row.get::<_, i64>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, String>(2)?,
            row.get::<_, String>(3)?,
        ))
    });
    let Ok(rows) = rows else { return Vec::new() };
    rows.filter_map(Result::ok)
        .map(|(rev, base_rev, client_id, mutations_json)| {
            let mutations: Value = serde_json::from_str(&mutations_json).unwrap_or_else(|_| json!([]));
            json!({"rev": rev, "baseRev": base_rev, "mutations": mutations, "clientId": client_id})
        })
        .collect()
}

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}
