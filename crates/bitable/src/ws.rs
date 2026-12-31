use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::{SystemTime, UNIX_EPOCH};

use axum::extract::ws::{Message, WebSocket, WebSocketUpgrade};
use axum::extract::{Path, Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::sync::broadcast;

use crate::BitableState;

static NEXT_WS_CLIENT_ID: AtomicU64 = AtomicU64::new(1);

/// In-process fan-out for bitable live events (`/ws/bitable/:tableId`).
#[derive(Clone)]
pub struct LiveHub {
    tx: broadcast::Sender<String>,
}

impl Default for LiveHub {
    fn default() -> Self {
        Self::new()
    }
}

impl LiveHub {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(1024);
        Self { tx }
    }

    pub fn publish(&self, table_id: &str, kind: &str, payload: Value) {
        let event = json!({
            "type": "event",
            "tableId": table_id,
            "kind": kind,
            "payload": payload,
            "ts": SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0),
        });
        let _ = self.tx.send(event.to_string());
    }

    pub fn subscribe(&self) -> broadcast::Receiver<String> {
        self.tx.subscribe()
    }
}

pub async fn ws_handler(
    ws: WebSocketUpgrade,
    Path(table_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
    State(state): State<Arc<BitableState>>,
) -> Response {
    if let Some(expected) = &state.token {
        let got = query.get("token").cloned().unwrap_or_default();
        if &got != expected {
            return (StatusCode::UNAUTHORIZED, "invalid token").into_response();
        }
    }
    let state = state.clone();
    ws.on_upgrade(move |socket| handle_socket(socket, table_id, state))
}

async fn handle_socket(socket: WebSocket, table_id: String, state: Arc<BitableState>) {
    let (mut sink, mut stream) = socket.split();
    let mut rx = state.hub.subscribe();
    let client_id = format!("c-{}-{}", std::process::id(), NEXT_WS_CLIENT_ID.fetch_add(1, Ordering::Relaxed));
    let hello = json!({ "type": "hello", "tableId": table_id, "clientId": client_id });
    if sink.send(Message::Text(hello.to_string().into())).await.is_err() {
        return;
    }
    state.hub.publish(&table_id, "presence.join", json!({ "clientId": client_id }));

    loop {
        tokio::select! {
            evt = rx.recv() => {
                match evt {
                    Ok(text) => {
                        let matches = serde_json::from_str::<Value>(&text)
                            .ok()
                            .and_then(|v| v.get("tableId").and_then(|t| t.as_str()).map(|t| t == table_id))
                            .unwrap_or(false);
                        if matches && sink.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    Err(broadcast::error::RecvError::Lagged(_)) => continue,
                    Err(broadcast::error::RecvError::Closed) => break,
                }
            }
            incoming = stream.next() => {
                match incoming {
                    Some(Ok(Message::Text(text))) => {
                        // Presence relay: { type: "presence", row, col, userName? }
                        if let Ok(v) = serde_json::from_str::<Value>(&text) {
                            if v.get("type").and_then(|t| t.as_str()) == Some("presence") {
                                let mut out = v.clone();
                                if let Some(obj) = out.as_object_mut() {
                                    obj.insert("type".into(), json!("presence"));
                                    obj.insert("tableId".into(), json!(table_id));
                                    obj.insert("clientId".into(), json!(client_id));
                                }
                                let _ = state.hub.tx.send(out.to_string());
                            }
                        }
                    }
                    Some(Ok(Message::Ping(payload))) => {
                        let _ = sink.send(Message::Pong(payload)).await;
                    }
                    Some(Ok(Message::Close(_))) | None => break,
                    Some(Err(_)) => break,
                    _ => {}
                }
            }
        }
    }
    state.hub.publish(&table_id, "presence.leave", json!({ "clientId": client_id }));
}
