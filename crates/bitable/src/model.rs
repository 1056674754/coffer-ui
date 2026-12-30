use serde::{Deserialize, Serialize};
use serde_json::Value;

/// The 28 bitable field types (parity with eduhub data-center).
pub const FIELD_TYPES: [&str; 28] = [
    "text",
    "long_text",
    "number",
    "currency",
    "percent",
    "single_select",
    "multi_select",
    "date",
    "datetime",
    "checkbox",
    "user",
    "phone",
    "email",
    "url",
    "attachment",
    "link",
    "lookup",
    "formula",
    "rollup",
    "created_time",
    "updated_time",
    "created_by",
    "updated_by",
    "auto_number",
    "rating",
    "progress",
    "location",
    "json",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Table {
    pub id: String,
    pub name: String,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Field {
    pub id: String,
    pub table_id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub field_type: String,
    pub options: Value,
    pub order_index: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Record {
    pub id: i64,
    pub table_id: String,
    pub values: Value,
    pub version: i64,
    pub created_by: Option<String>,
    pub updated_by: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct View {
    pub id: String,
    pub table_id: String,
    pub name: String,
    #[serde(rename = "type")]
    pub view_type: String,
    pub config: Value,
    pub order_index: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Comment {
    pub id: String,
    pub record_id: i64,
    pub author: Option<String>,
    pub body: String,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Revision {
    pub id: i64,
    pub record_id: i64,
    pub version: i64,
    pub snapshot: Value,
    pub author: Option<String>,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Hook {
    pub id: String,
    pub table_id: String,
    pub name: String,
    /// Event name, e.g. `record.created`, or `*` for all events of the table.
    pub event: String,
    /// `ws` (fan out on LiveHub as `hook.fired`) or `webhook` (queued delivery).
    pub action: String,
    pub config: Value,
    pub enabled: bool,
    pub created_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HookDelivery {
    pub id: i64,
    pub hook_id: String,
    pub table_id: String,
    pub event: String,
    pub payload: Value,
    pub status: String,
    pub attempts: i64,
    pub created_at: i64,
    pub delivered_at: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Conjunction {
    And,
    Or,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Condition {
    pub field_id: String,
    pub op: String,
    #[serde(default)]
    pub value: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Filter {
    #[serde(default = "default_conjunction")]
    pub conjunction: Conjunction,
    #[serde(default)]
    pub conditions: Vec<Condition>,
}

fn default_conjunction() -> Conjunction {
    Conjunction::And
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SortSpec {
    pub field_id: String,
    #[serde(default = "default_direction")]
    pub direction: String,
}

fn default_direction() -> String {
    "asc".to_string()
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QuerySpec {
    #[serde(default)]
    pub view_id: Option<String>,
    #[serde(default)]
    pub filter: Option<Filter>,
    #[serde(default)]
    pub sort: Vec<SortSpec>,
    #[serde(default)]
    pub limit: Option<i64>,
    #[serde(default)]
    pub after_id: Option<i64>,
    #[serde(default)]
    pub offset: Option<i64>,
    #[serde(default)]
    pub projection: Vec<String>,
    #[serde(default)]
    pub include_total: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueryResult {
    pub records: Vec<Record>,
    /// Keyset cursor for the next page (id of the last record); null at the end.
    pub next_cursor: Option<i64>,
    pub total: Option<i64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApiError {
    pub error: String,
    pub code: String,
    pub status: u16,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub detail: Option<Value>,
}

impl ApiError {
    pub fn new(status: u16, code: &str, error: impl Into<String>) -> Self {
        Self { error: error.into(), code: code.to_string(), status, detail: None }
    }
    pub fn bad_request(msg: impl Into<String>) -> Self {
        Self::new(400, "bad_request", msg)
    }
    pub fn not_found(msg: impl Into<String>) -> Self {
        Self::new(404, "not_found", msg)
    }
    pub fn conflict(msg: impl Into<String>, current: &Record) -> Self {
        Self {
            status: 409,
            code: "version_conflict".into(),
            error: msg.into(),
            detail: Some(serde_json::json!({ "current": current })),
        }
    }
    pub fn internal(err: impl std::fmt::Display) -> Self {
        Self::new(500, "internal", err.to_string())
    }
}

impl From<rusqlite::Error> for ApiError {
    fn from(err: rusqlite::Error) -> Self {
        Self::internal(err)
    }
}

impl From<serde_json::Error> for ApiError {
    fn from(err: serde_json::Error) -> Self {
        Self::new(500, "internal", err.to_string())
    }
}

impl std::fmt::Display for ApiError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{} ({}): {}", self.code, self.status, self.error)
    }
}

impl std::error::Error for ApiError {}
