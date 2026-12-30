# Coffer content island (integration example)

The React "island" that Coffer embeds in the project 「文档」 tab. It mounts a complete content center (content tree + 「+ 新建」 menu + docs/sheets/slides/bitable panes) against Coffer's REST and WebSocket APIs, and doubles as the reference integration for every `@coffer-ui/*` package.

## Build

```bash
# from coffer-ui root (workspace install first)
node node_modules/.pnpm/@esbuild+darwin-arm64@*/node_modules/@esbuild/darwin-arm64/bin/esbuild \
  src/main.tsx --bundle --format=iife --global-name=CofferUI --jsx=automatic \
  --loader:.css=css --outdir=dist --minify
```

Outputs `dist/main.js` (IIFE, exposes `window.CofferUI`) and `dist/main.css`. Coffer copies them to `server/web/coffer-ui/island.{js,css}` and embeds them via `include_str!`.

## API

```ts
window.CofferUI.mountContentWorkspace(root, { projectId, archived, userName });
window.CofferUI.unmountContentWorkspace(root);
```

Host endpoints used: `GET /api/content/config` (`docsPort`), `GET|POST /api/projects/{pid}/content`, `PATCH|DELETE /api/projects/{pid}/content/{id}`, `GET|PUT .../text`, `GET|PUT .../blob`, `/api/bitable/*`, and WebSockets `/ws/sheet/{room}`, `/ws/yjs/{room}`, `/ws/bitable/{tableId}`, plus the Hocuspocus docs port.

## Verified in Coffer (headless Chrome)

- Docs: Plate editor mounts, status `已同步 · 协同 connected`, typing in page A appears live in page B, plaintext persisted via `PUT /text`.
- Bitable: grid renders 3 fields, 「＋ 添加记录」 creates a row live over `/ws/bitable`.
- Sheet: Univer canvas mounts and joins `/ws/sheet/{room}` (`协同已连接`).
- Slides: pane mounts; shows upload gate (`选择 .pptx 文件`) for empty slides nodes.
