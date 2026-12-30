import assert from "node:assert/strict";
import { test } from "node:test";

import { buildCreateMenuSections, defaultCreateLabels, flattenCreateMenu } from "../dist/menu.js";

function fakeHost() {
  const calls = [];
  return {
    calls,
    createNode: async (kind, input) => { calls.push({ kind, input }); return { id: "n1", defaultTitle: "未命名文档" }; },
    renameNode: async (id, title) => { calls.push({ rename: id, title }); },
    uploadFile: async () => ({ id: "n2" }),
    addLink: async (url) => { calls.push({ link: url }); return { id: "n3" }; },
  };
}

test("menu has feishu-parity sections and labels", () => {
  const sections = buildCreateMenuSections(fakeHost());
  assert.deepEqual(sections.map((s) => s.id), ["create", "import", "soon"]);
  assert.deepEqual(flattenCreateMenu(sections).map((i) => i.label), defaultCreateLabels());
  const soon = sections[2].items;
  assert.ok(soon.every((i) => i.status === "soon" && i.soonHint === "即将上线"));
});

test("selecting a create item calls host.createNode with kind and parent", async () => {
  const host = fakeHost();
  const sections = buildCreateMenuSections(host, "parent-1");
  const doc = sections[0].items.find((i) => i.id === "new-doc");
  await doc.onSelect();
  assert.deepEqual(host.calls[0], { kind: "doc", input: { parentId: "parent-1" } });
});

test("upload/link degrade to soon when host lacks capability", () => {
  const bare = { createNode: async () => ({ id: "x", defaultTitle: "" }), renameNode: async () => {} };
  const sections = buildCreateMenuSections(bare);
  const importItems = sections[1].items;
  assert.ok(importItems.every((i) => i.status === "soon"));
});
