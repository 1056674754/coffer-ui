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

#[tokio::test]
async fn computed_formula_lookup_rollup_fields() {
    let app = app();
    // 主表：数量、单价、金额(formula)
    let (_, created) = call(&app, "POST", "/api/bitable/tables", Some(json!({ "name": "报价" }))).await;
    let table_id = created["table"]["id"].as_str().unwrap().to_string();
    let (_, f_qty) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/fields"), Some(json!({ "name": "数量", "type": "number" }))).await;
    let qty_id = f_qty["field"]["id"].as_str().unwrap().to_string();
    let (_, f_price) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/fields"), Some(json!({ "name": "单价", "type": "number" }))).await;
    let price_id = f_price["field"]["id"].as_str().unwrap().to_string();
    let (_, f_amount) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{table_id}/fields"),
        Some(json!({ "name": "金额", "type": "formula", "options": { "expression": "ROUND({数量} * {单价}, 2)" } })),
    ).await;
    let amount_id = f_amount["field"]["id"].as_str().unwrap().to_string();

    let (status, rec) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{table_id}/records"),
        Some(json!({ "values": { qty_id.clone(): 3, price_id.clone(): 12.5 } })),
    ).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(rec["record"]["values"][&amount_id], json!(37.5));
    let rid = rec["record"]["id"].as_i64().unwrap();

    // 更新后重新计算
    let (_, updated) = call(
        &app,
        "PATCH",
        &format!("/api/bitable/records/{rid}"),
        Some(json!({ "values": { qty_id.clone(): 4, price_id.clone(): 12.5 } })),
    ).await;
    assert_eq!(updated["record"]["values"][&amount_id], json!(50));

    // 查询结果包含派生字段
    let (_, page) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/records/query"), Some(json!({ "limit": 10 }))).await;
    assert_eq!(page["records"][0]["values"][&amount_id], json!(50));

    // 第二张表：明细(工时/名称) 与 汇总(link + rollup + lookup)
    let (_, detail) = call(&app, "POST", "/api/bitable/tables", Some(json!({ "name": "工时明细" }))).await;
    let detail_id = detail["table"]["id"].as_str().unwrap().to_string();
    let (_, d_hours) = call(&app, "POST", &format!("/api/bitable/tables/{detail_id}/fields"), Some(json!({ "name": "工时", "type": "number" }))).await;
    let hours_id = d_hours["field"]["id"].as_str().unwrap().to_string();
    let (_, d_name) = call(&app, "POST", &format!("/api/bitable/tables/{detail_id}/fields"), Some(json!({ "name": "名称", "type": "text" }))).await;
    let dname_id = d_name["field"]["id"].as_str().unwrap().to_string();
    let mut ids = Vec::new();
    for (name, h) in [("建模", 2), ("绑定", 3)] {
        let (_, r) = call(
            &app,
            "POST",
            &format!("/api/bitable/tables/{detail_id}/records"),
            Some(json!({ "values": { hours_id.clone(): h, dname_id.clone(): name } })),
        ).await;
        ids.push(r["record"]["id"].as_i64().unwrap());
    }

    let (_, sum) = call(&app, "POST", "/api/bitable/tables", Some(json!({ "name": "汇总" }))).await;
    let sum_id = sum["table"]["id"].as_str().unwrap().to_string();
    let (_, f_link) = call(&app, "POST", &format!("/api/bitable/tables/{sum_id}/fields"), Some(json!({ "name": "明细", "type": "link" }))).await;
    let link_id = f_link["field"]["id"].as_str().unwrap().to_string();
    let (_, f_total) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{sum_id}/fields"),
        Some(json!({ "name": "工时合计", "type": "rollup", "options": { "linkFieldId": link_id, "targetFieldId": "工时", "aggregation": "sum" } })),
    ).await;
    let total_id = f_total["field"]["id"].as_str().unwrap().to_string();
    let (_, f_lookup) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{sum_id}/fields"),
        Some(json!({ "name": "名称清单", "type": "lookup", "options": { "linkFieldId": link_id, "targetFieldId": "名称" } })),
    ).await;
    let lookup_id = f_lookup["field"]["id"].as_str().unwrap().to_string();
    let (_, f_first) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{sum_id}/fields"),
        Some(json!({ "name": "首个名称", "type": "lookup", "options": { "linkFieldId": link_id, "targetFieldId": "名称", "single": true } })),
    ).await;
    let first_id = f_first["field"]["id"].as_str().unwrap().to_string();
    let (_, f_count) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{sum_id}/fields"),
        Some(json!({ "name": "计数", "type": "rollup", "options": { "linkFieldId": link_id, "targetFieldId": "工时", "aggregation": "countAll" } })),
    ).await;
    let count_id = f_count["field"]["id"].as_str().unwrap().to_string();

    let (status, agg) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{sum_id}/records"),
        Some(json!({ "values": { link_id.clone(): ids } })),
    ).await;
    assert_eq!(status, StatusCode::OK);
    assert_eq!(agg["record"]["values"][&total_id], json!(5));
    assert_eq!(agg["record"]["values"][&lookup_id], json!(["建模", "绑定"]));
    assert_eq!(agg["record"]["values"][&first_id], json!("建模"));
    assert_eq!(agg["record"]["values"][&count_id], json!(2));

    // 链接值引用不存在的记录时不报错，仅返回空结果
    let (_, empty) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{sum_id}/records"),
        Some(json!({ "values": { link_id.clone(): [999999] } })),
    ).await;
    assert_eq!(empty["record"]["values"][&total_id], json!(0));
    assert_eq!(empty["record"]["values"][&lookup_id], json!([]));
}

#[tokio::test]
async fn hooks_crud_deliveries_and_live_firing() {
    let state = Arc::new(BitableState::open_in_memory().expect("in-memory store"));
    let app = router(state.clone());
    let (_, created) = call(&app, "POST", "/api/bitable/tables", Some(json!({ "name": "事件表" }))).await;
    let table_id = created["table"]["id"].as_str().unwrap().to_string();
    let (_, f) = call(&app, "POST", &format!("/api/bitable/tables/{table_id}/fields"), Some(json!({ "name": "名称", "type": "text" }))).await;
    let name_id = f["field"]["id"].as_str().unwrap().to_string();

    // webhook hook：记录 queued 投递，可 ack
    let (status, hook) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{table_id}/hooks"),
        Some(json!({ "name": "外部回调", "event": "record.created", "action": "webhook", "config": { "url": "https://example.invalid/hook" } })),
    ).await;
    assert_eq!(status, StatusCode::OK);
    let hook_id = hook["hook"]["id"].as_str().unwrap().to_string();
    assert_eq!(hook["hook"]["enabled"], true);

    let (_, listed) = call(&app, "GET", &format!("/api/bitable/tables/{table_id}/hooks"), None).await;
    assert_eq!(listed["hooks"].as_array().unwrap().len(), 1);

    // ws hook：record.updated，额外广播 hook.fired
    let (_, ws_hook) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{table_id}/hooks"),
        Some(json!({ "name": "画布刷新", "event": "record.updated", "action": "ws" })),
    ).await;
    let ws_hook_id = ws_hook["hook"]["id"].as_str().unwrap().to_string();

    let mut rx = state.hub.subscribe();
    let (_, rec) = call(
        &app,
        "POST",
        &format!("/api/bitable/tables/{table_id}/records"),
        Some(json!({ "values": { name_id.clone(): "第一条" } })),
    ).await;
    let rid = rec["record"]["id"].as_i64().unwrap();

    let (_, deliveries) = call(&app, "GET", &format!("/api/bitable/hooks/{hook_id}/deliveries"), None).await;
    let arr = deliveries["deliveries"].as_array().unwrap();
    assert_eq!(arr.len(), 1);
    assert_eq!(arr[0]["status"], "queued");
    assert_eq!(arr[0]["event"], "record.created");
    let delivery_id = arr[0]["id"].as_i64().unwrap();
    let (_, acked) = call(&app, "POST", &format!("/api/bitable/deliveries/{delivery_id}/ack"), Some(json!({}))).await;
    assert_eq!(acked["delivery"]["status"], "delivered");
    assert_eq!(acked["delivery"]["attempts"], 1);

    let (status, _) = call(
        &app,
        "PATCH",
        &format!("/api/bitable/records/{rid}"),
        Some(json!({ "values": { name_id.clone(): "更新后" } })),
    ).await;
    assert_eq!(status, StatusCode::OK);
    let (_, ws_deliveries) = call(&app, "GET", &format!("/api/bitable/hooks/{ws_hook_id}/deliveries"), None).await;
    assert_eq!(ws_deliveries["deliveries"][0]["status"], "delivered");
    assert_eq!(ws_deliveries["deliveries"][0]["event"], "record.updated");

    // LiveHub 上能收到 record.updated 与 hook.fired
    let mut seen_fired = false;
    let mut seen_updated = false;
    while let Ok(Ok(evt)) = tokio::time::timeout(std::time::Duration::from_millis(120), rx.recv()).await {
        let v: Value = serde_json::from_str(&evt).unwrap_or(Value::Null);
        if v["kind"] == "hook.fired" {
            seen_fired = true;
            assert_eq!(v["payload"]["hook"]["id"], json!(ws_hook_id));
        }
        if v["kind"] == "record.updated" {
            seen_updated = true;
        }
    }
    assert!(seen_updated, "record.updated should be published");
    assert!(seen_fired, "ws hook should publish hook.fired");

    // 禁用 hook 后不再投递；删除 hook 后 deliveries 也清理
    let (_, patched) = call(
        &app,
        "PATCH",
        &format!("/api/bitable/hooks/{ws_hook_id}"),
        Some(json!({ "enabled": false })),
    ).await;
    assert_eq!(patched["hook"]["enabled"], false);
    call(
        &app,
        "PATCH",
        &format!("/api/bitable/records/{rid}"),
        Some(json!({ "values": { name_id.clone(): "更新后2" } })),
    ).await;
    let (_, ws_deliveries) = call(&app, "GET", &format!("/api/bitable/hooks/{ws_hook_id}/deliveries"), None).await;
    assert_eq!(ws_deliveries["deliveries"].as_array().unwrap().len(), 1);

    let (status, _) = call(&app, "DELETE", &format!("/api/bitable/hooks/{hook_id}"), None).await;
    assert_eq!(status, StatusCode::OK);
    let (status, _) = call(&app, "GET", &format!("/api/bitable/hooks/{hook_id}/deliveries"), None).await;
    assert_eq!(status, StatusCode::OK);
}
