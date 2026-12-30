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
- `GET|POST /tables/{table_id}/hooks`, `PATCH|DELETE /hooks/{hook_id}`
- `GET /hooks/{hook_id}/deliveries`, `POST /deliveries/{delivery_id}/ack`
- `WS /ws/bitable/{table_id}` — record created/updated/deleted events, plus `hook.fired` events.

## Storage

SQLite tables `bitable_tables`, `bitable_fields`, `bitable_records` (indexed `(table_id, id)` for keyset pagination), `bitable_views`, `bitable_comments`, `bitable_revisions`, `bitable_hooks`, `bitable_hook_deliveries`. Record updates carry a `version` column checked optimistically.

## Computed fields (P7)

`formula`, `lookup` and `rollup` fields are evaluated on read (create / update / get / query / bulk / export) by `src/formula.rs` + `db.rs`; derived values are never persisted into record `values`.

- `formula` — `options.formula`, e.g. `{单价} * {数量}`, `IF({完成} = 1, "done", "todo")`. Zero-dependency evaluator supporting `{field name}` / `{field id}` references, `+ - * / %`, `&` concat, comparisons, `AND/OR/NOT`, `SUM/AVG/MIN/MAX/COUNT/ROUND/ABS/IF/CONCAT/LEN/UPPER/LOWER/COALESCE/TODAY`. Evaluation errors yield `null`.
- `lookup` — `options: { linkFieldId, targetFieldId, single?: bool }`; pulls `targetFieldId` from rows referenced by the link field (`single` unwraps one value, otherwise returns an array).
- `rollup` — `options: { linkFieldId, targetFieldId, aggregation }` with `sum | avg | min | max | count | countAll | concat | values` over linked rows.

Writes to computed fields are ignored/stripped during validation.

## Hooks / automations (P7)

- `POST /tables/{table_id}/hooks` `{ event, kind: "webhook" | "ws", url?, enabled?, headers? }` — `event` matches a record event (`record.created`, `record.updated`, `record.deleted`) or `*`.
- On matching events `dispatch_hooks` delivers synchronously: `ws` hooks are immediately marked `delivered` and additionally broadcast on the table WS as `hook.fired` with `{hook, delivery, event, data}`; `webhook` hooks are queued (`queued`) in `bitable_hook_deliveries` for an external worker, with payload `{event, tableId, data}`.
- `GET /hooks/{hook_id}/deliveries` lists deliveries; `POST /deliveries/{delivery_id}/ack` marks one acknowledged.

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
