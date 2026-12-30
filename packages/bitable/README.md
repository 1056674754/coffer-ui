# @coffer-ui/bitable

Multi-dimensional table grid (`<BitableGrid>`), fetch-based `BitableClient`, and live WebSocket updates. Pairs with the Rust backend in `crates/bitable`.

## Exports

- `BitableGrid` — props `{ client, tableId, userName?, live?: { wsUrl, token? }, pageSize?, className? }`; renders columns from field definitions, cell editing with optimistic concurrency (record `version`), add-record, keyset "load more" window (`nextCursor`), live record events from `/ws/bitable/{tableId}` (the grid appends `tableId` to `live.wsUrl`).
- `BitableClient` — `listTables/createTable/getTable/createField/createRecord/updateRecord/deleteRecord/queryRecords/createView` (plus CSV export/import and comments/revisions endpoints on the Rust side).
- `FIELD_TYPES` — 28 field type ids (text, long_text, number, currency, percent, single_select, multi_select, date, datetime, checkbox, user, phone, ...).

## Usage

```tsx
import { BitableClient, BitableGrid } from "@coffer-ui/bitable";
import "@coffer-ui/bitable/styles.css";

const client = new BitableClient({ baseUrl: "/api/bitable" });
<BitableGrid client={client} tableId={tableId} live={{ wsUrl: `${wsOrigin}/ws/bitable` }} />
```
