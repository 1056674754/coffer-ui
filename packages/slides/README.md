# @coffer-ui/slides

pptx viewer/editor wrapper with built-in Yjs real-time collaboration, extracted from eduhub `KbSlidesPane` / `PptCanvasEditorBody` and vendored as `vendor/pptx-react-viewer-3.0.5-suis.7.tgz` (a patched fork of pptx-viewer 3.0.5; upstream Apache-2.0, see `/NOTICE`).

## Exports

- `SlidesEditor` — loads `.pptx` bytes through a host adapter (`loadBytes` / `saveBytes` / `collab`), renders slides, edits text and shapes, writes back owner changes (debounced) and joins a Yjs room via `y-websocket` (`buildSlidesCollaboration`).
- `buildSlidesCollaboration` — maps `{ wsUrl, roomId, token?, role? }` to the viewer's `collaboration` option (`serverUrl` + room `/roomId`).

## Usage

```tsx
import { SlidesEditor } from "@coffer-ui/slides";
import "@coffer-ui/slides/styles.css";

<SlidesEditor
  assetId={String(item.id)}
  userName={me.name}
  host={{
    loadBytes: (id) => fetch(`/api/projects/${pid}/content/${id}/blob`).then((r) => r.arrayBuffer()),
    saveBytes: (id, bytes) => fetch(`/api/projects/${pid}/content/${id}/blob`, { method: "PUT", body: bytes }),
    collab: (id) => ({ wsUrl: `${wsOrigin}/ws/yjs`, roomId: room }),
  }}
/>;
```

Requires React ≥ 18.3. `pptx-react-viewer` brings peer dependencies (`ai`, `@ai-sdk/react`, `framer-motion`, `i18next`, `react-i18next`, `lucide-react`, `react-icons`, `jspdf`, `jszip`, `fast-xml-parser`); hosts that bundle with Vite/esbuild must install them (see `examples/coffer-content-island`).

## Known gaps

- Browser E2E with a real `.pptx` upload is still manual; pane mount and the empty-upload gate are verified in Coffer.
- Upstreaming the fork patches (`PATCHES.md` in the fork repo) is a P7 deferred item.
