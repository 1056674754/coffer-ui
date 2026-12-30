# @coffer-ui/sheet

Univer-based spreadsheet editor (`<XlsxEditor>`) that works on `.xlsx` bytes (parsed/written with SheetJS `@e965/xlsx`), plus a JSON-changeset collaboration client (`SheetCollabClient`).

## Exports

- `XlsxEditor` — props `{ initialBytes: Uint8Array | null, onSave: (bytes: ArrayBuffer) => Promise<void>, onReady?: (handle: { toXlsxBytes: () => Promise<ArrayBuffer> }) => void, className? }`. Univer is loaded dynamically inside the package.
- `SheetCollabClient` — connects to `/ws/sheet/{room}`: `join`, `welcome`, `cs` (changesets with `baseRev` -> server assigns `rev`), `ack`, broadcast `cs`, `presence`, `resync`. Exposes `status`, `rev`, `presence`, `onChangeset`, `onStatus`, `onPresence`, `destroy()`.

## Usage

```tsx
import { XlsxEditor, SheetCollabClient } from "@coffer-ui/sheet";
import "@coffer-ui/sheet/styles.css";

<XlsxEditor initialBytes={bytes} onSave={(buf) => putBlob(buf)} onReady={(h) => setHandle(h)} />
```

## Collaboration notes

- Server side: `coffer-collab` crate `sheet` module (`/ws/sheet/{doc_id}`), JSON changesets stored append-only in SQLite (`sheet_changesets`), server reassigns `rev` when a client sends a stale `baseRev`.
- The island wires `SheetCollabClient` presence/rev and attempts best-effort Univer mutation replay (`executeCommand`); full Univer `onMutationExecutedForCollab` / `fromCollab` adapter is not yet merged into `XlsxEditor`. Sheet renders and connects to the room in Coffer; cross-client cell-level replay is the remaining P3 gap.
