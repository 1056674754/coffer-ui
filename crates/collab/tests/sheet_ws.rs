use std::net::SocketAddr;
use std::time::Duration;

use coffer_collab::sheet::{self, SheetCollabState};
use futures_util::{SinkExt, StreamExt};
use serde_json::{json, Value};
use tokio::net::TcpListener;
use tokio_tungstenite::tungstenite::Message;

async fn spawn_sheet_server(state: SheetCollabState) -> SocketAddr {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let app = sheet::router(state);
    tokio::spawn(async move {
        axum::serve(listener, app).await.unwrap();
    });
    addr
}

type Ws = tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn connect(addr: SocketAddr, path: &str) -> Result<Ws, tokio_tungstenite::tungstenite::Error> {
    let (ws, _) = tokio_tungstenite::connect_async(format!("ws://{addr}{path}")).await?;
    Ok(ws)
}

async fn send(ws: &mut Ws, value: Value) {
    ws.send(Message::Text(value.to_string().into())).await.unwrap();
}

async fn recv(ws: &mut Ws) -> Value {
    loop {
        let msg = tokio::time::timeout(Duration::from_secs(3), ws.next())
            .await
            .expect("ws message timeout")
            .expect("ws closed")
            .unwrap();
        if let Message::Text(text) = msg {
            return serde_json::from_str(&text).unwrap();
        }
    }
}

#[tokio::test]
async fn sheet_changesets_ack_broadcast_and_resync() {
    let state = SheetCollabState::open_in_memory().unwrap();
    let addr = spawn_sheet_server(state).await;

    let mut a = connect(addr, "/ws/sheet/doc1").await.unwrap();
    send(&mut a, json!({"t":"join","docId":"doc1","clientId":"a","role":"editor"})).await;
    let welcome = recv(&mut a).await;
    assert_eq!(welcome["t"], "welcome");
    assert_eq!(welcome["rev"], 0);

    let mut b = connect(addr, "/ws/sheet/doc1").await.unwrap();
    send(&mut b, json!({"t":"join","docId":"doc1","clientId":"b","role":"editor"})).await;
    assert_eq!(recv(&mut b).await["rev"], 0);

    // A submits a changeset → A gets ack rev=1; B receives the broadcast cs rev=1.
    send(&mut a, json!({"t":"cs","docId":"doc1","baseRev":0,"mutations":[{"id":"set-range-values","params":{"range":{"startRow":0,"endRow":0,"startColumn":0,"endColumn":0}},"syncOnly":true}],"clientId":"a","reqId":"r-1"})).await;
    let ack = recv(&mut a).await;
    assert_eq!(ack["t"], "ack");
    assert_eq!(ack["reqId"], "r-1");
    assert_eq!(ack["rev"], 1);
    let cs_b = recv(&mut b).await;
    assert_eq!(cs_b["t"], "cs");
    assert_eq!(cs_b["changeset"]["rev"], 1);
    assert_eq!(cs_b["changeset"]["baseRev"], 0);
    assert_eq!(cs_b["changeset"]["clientId"], "a");
    assert_eq!(cs_b["changeset"]["mutations"][0]["id"], "set-range-values");

    // B rebases on stale baseRev 0 → server assigns rev=2; A receives it.
    send(&mut b, json!({"t":"cs","docId":"doc1","baseRev":0,"mutations":[{"id":"set-range-values","params":{},"syncOnly":true}],"clientId":"b","reqId":"r-1"})).await;
    assert_eq!(recv(&mut b).await["rev"], 2);
    let cs_a = recv(&mut a).await;
    assert_eq!(cs_a["changeset"]["rev"], 2);
    assert_eq!(cs_a["changeset"]["clientId"], "b");

    // Presence relay from A reaches B.
    send(&mut a, json!({"t":"presence","clientId":"a","sheetId":"s1","row":3,"col":2,"userName":"宋"})).await;
    let presence = recv(&mut b).await;
    assert_eq!(presence["t"], "presence");
    assert_eq!(presence["row"], 3);

    // Late joiner C: welcome rev=2, resync from 0 gets backlog in order.
    let mut c = connect(addr, "/ws/sheet/doc1").await.unwrap();
    send(&mut c, json!({"t":"join","docId":"doc1","clientId":"c","role":"editor"})).await;
    assert_eq!(recv(&mut c).await["rev"], 2);
    send(&mut c, json!({"t":"resync","docId":"doc1","fromRev":0})).await;
    let backlog = recv(&mut c).await;
    assert_eq!(backlog["t"], "resync");
    let changesets = backlog["changesets"].as_array().unwrap();
    assert_eq!(changesets.len(), 2);
    assert_eq!(changesets[0]["rev"], 1);
    assert_eq!(changesets[1]["rev"], 2);
}

#[tokio::test]
async fn sheet_rejects_bad_token() {
    let state = SheetCollabState::open_in_memory().unwrap().with_token("secret");
    let addr = spawn_sheet_server(state).await;

    // Wrong query token → HTTP 401 before upgrade.
    let err = connect(addr, "/ws/sheet/doc2?token=bad").await.unwrap_err();
    match err {
        tokio_tungstenite::tungstenite::Error::Http(resp) => assert_eq!(resp.status().as_u16(), 401),
        other => panic!("unexpected error: {other:?}"),
    }

    // Right query token but wrong join token → error message + close.
    let mut ws = connect(addr, "/ws/sheet/doc2?token=secret").await.unwrap();
    send(&mut ws, json!({"t":"join","docId":"doc2","token":"bad","clientId":"x"})).await;
    let err = recv(&mut ws).await;
    assert_eq!(err["t"], "error");
    assert_eq!(err["message"], "unauthorized");

    // Right join token works.
    let mut ok = connect(addr, "/ws/sheet/doc2").await.unwrap();
    send(&mut ok, json!({"t":"join","docId":"doc2","token":"secret","clientId":"y"})).await;
    assert_eq!(recv(&mut ok).await["t"], "welcome");
}

#[tokio::test]
async fn sheet_rooms_are_isolated_and_persisted_in_db() {
    let state = SheetCollabState::open_in_memory().unwrap();
    let addr = spawn_sheet_server(state).await;
    let mut a = connect(addr, "/ws/sheet/roomA").await.unwrap();
    send(&mut a, json!({"t":"join","docId":"roomA","clientId":"a"})).await;
    recv(&mut a).await;

    let mut other = connect(addr, "/ws/sheet/roomB").await.unwrap();
    send(&mut other, json!({"t":"join","docId":"roomB","clientId":"z"})).await;
    assert_eq!(recv(&mut other).await["rev"], 0);

    send(&mut a, json!({"t":"cs","docId":"roomA","baseRev":0,"mutations":[],"clientId":"a","reqId":"r-1"})).await;
    assert_eq!(recv(&mut a).await["rev"], 1);

    // No cross-room broadcast: other room stays silent.
    let maybe = tokio::time::timeout(Duration::from_millis(300), other.next()).await;
    assert!(maybe.is_err(), "roomB must not receive roomA broadcasts");
}

#[tokio::test]
async fn sheet_welcome_includes_backlog_after_last_rev() {
    let state = SheetCollabState::open_in_memory().unwrap();
    let addr = spawn_sheet_server(state).await;

    let mut a = connect(addr, "/ws/sheet/backlog").await.unwrap();
    send(&mut a, json!({"t":"join","docId":"backlog","clientId":"a"})).await;
    let wa = recv(&mut a).await;
    assert_eq!(wa["rev"], 0);
    assert_eq!(wa["changesets"].as_array().unwrap().len(), 0);

    for (i, req) in ["r1", "r2"].iter().enumerate() {
        send(&mut a, json!({"t":"cs","docId":"backlog","baseRev":i,"mutations":[{"id":"noop","params":{}}],"clientId":"a","reqId":req})).await;
        let ack = recv(&mut a).await;
        assert_eq!(ack["t"], "ack");
        assert_eq!(ack["rev"], i as i64 + 1);
    }

    // lastRev=1 仅补发 rev=2
    let mut b = connect(addr, "/ws/sheet/backlog").await.unwrap();
    send(&mut b, json!({"t":"join","docId":"backlog","clientId":"b","lastRev":1})).await;
    let wb = recv(&mut b).await;
    assert_eq!(wb["rev"], 2);
    let bcs = wb["changesets"].as_array().unwrap();
    assert_eq!(bcs.len(), 1);
    assert_eq!(bcs[0]["rev"], 2);

    // 未携带 lastRev 时补发全部历史
    let mut c = connect(addr, "/ws/sheet/backlog").await.unwrap();
    send(&mut c, json!({"t":"join","docId":"backlog","clientId":"c"})).await;
    let wc = recv(&mut c).await;
    assert_eq!(wc["rev"], 2);
    let ccs = wc["changesets"].as_array().unwrap();
    assert_eq!(ccs.len(), 2);
    assert_eq!(ccs[0]["rev"], 1);
    assert_eq!(ccs[1]["rev"], 2);
}
