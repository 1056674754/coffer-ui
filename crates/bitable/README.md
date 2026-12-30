# coffer-bitable (Rust)

axum + rusqlite backend for `@coffer-ui/bitable`. MIT licensed.

## Routes

Mounted under `/api/bitable` (REST) and `/ws/bitable/{table_id}` (live events):

- `GET /health`
- `GET|POST /tables`, `GET|PATCH|DELETE /tables/{id}`
- `GET|POST /tables/{id}/fields`, `PATCH|DELETE /fields/{id}`
- `GET|POST /tables/{id}/records`, `POST /tables/{id}/records/query`, `POST /tables/{id}/records/bulk`
- `GET|PATCH|DELETE /records/{id}`
- `GET|POST /records/{id}/comments`, `GET /records/{id}/revisions`
- `GET|POST /tables/{id}/views`, `PATCH|DELETE /views/{id}`
- `GET /tables/{id}/export.csv`, `POST /tables/{id}/import.csv`
- `WS /ws/bitable/{table_id}` — record created/updated/deleted events.

## Storage

SQLite tables `bitable_tables`, `bitable_fields`, `bitable_records` (indexed `(table_id, id)` for keyset pagination), `bitable_views`, `bitable_comments`, `bitable_revisions`. Record updates carry a `version` column checked optimistically.

## Test

```bash
cargo test
```
