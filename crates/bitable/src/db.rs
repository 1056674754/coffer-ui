use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

use rusqlite::types::Value as SqlValue;
use rusqlite::{params, params_from_iter, Connection, OptionalExtension, Row};
use serde_json::{json, Value};

use crate::model::{
    ApiError, Comment, Condition, Conjunction, Field, Filter, QueryResult, QuerySpec, Record,
    Revision, SortSpec, Table, View, FIELD_TYPES,
};

static ID_SEQ: AtomicU64 = AtomicU64::new(1);

fn now_ms() -> i64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_millis() as i64).unwrap_or(0)
}

fn new_id(prefix: &str) -> String {
    let n = ID_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("{prefix}_{:x}{:04x}", now_ms(), n & 0xffff)
}

fn assert_ident(id: &str, what: &str) -> Result<(), ApiError> {
    if id.is_empty() || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-') {
        return Err(ApiError::bad_request(format!("invalid {what}: {id}")));
    }
    Ok(())
}

fn json_path(field_id: &str) -> String {
    format!("'$.\"{field_id}\"'")
}

fn to_sql(v: &Value) -> SqlValue {
    match v {
        Value::Null => SqlValue::Null,
        Value::Bool(b) => SqlValue::Integer(if *b { 1 } else { 0 }),
        Value::Number(n) => n.as_i64().map(SqlValue::Integer).unwrap_or_else(|| SqlValue::Real(n.as_f64().unwrap_or(0.0))),
        Value::String(s) => SqlValue::Text(s.clone()),
        other => SqlValue::Text(other.to_string()),
    }
}

pub struct Store {
    conn: Connection,
}

impl Store {
    pub fn open(path: impl AsRef<Path>) -> Result<Self, ApiError> {
        let conn = Connection::open(path)?;
        conn.pragma_update(None, "journal_mode", "WAL")?;
        conn.pragma_update(None, "synchronous", "NORMAL")?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    pub fn open_in_memory() -> Result<Self, ApiError> {
        let conn = Connection::open_in_memory()?;
        let store = Self { conn };
        store.migrate()?;
        Ok(store)
    }

    pub fn conn(&self) -> &Connection {
        &self.conn
    }

    fn migrate(&self) -> Result<(), ApiError> {
        self.conn.execute_batch(
            r#"
            CREATE TABLE IF NOT EXISTS bitable_tables (
              id TEXT PRIMARY KEY,
              name TEXT NOT NULL,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL
            );
            CREATE TABLE IF NOT EXISTS bitable_fields (
              id TEXT PRIMARY KEY,
              table_id TEXT NOT NULL,
              name TEXT NOT NULL,
              field_type TEXT NOT NULL,
              options TEXT NOT NULL DEFAULT '{}',
              order_index INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_bfields_table ON bitable_fields(table_id, order_index);
            CREATE TABLE IF NOT EXISTS bitable_records (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              table_id TEXT NOT NULL,
              values_json TEXT NOT NULL DEFAULT '{}',
              version INTEGER NOT NULL DEFAULT 1,
              created_by TEXT,
              updated_by TEXT,
              created_at INTEGER NOT NULL,
              updated_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_brecords_table_id ON bitable_records(table_id, id);
            CREATE TABLE IF NOT EXISTS bitable_views (
              id TEXT PRIMARY KEY,
              table_id TEXT NOT NULL,
              name TEXT NOT NULL,
              view_type TEXT NOT NULL,
              config TEXT NOT NULL DEFAULT '{}',
              order_index INTEGER NOT NULL DEFAULT 0
            );
            CREATE INDEX IF NOT EXISTS idx_bviews_table ON bitable_views(table_id, order_index);
            CREATE TABLE IF NOT EXISTS bitable_comments (
              id TEXT PRIMARY KEY,
              record_id INTEGER NOT NULL,
              author TEXT,
              body TEXT NOT NULL,
              created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_bcomments_record ON bitable_comments(record_id, created_at);
            CREATE TABLE IF NOT EXISTS bitable_revisions (
              id INTEGER PRIMARY KEY AUTOINCREMENT,
              record_id INTEGER NOT NULL,
              version INTEGER NOT NULL,
              snapshot TEXT NOT NULL,
              author TEXT,
              created_at INTEGER NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_brevisions_record ON bitable_revisions(record_id, version);
            "#,
        )?;
        Ok(())
    }

    /* ----------------------------- tables ----------------------------- */

    pub fn create_table(&self, name: &str) -> Result<Table, ApiError> {
        let name = name.trim();
        if name.is_empty() {
            return Err(ApiError::bad_request("table name is empty"));
        }
        let t = Table { id: new_id("tbl"), name: name.to_string(), created_at: now_ms(), updated_at: now_ms() };
        self.conn.execute(
            "INSERT INTO bitable_tables(id, name, created_at, updated_at) VALUES (?1, ?2, ?3, ?4)",
            params![t.id, t.name, t.created_at, t.updated_at],
        )?;
        Ok(t)
    }

    pub fn list_tables(&self) -> Result<Vec<Table>, ApiError> {
        let mut stmt = self.conn.prepare("SELECT id, name, created_at, updated_at FROM bitable_tables ORDER BY created_at, id")?;
        let rows = stmt.query_map([], |r| {
            Ok(Table { id: r.get(0)?, name: r.get(1)?, created_at: r.get(2)?, updated_at: r.get(3)? })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn get_table(&self, id: &str) -> Result<Option<Table>, ApiError> {
        Ok(self
            .conn
            .query_row("SELECT id, name, created_at, updated_at FROM bitable_tables WHERE id = ?1", [id], |r| {
                Ok(Table { id: r.get(0)?, name: r.get(1)?, created_at: r.get(2)?, updated_at: r.get(3)? })
            })
            .optional()?)
    }

    fn require_table(&self, id: &str) -> Result<Table, ApiError> {
        self.get_table(id)?.ok_or_else(|| ApiError::not_found(format!("table {id} not found")))
    }

    pub fn rename_table(&self, id: &str, name: &str) -> Result<Table, ApiError> {
        self.require_table(id)?;
        let name = name.trim();
        if name.is_empty() {
            return Err(ApiError::bad_request("table name is empty"));
        }
        self.conn.execute("UPDATE bitable_tables SET name = ?1, updated_at = ?2 WHERE id = ?3", params![name, now_ms(), id])?;
        Ok(self.require_table(id)?)
    }

    pub fn delete_table(&self, id: &str) -> Result<(), ApiError> {
        self.require_table(id)?;
        let tx = self.conn.unchecked_transaction()?;
        tx.execute("DELETE FROM bitable_revisions WHERE record_id IN (SELECT id FROM bitable_records WHERE table_id = ?1)", [id])?;
        tx.execute("DELETE FROM bitable_comments WHERE record_id IN (SELECT id FROM bitable_records WHERE table_id = ?1)", [id])?;
        tx.execute("DELETE FROM bitable_records WHERE table_id = ?1", [id])?;
        tx.execute("DELETE FROM bitable_fields WHERE table_id = ?1", [id])?;
        tx.execute("DELETE FROM bitable_views WHERE table_id = ?1", [id])?;
        tx.execute("DELETE FROM bitable_tables WHERE id = ?1", [id])?;
        tx.commit()?;
        Ok(())
    }

    /* ----------------------------- fields ----------------------------- */

    pub fn create_field(&self, table_id: &str, name: &str, field_type: &str, options: Value) -> Result<Field, ApiError> {
        self.require_table(table_id)?;
        let name = name.trim();
        if name.is_empty() {
            return Err(ApiError::bad_request("field name is empty"));
        }
        if !FIELD_TYPES.contains(&field_type) {
            return Err(ApiError::bad_request(format!("unknown field type: {field_type}")));
        }
        let order: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(order_index), -1) + 1 FROM bitable_fields WHERE table_id = ?1",
            [table_id],
            |r| r.get(0),
        )?;
        let f = Field {
            id: new_id("fld"),
            table_id: table_id.to_string(),
            name: name.to_string(),
            field_type: field_type.to_string(),
            options,
            order_index: order,
        };
        self.conn.execute(
            "INSERT INTO bitable_fields(id, table_id, name, field_type, options, order_index) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![f.id, f.table_id, f.name, f.field_type, f.options.to_string(), f.order_index],
        )?;
        Ok(f)
    }

    pub fn list_fields(&self, table_id: &str) -> Result<Vec<Field>, ApiError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, table_id, name, field_type, options, order_index FROM bitable_fields WHERE table_id = ?1 ORDER BY order_index, id",
        )?;
        let rows = stmt.query_map([table_id], |r| {
            let options: String = r.get(4)?;
            Ok(Field {
                id: r.get(0)?,
                table_id: r.get(1)?,
                name: r.get(2)?,
                field_type: r.get(3)?,
                options: serde_json::from_str(&options).unwrap_or_else(|_| json!({})),
                order_index: r.get(5)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn update_field(&self, field_id: &str, name: Option<&str>, options: Option<Value>) -> Result<Field, ApiError> {
        let existing = self.get_field(field_id)?.ok_or_else(|| ApiError::not_found(format!("field {field_id} not found")))?;
        let new_name = name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or(existing.name.clone());
        let new_options = options.unwrap_or(existing.options.clone());
        self.conn.execute(
            "UPDATE bitable_fields SET name = ?1, options = ?2 WHERE id = ?3",
            params![new_name, new_options.to_string(), field_id],
        )?;
        Ok(self.get_field(field_id)?.unwrap_or(existing))
    }

    pub fn get_field(&self, field_id: &str) -> Result<Option<Field>, ApiError> {
        Ok(self
            .conn
            .query_row(
                "SELECT id, table_id, name, field_type, options, order_index FROM bitable_fields WHERE id = ?1",
                [field_id],
                |r| {
                    let options: String = r.get(4)?;
                    Ok(Field {
                        id: r.get(0)?,
                        table_id: r.get(1)?,
                        name: r.get(2)?,
                        field_type: r.get(3)?,
                        options: serde_json::from_str(&options).unwrap_or_else(|_| json!({})),
                        order_index: r.get(5)?,
                    })
                },
            )
            .optional()?)
    }

    pub fn delete_field(&self, field_id: &str) -> Result<(), ApiError> {
        let existing = self.get_field(field_id)?.ok_or_else(|| ApiError::not_found(format!("field {field_id} not found")))?;
        self.conn.execute("DELETE FROM bitable_fields WHERE id = ?1", [field_id])?;
        // Strip the deleted field's values from records of that table.
        self.conn.execute(
            "UPDATE bitable_records SET values_json = json_remove(values_json, ?1) WHERE table_id = ?2",
            params![format!("$.\"{}\"", existing.id), existing.table_id],
        )?;
        Ok(())
    }

    /* ----------------------------- records ----------------------------- */

    fn validate_values(&self, table_id: &str, values: &Value) -> Result<Value, ApiError> {
        let obj = values.as_object().ok_or_else(|| ApiError::bad_request("values must be a JSON object"))?;
        let fields = self.list_fields(table_id)?;
        let known: std::collections::HashSet<&str> = fields.iter().map(|f| f.id.as_str()).collect();
        for key in obj.keys() {
            if !known.contains(key.as_str()) {
                return Err(ApiError::bad_request(format!("unknown field id in values: {key}")));
            }
        }
        for f in &fields {
            if let Some(v) = obj.get(&f.id) {
                validate_field_value(f, v)?;
            }
        }
        Ok(values.clone())
    }

    pub fn create_record(&self, table_id: &str, values: &Value, author: Option<&str>) -> Result<Record, ApiError> {
        self.require_table(table_id)?;
        let values = self.validate_values(table_id, values)?;
        let ts = now_ms();
        let mut values = values;
        // Auto fields: created_time / updated_time / created_by / updated_by / auto_number
        for f in self.list_fields(table_id)? {
            let obj = values.as_object_mut().unwrap();
            if obj.contains_key(&f.id) {
                continue;
            }
            match f.field_type.as_str() {
                "created_time" | "updated_time" => {
                    obj.insert(f.id.clone(), json!(ts));
                }
                "created_by" | "updated_by" => {
                    if let Some(a) = author {
                        obj.insert(f.id.clone(), json!(a));
                    }
                }
                "auto_number" => {
                    let next: i64 = self.conn.query_row(
                        "SELECT COALESCE(MAX(id), 0) + 1 FROM bitable_records WHERE table_id = ?1",
                        [table_id],
                        |r| r.get(0),
                    )?;
                    obj.insert(f.id.clone(), json!(next));
                }
                _ => {}
            }
        }
        self.conn.execute(
            "INSERT INTO bitable_records(table_id, values_json, version, created_by, updated_by, created_at, updated_at) VALUES (?1, ?2, 1, ?3, ?3, ?4, ?4)",
            params![table_id, values.to_string(), author, ts],
        )?;
        let id = self.conn.last_insert_rowid();
        self.conn.execute(
            "INSERT INTO bitable_revisions(record_id, version, snapshot, author, created_at) VALUES (?1, 1, ?2, ?3, ?4)",
            params![id, values.to_string(), author, ts],
        )?;
        Ok(Record {
            id,
            table_id: table_id.to_string(),
            values,
            version: 1,
            created_by: author.map(|s| s.to_string()),
            updated_by: author.map(|s| s.to_string()),
            created_at: ts,
            updated_at: ts,
        })
    }

    fn row_to_record(r: &Row) -> rusqlite::Result<Record> {
        let values_json: String = r.get(2)?;
        Ok(Record {
            id: r.get(0)?,
            table_id: r.get(1)?,
            values: serde_json::from_str(&values_json).unwrap_or_else(|_| json!({})),
            version: r.get(3)?,
            created_by: r.get(4)?,
            updated_by: r.get(5)?,
            created_at: r.get(6)?,
            updated_at: r.get(7)?,
        })
    }

    pub fn get_record(&self, id: i64) -> Result<Option<Record>, ApiError> {
        Ok(self
            .conn
            .query_row(
                "SELECT id, table_id, values_json, version, created_by, updated_by, created_at, updated_at FROM bitable_records WHERE id = ?1",
                [id],
                Self::row_to_record,
            )
            .optional()?)
    }

    pub fn update_record(&self, id: i64, values: &Value, expected_version: Option<i64>, author: Option<&str>) -> Result<Record, ApiError> {
        let current = self.get_record(id)?.ok_or_else(|| ApiError::not_found(format!("record {id} not found")))?;
        if let Some(expected) = expected_version {
            if expected != current.version {
                return Err(ApiError::conflict(
                    format!("record {id} version mismatch: expected {expected}, current {}", current.version),
                    &current,
                ));
            }
        }
        let values = self.validate_values(&current.table_id, values)?;
        let next_version = current.version + 1;
        let ts = now_ms();
        let changed = self.conn.execute(
            "UPDATE bitable_records SET values_json = ?1, version = ?2, updated_by = ?3, updated_at = ?4 WHERE id = ?5 AND version = ?6",
            params![values.to_string(), next_version, author, ts, id, current.version],
        )?;
        if changed == 0 {
            let latest = self.get_record(id)?.unwrap_or(current);
            return Err(ApiError::conflict(format!("record {id} was modified concurrently"), &latest));
        }
        self.conn.execute(
            "INSERT INTO bitable_revisions(record_id, version, snapshot, author, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![id, next_version, values.to_string(), author, ts],
        )?;
        Ok(Record {
            id,
            table_id: current.table_id,
            values,
            version: next_version,
            created_by: current.created_by,
            updated_by: author.map(|s| s.to_string()),
            created_at: current.created_at,
            updated_at: ts,
        })
    }

    pub fn delete_record(&self, id: i64) -> Result<Record, ApiError> {
        let current = self.get_record(id)?.ok_or_else(|| ApiError::not_found(format!("record {id} not found")))?;
        self.conn.execute("DELETE FROM bitable_records WHERE id = ?1", [id])?;
        Ok(current)
    }

    pub fn count_records(&self, table_id: &str) -> Result<i64, ApiError> {
        Ok(self.conn.query_row("SELECT COUNT(*) FROM bitable_records WHERE table_id = ?1", [table_id], |r| r.get(0))?)
    }

    fn condition_sql(cond: &Condition, params_out: &mut Vec<SqlValue>) -> Result<String, ApiError> {
        assert_ident(&cond.field_id, "field id")?;
        let path = json_path(&cond.field_id);
        let extract = format!("json_extract(values_json, {path})");
        let each = format!("json_each(values_json, {path})");
        let value = &cond.value;
        let sql = match cond.op.as_str() {
            "eq" => {
                params_out.push(to_sql(value));
                params_out.push(to_sql(value));
                format!("(({extract} = ? OR EXISTS (SELECT 1 FROM {each} je WHERE je.value = ?)))")
            }
            "neq" => {
                params_out.push(to_sql(value));
                params_out.push(to_sql(value));
                format!("(NOT COALESCE({extract} = ?, 0) AND NOT EXISTS (SELECT 1 FROM {each} je WHERE je.value = ?))")
            }
            "contains" => {
                params_out.push(to_sql(value));
                params_out.push(to_sql(value));
                format!("(instr(lower(CAST({extract} AS TEXT)), lower(CAST(? AS TEXT))) > 0 OR EXISTS (SELECT 1 FROM {each} je WHERE instr(lower(CAST(je.value AS TEXT)), lower(CAST(? AS TEXT))) > 0))")
            }
            "gt" => {
                params_out.push(to_sql(value));
                format!("({extract} > ?)")
            }
            "gte" => {
                params_out.push(to_sql(value));
                format!("({extract} >= ?)")
            }
            "lt" => {
                params_out.push(to_sql(value));
                format!("({extract} < ?)")
            }
            "lte" => {
                params_out.push(to_sql(value));
                format!("({extract} <= ?)")
            }
            "isEmpty" => format!("({extract} IS NULL OR {extract} = '' OR json_array_length({extract}) = 0)"),
            "isNotEmpty" => format!("(NOT ({extract} IS NULL OR {extract} = '' OR json_array_length({extract}) = 0))"),
            "in" => {
                let arr = value.as_array().ok_or_else(|| ApiError::bad_request("in operator expects an array"))?;
                if arr.is_empty() {
                    "0".to_string()
                } else {
                    let placeholders = arr.iter().map(|_| "?").collect::<Vec<_>>().join(", ");
                    for v in arr {
                        params_out.push(to_sql(v));
                    }
                    for v in arr {
                        params_out.push(to_sql(v));
                    }
                    format!("({extract} IN ({placeholders}) OR EXISTS (SELECT 1 FROM {each} je WHERE je.value IN ({placeholders})))")
                }
            }
            other => return Err(ApiError::bad_request(format!("unsupported filter op: {other}"))),
        };
        Ok(sql)
    }

    pub fn query_records(&self, table_id: &str, spec: &QuerySpec) -> Result<QueryResult, ApiError> {
        self.require_table(table_id)?;
        // Merge view config as defaults when a view is specified.
        let mut effective = spec.clone();
        if let Some(view_id) = &spec.view_id {
            if let Some(view) = self.get_view(view_id)? {
                if view.table_id != table_id {
                    return Err(ApiError::bad_request("view does not belong to table"));
                }
                if effective.filter.is_none() {
                    if let Some(f) = view.config.get("filter") {
                        effective.filter = serde_json::from_value::<Filter>(f.clone()).ok();
                    }
                }
                if effective.sort.is_empty() {
                    if let Some(s) = view.config.get("sort") {
                        effective.sort = serde_json::from_value::<Vec<SortSpec>>(s.clone()).unwrap_or_default();
                    }
                }
                if effective.projection.is_empty() {
                    if let Some(p) = view.config.get("projection") {
                        effective.projection = serde_json::from_value::<Vec<String>>(p.clone()).unwrap_or_default();
                    }
                }
            }
        }

        let limit = effective.limit.unwrap_or(50).clamp(1, 500);
        let mut params_vec: Vec<SqlValue> = vec![SqlValue::Text(table_id.to_string())];
        let mut where_sql = String::from("table_id = ?");
        if let Some(filter) = &effective.filter {
            let frags: Vec<String> = filter
                .conditions
                .iter()
                .map(|c| Self::condition_sql(c, &mut params_vec))
                .collect::<Result<Vec<_>, _>>()?;
            if !frags.is_empty() {
                let joiner = match filter.conjunction {
                    Conjunction::And => " AND ",
                    Conjunction::Or => " OR ",
                };
                where_sql.push_str(&format!(" AND ({})", frags.join(joiner)));
            }
        }

        let sorted = !effective.sort.is_empty();
        if !sorted {
            if let Some(after) = effective.after_id {
                where_sql.push_str(" AND id > ?");
                params_vec.push(SqlValue::Integer(after));
            }
        }

        let order_sql = if sorted {
            let mut parts = Vec::new();
            for s in &effective.sort {
                assert_ident(&s.field_id, "field id")?;
                let dir = if s.direction.eq_ignore_ascii_case("desc") { "DESC" } else { "ASC" };
                parts.push(format!("json_extract(values_json, {}) {dir}", json_path(&s.field_id)));
            }
            parts.push("id ASC".to_string());
            parts.join(", ")
        } else {
            "id ASC".to_string()
        };

        let offset = effective.offset.unwrap_or(0).max(0);
        params_vec.push(SqlValue::Integer(limit));
        params_vec.push(SqlValue::Integer(offset));
        let sql = format!(
            "SELECT id, table_id, values_json, version, created_by, updated_by, created_at, updated_at \
             FROM bitable_records WHERE {where_sql} ORDER BY {order_sql} LIMIT ? OFFSET ?"
        );
        let mut stmt = self.conn.prepare(&sql)?;
        let rows = stmt.query_map(params_from_iter(params_vec.iter()), Self::row_to_record)?;
        let mut records: Vec<Record> = rows.collect::<Result<Vec<_>, _>>()?;

        if !effective.projection.is_empty() {
            for rec in &mut records {
                if let Some(obj) = rec.values.as_object() {
                    let mut projected = serde_json::Map::new();
                    for key in &effective.projection {
                        if let Some(v) = obj.get(key) {
                            projected.insert(key.clone(), v.clone());
                        }
                    }
                    rec.values = Value::Object(projected);
                }
            }
        }

        let next_cursor = if sorted {
            None
        } else {
            let last = records.last().map(|r| r.id);
            if records.len() as i64 == limit {
                last
            } else {
                None
            }
        };
        let total = if effective.include_total {
            Some(self.count_records(table_id)?)
        } else {
            None
        };
        Ok(QueryResult { records, next_cursor, total })
    }

    /* ----------------------------- views ----------------------------- */

    pub fn create_view(&self, table_id: &str, name: &str, view_type: &str, config: Value) -> Result<View, ApiError> {
        self.require_table(table_id)?;
        if !["grid", "kanban", "calendar", "gantt", "form"].contains(&view_type) {
            return Err(ApiError::bad_request(format!("unknown view type: {view_type}")));
        }
        let order: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(order_index), -1) + 1 FROM bitable_views WHERE table_id = ?1",
            [table_id],
            |r| r.get(0),
        )?;
        let v = View {
            id: new_id("viw"),
            table_id: table_id.to_string(),
            name: name.trim().to_string(),
            view_type: view_type.to_string(),
            config,
            order_index: order,
        };
        self.conn.execute(
            "INSERT INTO bitable_views(id, table_id, name, view_type, config, order_index) VALUES (?1, ?2, ?3, ?4, ?5, ?6)",
            params![v.id, v.table_id, v.name, v.view_type, v.config.to_string(), v.order_index],
        )?;
        Ok(v)
    }

    fn row_to_view(r: &Row) -> rusqlite::Result<View> {
        let cfg: String = r.get(4)?;
        Ok(View {
            id: r.get(0)?,
            table_id: r.get(1)?,
            name: r.get(2)?,
            view_type: r.get(3)?,
            config: serde_json::from_str(&cfg).unwrap_or_else(|_| json!({})),
            order_index: r.get(5)?,
        })
    }

    pub fn list_views(&self, table_id: &str) -> Result<Vec<View>, ApiError> {
        let mut stmt = self.conn.prepare(
            "SELECT id, table_id, name, view_type, config, order_index FROM bitable_views WHERE table_id = ?1 ORDER BY order_index, id",
        )?;
        let rows = stmt.query_map([table_id], Self::row_to_view)?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn get_view(&self, view_id: &str) -> Result<Option<View>, ApiError> {
        Ok(self
            .conn
            .query_row(
                "SELECT id, table_id, name, view_type, config, order_index FROM bitable_views WHERE id = ?1",
                [view_id],
                Self::row_to_view,
            )
            .optional()?)
    }

    pub fn update_view(&self, view_id: &str, name: Option<&str>, config: Option<Value>) -> Result<View, ApiError> {
        let v = self.get_view(view_id)?.ok_or_else(|| ApiError::not_found(format!("view {view_id} not found")))?;
        let name = name.map(|s| s.trim().to_string()).filter(|s| !s.is_empty()).unwrap_or(v.name.clone());
        let config = config.unwrap_or(v.config.clone());
        self.conn.execute(
            "UPDATE bitable_views SET name = ?1, config = ?2 WHERE id = ?3",
            params![name, config.to_string(), view_id],
        )?;
        Ok(self.get_view(view_id)?.unwrap_or(v))
    }

    pub fn delete_view(&self, view_id: &str) -> Result<(), ApiError> {
        let changed = self.conn.execute("DELETE FROM bitable_views WHERE id = ?1", [view_id])?;
        if changed == 0 {
            return Err(ApiError::not_found(format!("view {view_id} not found")));
        }
        Ok(())
    }

    /* --------------------------- comments / revisions --------------------------- */

    pub fn add_comment(&self, record_id: i64, author: Option<&str>, body: &str) -> Result<Comment, ApiError> {
        if self.get_record(record_id)?.is_none() {
            return Err(ApiError::not_found(format!("record {record_id} not found")));
        }
        let c = Comment { id: new_id("cmt"), record_id, author: author.map(|s| s.to_string()), body: body.to_string(), created_at: now_ms() };
        self.conn.execute(
            "INSERT INTO bitable_comments(id, record_id, author, body, created_at) VALUES (?1, ?2, ?3, ?4, ?5)",
            params![c.id, c.record_id, c.author, c.body, c.created_at],
        )?;
        Ok(c)
    }

    pub fn list_comments(&self, record_id: i64) -> Result<Vec<Comment>, ApiError> {
        let mut stmt = self.conn.prepare("SELECT id, record_id, author, body, created_at FROM bitable_comments WHERE record_id = ?1 ORDER BY created_at, id")?;
        let rows = stmt.query_map([record_id], |r| {
            Ok(Comment { id: r.get(0)?, record_id: r.get(1)?, author: r.get(2)?, body: r.get(3)?, created_at: r.get(4)? })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    pub fn list_revisions(&self, record_id: i64) -> Result<Vec<Revision>, ApiError> {
        let mut stmt = self.conn.prepare("SELECT id, record_id, version, snapshot, author, created_at FROM bitable_revisions WHERE record_id = ?1 ORDER BY version")?;
        let rows = stmt.query_map([record_id], |r| {
            let snap: String = r.get(3)?;
            Ok(Revision {
                id: r.get(0)?,
                record_id: r.get(1)?,
                version: r.get(2)?,
                snapshot: serde_json::from_str(&snap).unwrap_or_else(|_| json!({})),
                author: r.get(4)?,
                created_at: r.get(5)?,
            })
        })?;
        Ok(rows.collect::<Result<Vec<_>, _>>()?)
    }

    /* ----------------------------- CSV ----------------------------- */

    pub fn export_csv(&self, table_id: &str) -> Result<String, ApiError> {
        let fields = self.list_fields(table_id)?;
        let mut stmt = self.conn.prepare("SELECT id, table_id, values_json, version, created_by, updated_by, created_at, updated_at FROM bitable_records WHERE table_id = ?1 ORDER BY id")?;
        let records: Vec<Record> = stmt.query_map([table_id], Self::row_to_record)?.collect::<Result<Vec<_>, _>>()?;
        let mut out = String::new();
        out.push_str(&fields.iter().map(|f| csv_escape(&f.name)).collect::<Vec<_>>().join(","));
        out.push('\n');
        for rec in records {
            let cells: Vec<String> = fields
                .iter()
                .map(|f| {
                    let v = rec.values.get(&f.id).cloned().unwrap_or(Value::Null);
                    match v {
                        Value::Null => String::new(),
                        Value::String(s) => s,
                        other => other.to_string(),
                    }
                })
                .map(|s| csv_escape(&s))
                .collect();
            out.push_str(&cells.join(","));
            out.push('\n');
        }
        Ok(out)
    }

    pub fn import_csv(&self, table_id: &str, csv: &str, author: Option<&str>) -> Result<usize, ApiError> {
        self.require_table(table_id)?;
        let mut lines = csv.lines().filter(|l| !l.trim().is_empty());
        let header = lines.next().ok_or_else(|| ApiError::bad_request("csv has no header"))?;
        let names = parse_csv_line(header);
        let mut fields = self.list_fields(table_id)?;
        for name in &names {
            if !fields.iter().any(|f| f.name == *name) {
                fields.push(self.create_field(table_id, name, "text", json!({}))?);
            }
        }
        let by_name: std::collections::HashMap<&str, &Field> = fields.iter().map(|f| (f.name.as_str(), f)).collect();
        let tx = self.conn.unchecked_transaction()?;
        drop(tx); // validation/inserts go through create_record (own statements)
        let mut count = 0;
        for line in lines {
            let cells = parse_csv_line(line);
            let mut obj = serde_json::Map::new();
            for (i, name) in names.iter().enumerate() {
                if let Some(f) = by_name.get(name.as_str()) {
                    let raw = cells.get(i).cloned().unwrap_or_default();
                    if raw.is_empty() {
                        continue;
                    }
                    let value = match f.field_type.as_str() {
                        "number" | "currency" | "percent" | "rating" | "progress" => raw.parse::<f64>().map(|n| json!(n)).unwrap_or(Value::String(raw.clone())),
                        "checkbox" => json!(raw.eq_ignore_ascii_case("true") || raw == "1"),
                        _ => Value::String(raw.clone()),
                    };
                    obj.insert(f.id.clone(), value);
                }
            }
            self.create_record(table_id, &Value::Object(obj), author)?;
            count += 1;
        }
        Ok(count)
    }
}

fn validate_field_value(field: &Field, value: &Value) -> Result<(), ApiError> {
    if value.is_null() {
        return Ok(());
    }
    let ok = match field.field_type.as_str() {
        "number" | "currency" | "percent" | "rating" | "progress" => value.is_number(),
        "checkbox" => value.is_boolean() || value.is_number(),
        "multi_select" | "attachment" | "link" | "location" | "json" => value.is_array() || value.is_object() || value.is_string(),
        "single_select" | "text" | "long_text" | "date" | "datetime" | "user" | "phone" | "email" | "url" | "created_time" | "updated_time" | "created_by" | "updated_by" => {
            value.is_string() || value.is_number() || value.is_object()
        }
        _ => true,
    };
    if !ok {
        return Err(ApiError::bad_request(format!(
            "field {} ({}) rejects value {value}",
            field.name, field.field_type
        )));
    }
    Ok(())
}

fn csv_escape(input: &str) -> String {
    if input.contains(',') || input.contains('"') || input.contains('\n') || input.contains('\r') {
        format!("\"{}\"", input.replace('"', "\"\""))
    } else {
        input.to_string()
    }
}

fn parse_csv_line(line: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut in_quotes = false;
    let mut chars = line.chars().peekable();
    while let Some(c) = chars.next() {
        match c {
            '"' => {
                if in_quotes && chars.peek() == Some(&'"') {
                    cur.push('"');
                    chars.next();
                } else {
                    in_quotes = !in_quotes;
                }
            }
            ',' if !in_quotes => {
                out.push(std::mem::take(&mut cur));
            }
            other => cur.push(other),
        }
    }
    out.push(cur);
    out
}
