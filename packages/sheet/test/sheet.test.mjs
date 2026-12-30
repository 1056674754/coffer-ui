import assert from "node:assert/strict";
import { test } from "node:test";

import { SheetCollabClient } from "../dist/collab.js";

class FakeSocket {
  static instances = [];
  readyState = 0;
  sent = [];
  onopen = null;
  onmessage = null;
  onclose = null;
  onerror = null;
  constructor(url) {
    this.url = url;
    FakeSocket.instances.push(this);
  }
  send(data) { this.sent.push(JSON.parse(data)); }
  close() { this.readyState = 3; this.onclose?.(); }
  open() { this.readyState = 1; this.onopen?.(); }
  emit(msg) { this.onmessage?.({ data: JSON.stringify(msg) }); }
  drop() { this.readyState = 3; this.onclose?.(); }
}

test("sheet collab client joins, queues while syncing, ack advances rev, remote cs delivered", () => {
  FakeSocket.instances = [];
  const statuses = [];
  const remote = [];
  const client = new SheetCollabClient({
    wsUrl: "ws://x/ws/sheet/doc1",
    docId: "doc1",
    token: "t",
    WebSocketImpl: FakeSocket,
    reconnect: false,
    onStatus: (s) => statuses.push(s),
    onChangeset: (cs) => remote.push(cs),
  });
  client.connect();
  const ws = FakeSocket.instances[0];
  ws.open();
  assert.equal(ws.sent[0].t, "join");
  assert.equal(ws.sent[0].token, "t");

  // Before welcome: queued
  client.submit([{ id: "set-range-values", params: { a: 1 } }]);
  assert.equal(ws.sent.length, 1);

  ws.emit({ t: "welcome", rev: 4 });
  assert.equal(client.currentStatus, "synced");
  assert.equal(client.currentRev, 4);
  assert.equal(ws.sent.length, 2);
  assert.equal(ws.sent[1].baseRev, 4);

  const reqId = ws.sent[1].reqId;
  ws.emit({ t: "ack", reqId, rev: 5 });
  assert.equal(client.currentRev, 5);

  ws.emit({ t: "cs", changeset: { rev: 6, baseRev: 5, mutations: [{ id: "set-cell", params: {} }], clientId: "other" } });
  assert.equal(client.currentRev, 6);
  assert.equal(remote.length, 1);
  assert.equal(remote[0].rev, 6);

  ws.emit({ t: "rej", reqId: "x", rev: 6, reason: "stale" });
  assert.equal(ws.sent.at(-1).t, "resync");
  assert.equal(ws.sent.at(-1).fromRev, 6);

  ws.emit({ t: "resync", changesets: [{ rev: 7, baseRev: 6, mutations: [], clientId: "o" }] });
  assert.equal(client.currentRev, 7);
});
