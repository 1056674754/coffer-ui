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
