import assert from "node:assert/strict";
import { test } from "node:test";

import * as XLSX from "@e965/xlsx";
import { SheetCollabClient } from "../dist/collab.js";
import { snapshotToXlsxBytes, workbookToSnapshot } from "../dist/workbookSnapshot.js";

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

/** welcome / cs / resync 的回放走串行异步队列，断言前等一轮宏任务让队列跑完 */
const flushCollabQueue = () => new Promise((resolve) => setTimeout(resolve, 0));

test("sheet collab client joins, queues while syncing, ack advances rev, remote cs delivered", async () => {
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
  await flushCollabQueue();
  assert.equal(client.currentStatus, "synced");
  assert.equal(client.currentRev, 4);
  assert.equal(ws.sent.length, 2);
  assert.equal(ws.sent[1].baseRev, 4);

  const reqId = ws.sent[1].reqId;
  ws.emit({ t: "ack", reqId, rev: 5 });
  assert.equal(client.currentRev, 5);

  ws.emit({ t: "cs", changeset: { rev: 6, baseRev: 5, mutations: [{ id: "set-cell", params: {} }], clientId: "other" } });
  await flushCollabQueue();
  assert.equal(client.currentRev, 6);
  assert.equal(remote.length, 1);
  assert.equal(remote[0].rev, 6);

  ws.emit({ t: "rej", reqId: "x", rev: 6, reason: "stale" });
  assert.equal(ws.sent.at(-1).t, "resync");
  assert.equal(ws.sent.at(-1).fromRev, 6);

  ws.emit({ t: "resync", changesets: [{ rev: 7, baseRev: 6, mutations: [], clientId: "o" }] });
  await flushCollabQueue();
  assert.equal(client.currentRev, 7);
});

test("formula cells survive snapshot → xlsx → snapshot roundtrip with cached values", async () => {
  const source = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([[2, 3, null]]);
  ws.C1 = { t: "n", f: "A1+B1", v: 5 };
  XLSX.utils.book_append_sheet(source, ws, "Sheet1");

  const first = workbookToSnapshot(source);
  assert.deepEqual(first.sheets["sheet-0"].cellData[0][2], { f: "=A1+B1", t: 2, v: 5 });

  const bytes = await snapshotToXlsxBytes(first);
  const second = workbookToSnapshot(XLSX.read(Buffer.from(bytes), { type: "buffer" }));
  assert.deepEqual(second.sheets["sheet-0"].cellData[0][2], { f: "=A1+B1", t: 2, v: 5 });
});

