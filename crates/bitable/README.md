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

## Test & benchmark

```bash
cargo test
cargo run --release --example bench_window -- 10000000
```

`bench_window` bulk-inserts 10M rows (~1.9 GB SQLite file) and compares deep-page strategies. Measured on the dev Mac (2026-12-30):

- insert 10,000,000 rows in 13.7 s (727k rows/s)
- first page (limit 50): 0.10 ms
- deep keyset page (`afterId=9,999,950`, limit 50): avg 0.04 ms
- deep `OFFSET 9,999,950` page (control): 206.1 ms
- `count_records`: 179.4 ms

So the 10M-row window is served by the keyset cursor (`afterId` / `nextCursor`) in sub-millisecond time; `OFFSET` is kept only for small offsets.
