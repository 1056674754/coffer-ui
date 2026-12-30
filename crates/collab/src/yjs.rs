//! Yjs / y-websocket compatible rooms (`/ws/yjs/{room}`) powered by `yrs-axum`,
//! used by `@coffer-ui/slides` (`pptx-react-viewer` y-websocket provider).
//!
//! Documents are persisted as a SQLite row `(room_id, state)` using Yrs v1 updates;
//! state is flushed every 2 seconds while a room is active.

use std::collections::HashMap;
use std::sync::Arc;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use axum::extract::ws::WebSocketUpgrade;
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::routing::get;
use axum::Router;
use futures_util::StreamExt;
use rusqlite::Connection;
use tokio::sync::{Mutex, RwLock};
use yrs::sync::Awareness;
use yrs::updates::decoder::Decode;
use yrs::{Doc, ReadTxn, StateVector, Transact, Update};
use yrs_axum::broadcast::BroadcastGroup;
use yrs_axum::ws::{AxumSink, AxumStream};
use yrs_axum::AwarenessRef;

#[derive(Clone)]
pub struct YjsCollabState {
    inner: Arc<Inner>,
}

struct Inner {
    conn: Arc<Mutex<Connection>>,
    token: Option<String>,
    rooms: Mutex<HashMap<String, Arc<Room>>>,
}

struct Room {
    bcast: Arc<BroadcastGroup>,
    awareness: AwarenessRef,
}

impl YjsCollabState {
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
            "CREATE TABLE IF NOT EXISTS slides_yjs (
                 room_id TEXT PRIMARY KEY,
                 state BLOB NOT NULL,
                 updated_at INTEGER NOT NULL
             );",
        )?;
        Ok(Self {
            inner: Arc::new(Inner {
                conn: Arc::new(Mutex::new(conn)),
                token,
                rooms: Mutex::new(HashMap::new()),
            }),
        })
    }

    fn check_token(&self, candidate: Option<&str>) -> bool {
        match &self.inner.token {
            None => true,
            Some(expected) => candidate == Some(expected.as_str()),
        }
    }

    async fn room(&self, room_id: &str) -> rusqlite::Result<Arc<Room>> {
        let mut rooms = self.inner.rooms.lock().await;
        if let Some(room) = rooms.get(room_id) {
            return Ok(room.clone());
        }
        let stored: Option<Vec<u8>> = {
            let conn = self.inner.conn.lock().await;
            let mut stmt = conn.prepare("SELECT state FROM slides_yjs WHERE room_id = ?1")?;
            let mut rows = stmt.query([room_id])?;
            match rows.next()? {
                Some(row) => Some(row.get(0)?),
                None => None,
            }
        };
        let doc = Doc::new();
        if let Some(bytes) = stored {
            if let Ok(update) = Update::decode_v1(&bytes) {
                doc.transact_mut().apply_update(update);
            }
        }
        let awareness: AwarenessRef = Arc::new(RwLock::new(Awareness::new(doc)));
        let bcast = Arc::new(BroadcastGroup::new(awareness.clone(), 32).await);
        let room = Arc::new(Room {
            bcast,
            awareness,
        });
        rooms.insert(room_id.to_string(), room.clone());
        drop(rooms);
        spawn_flush(self.inner.conn.clone(), room_id.to_string(), room.awareness.clone());
        Ok(room)
    }
}

fn spawn_flush(conn: Arc<Mutex<Connection>>, room_id: String, awareness: AwarenessRef) {
    tokio::spawn(async move {
        let mut ticker = tokio::time::interval(Duration::from_secs(2));
        ticker.tick().await;
        loop {
            ticker.tick().await;
            let bytes = {
                let guard = awareness.read().await;
                let doc = guard.doc();
                let txn = doc.transact();
                txn.encode_state_as_update_v1(&StateVector::default())
            };
            let now = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0);
            let conn = conn.lock().await;
            if let Err(e) = conn.execute(
                "INSERT INTO slides_yjs(room_id, state, updated_at) VALUES (?1, ?2, ?3)
                 ON CONFLICT(room_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at",
                rusqlite::params![room_id, bytes, now],
            ) {
                eprintln!("[coffer-collab] flush yjs room={room_id} failed: {e}");
            }
        }
    });
}

pub fn router(state: YjsCollabState) -> Router {
    Router::new()
        .route("/ws/yjs/{room_id}", get(ws_handler))
        .with_state(state)
}

async fn ws_handler(
    Path(room_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    State(state): State<YjsCollabState>,
    ws: WebSocketUpgrade,
) -> Response {
    let token = query.get("token").cloned();
    if !state.check_token(token.as_deref()) {
        return (StatusCode::UNAUTHORIZED, "unauthorized").into_response();
    }
    let room = match state.room(&room_id).await {
        Ok(room) => room,
        Err(e) => return (StatusCode::INTERNAL_SERVER_ERROR, e.to_string()).into_response(),
    };
    ws.on_upgrade(move |socket| async move {
        let (sink, stream) = socket.split();
        let sink = Arc::new(tokio::sync::Mutex::new(AxumSink::from(sink)));
        let stream = AxumStream::from(stream);
        let sub = room.bcast.subscribe(sink, stream);
        let _ = sub.completed().await;
    })
}
