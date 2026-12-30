use std::sync::Arc;

use axum::body::Body;
use axum::http::{Request, StatusCode};
use axum::Router;
use coffer_bitable::{router, BitableState, FIELD_TYPES};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

fn app() -> Router {
    let state = Arc::new(BitableState::open_in_memory().expect("in-memory store"));
    router(state)
}

async fn call(app: &Router, method: &str, uri: &str, body: Option<Value>) -> (StatusCode, Value) {
    let mut req = Request::builder().method(method).uri(uri).header("x-coffer-user", "tester");
    let body = match body {
        Some(v) => {
            req = req.header("content-type", "application/json");
            Body::from(v.to_string())
        }
        None => Body::empty(),
    };
    let res = app.clone().oneshot(req.body(body).unwrap()).await.unwrap();
    let status = res.status();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let value = if bytes.is_empty() { Value::Null } else { serde_json::from_slice(&bytes).unwrap_or(Value::Null) };
    (status, value)
}

#[tokio::test]
async fn field_catalog_has_28_types_and_rejects_unknown() {
    assert_eq!(FIELD_TYPES.len(), 28);
    let app = app();
    let (status, created) = call(&app, "POST", "/api/bitable/tables", Some(json!({ "name": "资产台账" }))).await;
    assert_eq!(status, StatusCode::OK);
    let table_id = created["table"]["id"].as_str().unwrap();
    assert_eq!(created["defaultView"]["type"], "grid");

    let (status, _) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/fields"), Some(json!({ "name": "bad", "type": "magic" }))).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);
    for ft in FIELD_TYPES {
        let (status, _) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/fields"), Some(json!({ "name": format!("f-{ft}"), "type": ft }))).await;
        assert_eq!(status, StatusCode::OK, "field type {ft} should be accepted");
    }
}

#[tokio::test]
async fn record_crud_and_optimistic_concurrency() {
    let app = app();
    let (_, created) = call(&app, "POST", "/api/bitable/tables", Some(json!({ "name": "任务" }))).await;
    let table_id = created["table"]["id"].as_str().unwrap().to_string();
    let (_, f1) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/fields"), Some(json!({ "name": "标题", "type": "text" }))).await;
    let title_id = f1["field"]["id"].as_str().unwrap().to_string();
    let (_, f2) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/fields"), Some(json!({ "name": "分数", "type": "number" }))).await;
    let score_id = f2["field"]["id"].as_str().unwrap().to_string();

    let (status, rec) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/records"), Some(json!({ "values": { title_id.clone(): "画角色立绘", score_id.clone(): 9 } }))).await;
    assert_eq!(status, StatusCode::OK);
    let id = rec["record"]["id"].as_i64().unwrap();
    assert_eq!(rec["record"]["version"], 1);
    assert_eq!(rec["record"]["created_by"], "tester");

    // update with correct version -> version 2
    let (status, updated) = call(&app, "PATCH", &format!("/api/bitable/records/{id}"), Some(json!({ "values": { title_id.clone(): "画角色立绘 v2", score_id.clone(): 10 }, "version": 1 }))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(updated["record"]["version"], 2);

    // stale version -> 409 with current record
    let (status, conflict) = call(&app, "PATCH", &format!("/api/bitable/records/{id}"), Some(json!({ "values": { title_id.clone(): "覆盖" }, "version": 1 }))).await;
    assert_eq!(status, StatusCode::CONFLICT);
    assert_eq!(conflict["code"], "version_conflict");
    assert_eq!(conflict["detail"]["current"]["version"], 2);

    // revisions recorded: v1 + v2
    let (_, revs) = call(&app, "GET", &format!("/api/bitable/records/{id}/revisions"), None).await;
    assert_eq!(revs["revisions"].as_array().unwrap().len(), 2);

    // comment
    let (status, cmt) = call(&app, "POST", &format!("/api/bitable/records/{id}/comments"), Some(json!({ "body": "这个分数要再看看" }))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(cmt["comment"]["author"], "tester");

    // delete
    let (status, _) = call(&app, "DELETE", &format!("/api/bitable/records/{id}"), None).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = call(&app, "GET", &format!("/api/bitable/records/{id}"), None).await;
    assert_eq!(status, StatusCode::NOT_FOUND);
}

#[tokio::test]
async fn query_filter_sort_and_keyset_window() {
    let app = app();
    let (_, created) = call(&app, "POST", "/api/bitable/tables", Some(json!({ "name": "台账" }))).await;
    let table_id = created["table"]["id"].as_str().unwrap().to_string();
    let (_, title) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/fields"), Some(json!({ "name": "名称", "type": "text" }))).await;
    let title_id = title["field"]["id"].as_str().unwrap().to_string();
    let (_, score) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/fields"), Some(json!({ "name": "分数", "type": "number" }))).await;
    let score_id = score["field"]["id"].as_str().unwrap().to_string();

    let rows = [
        ("Alpha 角色", 5),
        ("Beta 场景", 9),
        ("Gamma 角色", 7),
        ("Delta 道具", 3),
        ("Epsilon 角色", 8),
    ];
    for (name, val) in rows {
        let (status, _) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/records"), Some(json!({ "values": { title_id.clone(): name, score_id.clone(): val } }))).await;
        assert_eq!(status, StatusCode::OK);
    }

    // keyset window: limit 2 -> cursor, next page continues
    let (_, page1) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/records/query"), Some(json!({ "limit": 2, "includeTotal": true }))).await;
    assert_eq!(page1["records"].as_array().unwrap().len(), 2);
    assert_eq!(page1["total"], 5);
    let cursor = page1["nextCursor"].as_i64().unwrap();
    let (_, page2) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/records/query"), Some(json!({ "limit": 2, "afterId": cursor }))).await;
    assert_eq!(page2["records"].as_array().unwrap().len(), 2);
    assert_ne!(page2["records"][0]["id"], page1["records"][0]["id"]);

    // filter: 名称 contains "角色" AND 分数 >= 7
    let (_, filtered) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{table_id}/records/query"),
        Some(json!({
            "filter": { "conjunction": "and", "conditions": [
                { "fieldId": title_id, "op": "contains", "value": "角色" },
                { "fieldId": score_id, "op": "gte", "value": 7 }
            ]},
            "sort": [{ "fieldId": score_id, "direction": "desc" }]
        })),
    ).await;
    let names: Vec<(String, f64)> = filtered["records"]
        .as_array()
        .unwrap()
        .iter()
        .map(|r| (r["values"][&title_id].as_str().unwrap().to_string(), r["values"][&score_id].as_f64().unwrap()))
        .collect();
    assert_eq!(names, vec![("Epsilon 角色".to_string(), 8.0), ("Gamma 角色".to_string(), 7.0)]);
}

#[tokio::test]
async fn csv_roundtrip_and_views() {
    let app = app();
    let (_, created) = call(&app, "POST", "/api/bitable/tables", Some(json!({ "name": "导入" }))).await;
    let table_id = created["table"]["id"].as_str().unwrap().to_string();
    call(&app, "POST", &format!("/api/bitable/tables/{table_id}/fields"), Some(json!({ "name": "名称", "type": "text" }))).await;
    call(&app, "POST", &format!("/api/bitable/tables/{table_id}/fields"), Some(json!({ "name": "数量", "type": "number" }))).await;

    let res = app
        .clone()
        .oneshot(
            Request::builder()
                .method("POST")
                .uri(format!("/api/bitable/tables/{table_id}/import.csv"))
                .header("content-type", "text/csv")
                .body(Body::from("名称,数量\n\"盾牌, 铁\",3\n长剑,10\n"))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(res.status(), StatusCode::OK);
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let imported: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(imported["imported"], 2);

    let res = app
        .clone()
        .oneshot(Request::builder().method("GET").uri(format!("/api/bitable/tables/{table_id}/export.csv")).body(Body::empty()).unwrap())
        .await
        .unwrap();
    let bytes = res.into_body().collect().await.unwrap().to_bytes();
    let csv = String::from_utf8(bytes.to_vec()).unwrap();
    assert!(csv.starts_with("名称,数量\n"));
    assert!(csv.contains("\"盾牌, 铁\",3"));

    let (_, view) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/views"), Some(json!({ "name": "按数量", "type": "kanban", "config": { "groupField": "x" } }))).await;
    let view_id = view["view"]["id"].as_str().unwrap();
    let (status, patched) = call(&app, "PATCH", &format!("/api/bitable/views/{view_id}"), Some(json!({ "name": "看板" }))).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(patched["view"]["name"], "看板");
}
