import assert from "node:assert/strict";
import { test } from "node:test";

import { buildSlidesCollaboration, mapCollabRole } from "../dist/collab.js";

test("collab role maps to viewer roles", () => {
  assert.equal(mapCollabRole("owner"), "owner");
  assert.equal(mapCollabRole("viewer"), "viewer");
  assert.equal(mapCollabRole("editor"), "collaborator");
  assert.equal(mapCollabRole(undefined), "collaborator");
});

test("buildSlidesCollaboration strips token query from serverUrl and forwards token", async () => {
  const saved = [];
  const collab = buildSlidesCollaboration(
    { wsUrl: "wss://coffer.example/ws/yjs/room-1?token=abc", roomId: "room-1", token: "abc", role: "owner" },
    { userName: "宋", userColor: "#4d80ff", onWriteBack: (bytes) => { saved.push(bytes); } },
  );
  assert.equal(collab.serverUrl, "wss://coffer.example/ws/yjs/room-1");
  assert.equal(collab.roomId, "room-1");
  assert.equal(collab.authToken, "abc");
  assert.equal(collab.role, "owner");
  assert.equal(collab.transport, "websocket");
  collab.onWriteBack(new Uint8Array([1, 2, 3]));
  assert.equal(saved.length, 1);
});
