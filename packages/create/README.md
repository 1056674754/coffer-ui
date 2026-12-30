# @coffer-ui/create

Feishu-style 「+ 新建」 menu and inline-creation helper, decoupled from eduhub's `buildKbNewMenuItems`.

## Exports

- `CreateMenu` — props `{ host: CreateHost, parentId?, onCreated?, label?, className? }`; renders the trigger and menu, calls `host.createNode(kind, { parentId })`, then inline-renames via `host.renameNode` and optionally runs `host.templates`.
- `useInlineCreate` — headless state helper for inline naming flows.
- `CreateHost` contract lives in `@coffer-ui/core`.

## Usage

```tsx
import { CreateMenu } from "@coffer-ui/create";
import "@coffer-ui/create/styles.css";

<CreateMenu
  host={{
    createNode: (kind, opts) => api("/api/projects/1/content", { kind, parentId: opts?.parentId }),
    renameNode: (id, title) => api(`/api/projects/1/content/${id}`, { title }),
  }}
/>
```
