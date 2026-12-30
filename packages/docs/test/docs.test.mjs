import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { test } from "node:test";

const dist = new URL("../dist/", import.meta.url);

test("docs package builds editor entry and stylesheet", () => {
  assert.ok(existsSync(new URL("index.js", dist)));
  assert.ok(existsSync(new URL("index.d.ts", dist)));
  assert.ok(existsSync(new URL("../src/styles/docs.css", import.meta.url)));
});

test("embed node types are stable", async () => {
  const mod = await import("../dist/editor/embedTypes.js");
  assert.equal(mod.DOCS_BITABLE_EMBED_TYPE, "docs-bitable-embed");
  assert.equal(mod.DOCS_SHEET_EMBED_TYPE, "docs-sheet-embed");
  assert.equal(mod.DOCS_SLIDES_EMBED_TYPE, "docs-slides-embed");
});

test("plain-text parser round-trips paragraphs", async () => {
  const mod = await import("../dist/editor/docsPlainText.js");
  const nodes = mod.parseDocsPlainText("第一行\n\n第二行");
  assert.equal(Array.isArray(nodes), true);
  assert.equal(nodes.length, 2);
});



test("slash menu exposes 57 items (13 insertable + 44 upcoming disabled)", async () => {
  const { readFileSync } = await import("node:fs");
  const src = readFileSync(new URL("../src/editor/DocsSlashMenu.tsx", import.meta.url), "utf8");
  const from = src.indexOf("export const SLASH_ITEMS");
  const mid = src.indexOf("export const UPCOMING_ITEMS");
  const end = src.indexOf("type CaretRect");
  assert.ok(from > 0 && mid > from && end > mid);
  const live = src.slice(from, mid);
  const upcoming = src.slice(mid, end);
  const ids = (block) => [...block.matchAll(/\{\s*id:\s*"([^"]+)"/g)].map((m) => m[1]);
  const liveIds = ids(live);
  const upcomingIds = ids(upcoming);
  assert.equal(liveIds.length, 13);
  assert.equal(upcomingIds.length, 44);
  assert.equal(liveIds.length + upcomingIds.length, 57);
  assert.equal(new Set([...liveIds, ...upcomingIds]).size, 57);
  assert.equal((upcoming.match(/disabled: true/g) ?? []).length, 44);
  assert.equal((live.match(/disabled: true/g) ?? []).length, 0);
  assert.ok(src.includes('const all = [...SLASH_ITEMS, ...UPCOMING_ITEMS];'));
  assert.ok(src.includes('item.disabled'));
  assert.ok(src.includes("即将支持"));
});

test("DocsWorkspace is built and exported from the package entry", async () => {
  const { existsSync, readFileSync } = await import("node:fs");
  assert.ok(existsSync(new URL("editor/DocsWorkspaceShell.js", dist)));
  assert.ok(existsSync(new URL("editor/DocsWorkspaceShell.d.ts", dist)));
  const dts = readFileSync(new URL("index.d.ts", dist), "utf8");
  assert.ok(dts.includes("DocsWorkspace"));
  const js = readFileSync(new URL("editor/DocsWorkspaceShell.js", dist), "utf8");
  assert.ok(js.includes("docs-workspace"));
  assert.ok(js.includes("docs-navigator"));
  assert.ok(js.includes("DocsPlateEditor"));
  const css = readFileSync(new URL("../src/styles/docs.css", import.meta.url), "utf8");
  assert.ok(css.includes(".docs-list-item__open"));
  assert.ok(css.includes(".docs-slash-menu__item--disabled"));
});
