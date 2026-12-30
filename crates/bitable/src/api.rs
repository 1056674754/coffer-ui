use std::collections::HashMap;
use std::sync::Arc;

use axum::extract::{Path, Query, State};
use axum::http::{header, HeaderMap, StatusCode};
use axum::response::{IntoResponse, Response};
use axum::routing::{get, patch, post};
use axum::{Json, Router};
use serde::Deserialize;
use serde_json::{json, Value};

use crate::model::{ApiError, QuerySpec};
use crate::BitableState;

type AppState = State<Arc<BitableState>>;
type ApiResult = Result<Json<Value>, ApiError>;

impl IntoResponse for ApiError {
    fn into_response(self) -> Response {
        let status = StatusCode::from_u16(self.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
        (status, Json(self)).into_response()
    }
}

fn author(headers: &HeaderMap) -> Option<String> {
    headers
        .get("x-coffer-user")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
}

fn opt_author(headers: &HeaderMap, body_author: Option<&str>) -> Option<String> {
    body_author.map(|s| s.to_string()).filter(|s| !s.is_empty()).or_else(|| author(headers))
}

/* ----------------------------- health ----------------------------- */

pub async fn health() -> Json<Value> {
    Json(json!({ "ok": true, "fieldTypes": crate::model::FIELD_TYPES.len() }))
}

/* ----------------------------- tables ----------------------------- */

#[derive(Deserialize)]
pub struct CreateTableBody {
    pub name: String,
}

pub async fn list_tables(State(state): AppState) -> ApiResult {
    let tables = state.store.lock().unwrap().list_tables()?;
    Ok(Json(json!({ "tables": tables })))
}

pub async fn create_table(State(state): AppState, Json(body): Json<CreateTableBody>) -> ApiResult {
    let mut store = state.store.lock().unwrap();
    let table = store.create_table(&body.name)?;
    let view = store.create_view(&table.id, "表格", "grid", json!({}))?;
    drop(store);
    state.emit(&table.id, "table.created", json!({ "table": table, "defaultView": view }));
    Ok(Json(json!({ "table": table, "defaultView": view })))
}

pub async fn get_table(State(state): AppState, Path(table_id): Path<String>) -> ApiResult {
    let store = state.store.lock().unwrap();
    let table = store.get_table(&table_id)?.ok_or_else(|| ApiError::not_found("table not found"))?;
    let fields = store.list_fields(&table_id)?;
    let views = store.list_views(&table_id)?;
    let total = store.count_records(&table_id)?;
    Ok(Json(json!({ "table": table, "fields": fields, "views": views, "recordCount": total })))
}

#[derive(Deserialize)]
pub struct RenameTableBody {
    pub name: String,
}

pub async fn patch_table(State(state): AppState, Path(table_id): Path<String>, Json(body): Json<RenameTableBody>) -> ApiResult {
    let table = state.store.lock().unwrap().rename_table(&table_id, &body.name)?;
    state.emit(&table_id, "table.updated", json!({ "table": table }));
    Ok(Json(json!({ "table": table })))
}

pub async fn delete_table(State(state): AppState, Path(table_id): Path<String>) -> ApiResult {
    state.store.lock().unwrap().delete_table(&table_id)?;
    state.emit(&table_id, "table.deleted", json!({ "tableId": table_id }));
    Ok(Json(json!({ "ok": true })))
}

/* ----------------------------- fields ----------------------------- */

#[derive(Deserialize)]
pub struct CreateFieldBody {
    pub name: String,
    #[serde(rename = "type")]
    pub field_type: String,
    #[serde(default)]
    pub options: Value,
}

pub async fn list_fields(State(state): AppState, Path(table_id): Path<String>) -> ApiResult {
    let fields = state.store.lock().unwrap().list_fields(&table_id)?;
    Ok(Json(json!({ "fields": fields })))
}

pub async fn create_field(State(state): AppState, Path(table_id): Path<String>, Json(body): Json<CreateFieldBody>) -> ApiResult {
    let options = if body.options.is_null() { json!({}) } else { body.options };
    let field = state.store.lock().unwrap().create_field(&table_id, &body.name, &body.field_type, options)?;
    state.emit(&table_id, "field.created", json!({ "field": field }));
    Ok(Json(json!({ "field": field })))
}

#[derive(Deserialize)]
pub struct PatchFieldBody {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub options: Option<Value>,
}

pub async fn patch_field(State(state): AppState, Path(field_id): Path<String>, Json(body): Json<PatchFieldBody>) -> ApiResult {
    let field = state.store.lock().unwrap().update_field(&field_id, body.name.as_deref(), body.options)?;
    let table_id = field.table_id.clone();
    state.emit(&table_id, "field.updated", json!({ "field": field }));
    Ok(Json(json!({ "field": field })))
}

pub async fn delete_field(State(state): AppState, Path(field_id): Path<String>) -> ApiResult {
    let mut store = state.store.lock().unwrap();
    let field = store.get_field(&field_id)?.ok_or_else(|| ApiError::not_found("field not found"))?;
    store.delete_field(&field_id)?;
    drop(store);
    state.emit(&field.table_id, "field.deleted", json!({ "fieldId": field_id }));
    Ok(Json(json!({ "ok": true })))
}

/* ----------------------------- records ----------------------------- */

pub async fn list_records(
    State(state): AppState,
    Path(table_id): Path<String>,
    Query(query): Query<HashMap<String, String>>,
) -> ApiResult {
    let spec = QuerySpec {
        limit: query.get("limit").and_then(|v| v.parse().ok()),
        after_id: query.get("afterId").and_then(|v| v.parse().ok()),
        offset: query.get("offset").and_then(|v| v.parse().ok()),
        view_id: query.get("viewId").cloned(),
        include_total: query.get("includeTotal").map(|v| v == "1" || v == "true").unwrap_or(false),
        ..Default::default()
    };
    let result = state.store.lock().unwrap().query_records(&table_id, &spec)?;
    Ok(Json(json!(result)))
}

pub async fn query_records(State(state): AppState, Path(table_id): Path<String>, Json(spec): Json<QuerySpec>) -> ApiResult {
    let result = state.store.lock().unwrap().query_records(&table_id, &spec)?;
    Ok(Json(json!(result)))
}

#[derive(Deserialize)]
pub struct WriteRecordBody {
    pub values: Value,
    #[serde(default)]
    pub version: Option<i64>,
    #[serde(default)]
    pub author: Option<String>,
}

pub async fn create_record(
    State(state): AppState,
    Path(table_id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<WriteRecordBody>,
) -> ApiResult {
    let who = opt_author(&headers, body.author.as_deref());
    let record = state.store.lock().unwrap().create_record(&table_id, &body.values, who.as_deref())?;
    state.emit(&table_id, "record.created", json!({ "record": record }));
    Ok(Json(json!({ "record": record })))
}

pub async fn bulk_create_records(
    State(state): AppState,
    Path(table_id): Path<String>,
    headers: HeaderMap,
    Json(body): Json<Value>,
) -> ApiResult {
    let who = author(&headers);
    let items = body.get("records").and_then(|v| v.as_array()).cloned().unwrap_or_default();
    let mut store = state.store.lock().unwrap();
    let mut created = Vec::new();
    for item in items {
        let values = item.get("values").cloned().unwrap_or_else(|| item.clone());
        let rec = store.create_record(&table_id, &values, who.as_deref())?;
        created.push(rec);
    }
    drop(store);
    for rec in &created {
        state.emit(&table_id, "record.created", json!({ "record": rec }));
    }
    Ok(Json(json!({ "records": created })))
}

pub async fn get_record(State(state): AppState, Path(record_id): Path<i64>) -> ApiResult {
    let record = state.store.lock().unwrap().get_record(record_id)?.ok_or_else(|| ApiError::not_found("record not found"))?;
    Ok(Json(json!({ "record": record })))
}

pub async fn patch_record(
    State(state): AppState,
    Path(record_id): Path<i64>,
    headers: HeaderMap,
    Json(body): Json<WriteRecordBody>,
) -> ApiResult {
    let who = opt_author(&headers, body.author.as_deref());
    let record = state.store.lock().unwrap().update_record(record_id, &body.values, body.version, who.as_deref())?;
    state.emit(&record.table_id, "record.updated", json!({ "record": record }));
    Ok(Json(json!({ "record": record })))
}

pub async fn delete_record(State(state): AppState, Path(record_id): Path<i64>) -> ApiResult {
    let record = state.store.lock().unwrap().delete_record(record_id)?;
    state.emit(&record.table_id, "record.deleted", json!({ "recordId": record_id, "record": record }));
    Ok(Json(json!({ "ok": true })))
}

/* ----------------------------- views ----------------------------- */

#[derive(Deserialize)]
pub struct CreateViewBody {
    pub name: String,
    #[serde(rename = "type")]
    pub view_type: String,
    #[serde(default)]
    pub config: Value,
}

pub async fn list_views(State(state): AppState, Path(table_id): Path<String>) -> ApiResult {
    let views = state.store.lock().unwrap().list_views(&table_id)?;
    Ok(Json(json!({ "views": views })))
}

pub async fn create_view(State(state): AppState, Path(table_id): Path<String>, Json(body): Json<CreateViewBody>) -> ApiResult {
    let config = if body.config.is_null() { json!({}) } else { body.config };
    let view = state.store.lock().unwrap().create_view(&table_id, &body.name, &body.view_type, config)?;
    state.emit(&table_id, "view.created", json!({ "view": view }));
    Ok(Json(json!({ "view": view })))
}

#[derive(Deserialize)]
pub struct PatchViewBody {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub config: Option<Value>,
}

pub async fn patch_view(State(state): AppState, Path(view_id): Path<String>, Json(body): Json<PatchViewBody>) -> ApiResult {
    let view = state.store.lock().unwrap().update_view(&view_id, body.name.as_deref(), body.config)?;
    state.emit(&view.table_id, "view.updated", json!({ "view": view }));
    Ok(Json(json!({ "view": view })))
}

pub async fn delete_view(State(state): AppState, Path(view_id): Path<String>) -> ApiResult {
    let mut store = state.store.lock().unwrap();
    let view = store.get_view(&view_id)?.ok_or_else(|| ApiError::not_found("view not found"))?;
    store.delete_view(&view_id)?;
    drop(store);
    state.emit(&view.table_id, "view.deleted", json!({ "viewId": view_id }));
    Ok(Json(json!({ "ok": true })))
}

/* ----------------------------- comments & revisions ----------------------------- */

#[derive(Deserialize)]
pub struct CommentBody {
    pub body: String,
}

pub async fn list_comments(State(state): AppState, Path(record_id): Path<i64>) -> ApiResult {
    let comments = state.store.lock().unwrap().list_comments(record_id)?;
    Ok(Json(json!({ "comments": comments })))
}

pub async fn add_comment(
    State(state): AppState,
    Path(record_id): Path<i64>,
    headers: HeaderMap,
    Json(body): Json<CommentBody>,
) -> ApiResult {
    let who = author(&headers);
    let comment = state.store.lock().unwrap().add_comment(record_id, who.as_deref(), &body.body)?;
    Ok(Json(json!({ "comment": comment })))
}

pub async fn list_revisions(State(state): AppState, Path(record_id): Path<i64>) -> ApiResult {
    let revisions = state.store.lock().unwrap().list_revisions(record_id)?;
    Ok(Json(json!({ "revisions": revisions })))
}

/* ----------------------------- CSV ----------------------------- */

pub async fn export_csv(State(state): AppState, Path(table_id): Path<String>) -> Result<Response, ApiError> {
    let csv = state.store.lock().unwrap().export_csv(&table_id)?;
    Ok(([(header::CONTENT_TYPE, "text/csv; charset=utf-8")], csv).into_response())
}

pub async fn import_csv(
    State(state): AppState,
    Path(table_id): Path<String>,
    headers: HeaderMap,
    body: String,
) -> ApiResult {
    let csv = if body.trim_start().starts_with('{') {
        serde_json::from_str::<Value>(&body)
            .ok()
            .and_then(|v| v.get("csv").and_then(|c| c.as_str()).map(|s| s.to_string()))
            .unwrap_or(body)
    } else {
        body
    };
    let who = author(&headers);
    let imported = state.store.lock().unwrap().import_csv(&table_id, &csv, who.as_deref())?;
    state.emit(&table_id, "records.imported", json!({ "count": imported }));
    Ok(Json(json!({ "imported": imported })))
}

/* ----------------------------- hooks ----------------------------- */

#[derive(Deserialize)]
pub struct CreateHookBody {
    #[serde(default)]
    pub name: String,
    pub event: String,
    #[serde(default = "default_hook_action")]
    pub action: String,
    #[serde(default)]
    pub config: Value,
    #[serde(default)]
    pub enabled: Option<bool>,
}

fn default_hook_action() -> String {
    "ws".to_string()
}

pub async fn list_hooks(State(state): AppState, Path(table_id): Path<String>) -> ApiResult {
    let hooks = state.store.lock().unwrap().list_hooks(&table_id)?;
    Ok(Json(json!({ "hooks": hooks })))
}

pub async fn create_hook(
    State(state): AppState,
    Path(table_id): Path<String>,
    Json(body): Json<CreateHookBody>,
) -> ApiResult {
    let hook = state.store.lock().unwrap().create_hook(
        &table_id,
        &body.name,
        &body.event,
        &body.action,
        body.config,
        body.enabled.unwrap_or(true),
    )?;
    Ok(Json(json!({ "hook": hook })))
}

#[derive(Deserialize)]
pub struct PatchHookBody {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub event: Option<String>,
    #[serde(default)]
    pub action: Option<String>,
    #[serde(default)]
    pub config: Option<Value>,
    #[serde(default)]
    pub enabled: Option<bool>,
}

pub async fn patch_hook(State(state): AppState, Path(hook_id): Path<String>, Json(body): Json<PatchHookBody>) -> ApiResult {
    let hook = state.store.lock().unwrap().update_hook(
        &hook_id,
        body.name.as_deref(),
        body.event.as_deref(),
        body.action.as_deref(),
        body.config,
        body.enabled,
    )?;
    Ok(Json(json!({ "hook": hook })))
}

pub async fn delete_hook(State(state): AppState, Path(hook_id): Path<String>) -> ApiResult {
    state.store.lock().unwrap().delete_hook(&hook_id)?;
    Ok(Json(json!({ "ok": true })))
}

pub async fn list_deliveries(State(state): AppState, Path(hook_id): Path<String>) -> ApiResult {
    let deliveries = state.store.lock().unwrap().list_deliveries(&hook_id)?;
    Ok(Json(json!({ "deliveries": deliveries })))
}

pub async fn ack_delivery(State(state): AppState, Path(delivery_id): Path<i64>) -> ApiResult {
    let delivery = state.store.lock().unwrap().ack_delivery(delivery_id)?;
    Ok(Json(json!({ "delivery": delivery })))
}

/* ----------------------------- router ----------------------------- */

pub fn router(state: Arc<BitableState>) -> Router {
    Router::new()
        .route("/api/bitable/health", get(health))
        .route("/api/bitable/tables", get(list_tables).post(create_table))
        .route("/api/bitable/tables/{table_id}", get(get_table).patch(patch_table).delete(delete_table))
        .route("/api/bitable/tables/{table_id}/fields", get(list_fields).post(create_field))
        .route("/api/bitable/fields/{field_id}", patch(patch_field).delete(delete_field))
        .route("/api/bitable/tables/{table_id}/records", get(list_records).post(create_record))
        .route("/api/bitable/tables/{table_id}/records/query", post(query_records))
        .route("/api/bitable/tables/{table_id}/records/bulk", post(bulk_create_records))
        .route("/api/bitable/records/{record_id}", get(get_record).patch(patch_record).delete(delete_record))
        .route("/api/bitable/records/{record_id}/comments", get(list_comments).post(add_comment))
        .route("/api/bitable/records/{record_id}/revisions", get(list_revisions))
        .route("/api/bitable/tables/{table_id}/views", get(list_views).post(create_view))
        .route("/api/bitable/views/{view_id}", patch(patch_view).delete(delete_view))
        .route("/api/bitable/tables/{table_id}/export.csv", get(export_csv))
        .route("/api/bitable/tables/{table_id}/import.csv", post(import_csv))
        .route("/api/bitable/tables/{table_id}/hooks", get(list_hooks).post(create_hook))
        .route("/api/bitable/hooks/{hook_id}", patch(patch_hook).delete(delete_hook))
        .route("/api/bitable/hooks/{hook_id}/deliveries", get(list_deliveries))
        .route("/api/bitable/deliveries/{delivery_id}/ack", post(ack_delivery))
        .route("/ws/bitable/{table_id}", get(crate::ws::ws_handler))
        .with_state(state)
}
