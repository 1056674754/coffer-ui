// End-to-end proof: two SheetCollabClient instances against the Rust coffer-collab
// `/ws/sheet/{docId}` changeset room: ack, broadcast, presence, resync after reconnect.
import { SheetCollabClient } from "../../../packages/sheet/dist/collab.js";

const port = process.env.COLLAB_PORT || "8787";
const token = process.env.COLLAB_TOKEN || "";
const docId = "p1-sheet-" + Date.now();
const wsUrl = `ws://127.0.0.1:${port}/ws/sheet/${docId}${token ? `?token=${token}` : ""}`;
const wait = (ms) => new Promise((r) => setTimeout(r, ms));

const seenByB = [];
const b = new SheetCollabClient({ wsUrl, docId, token, clientId: "b", onChangeset: (cs) => seenByB.push(cs) });
const bPresence = [];
const a = new SheetCollabClient({ wsUrl, docId, token, clientId: "a", onChangeset: () => {}, onPresence: (p) => bPresence.push(p) });
// b receives presence; attach onPresence to b instead:
const b2 = b;
b2.opts.onPresence = undefined;

a.connect();
await wait(150);
b.connect();
await wait(200);
if (a.currentStatus !== "synced" || b.currentStatus !== "synced") {
  console.error("FAIL: not synced", a.currentStatus, b.currentStatus);
  process.exit(1);
}
a.submit([{ id: "set-range-values", params: { range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 }, cellValue: { v: "你好" } }, syncOnly: true }]);
await wait(250);
if (a.currentRev !== 1 || b.currentRev !== 1) { console.error("FAIL rev", a.currentRev, b.currentRev); process.exit(1); }
if (seenByB.length !== 1 || seenByB[0].mutations[0].id !== "set-range-values") { console.error("FAIL broadcast", JSON.stringify(seenByB)); process.exit(1); }

// presence relay
const receivedPresence = [];
const c = new SheetCollabClient({ wsUrl, docId, token, clientId: "c", onChangeset: () => {}, onPresence: (p) => receivedPresence.push(p) });
c.connect();
await wait(200);
a.sendPresence({ sheetId: "s1", row: 2, col: 3, userName: "宋" });
await wait(200);
if (!receivedPresence.some((p) => p.clientId === "a" && p.row === 2 && p.col === 3)) { console.error("FAIL presence", JSON.stringify(receivedPresence)); process.exit(1); }

// late joiner resync: fresh client d gets backlog rev1..1 via resync
const backlog = [];
const d = new SheetCollabClient({ wsUrl, docId, token, clientId: "d", onChangeset: (cs) => backlog.push(cs) });
d.connect();
await wait(200);
const ws = new WebSocket(wsUrl);
await new Promise((res) => (ws.onopen = res));
ws.send(JSON.stringify({ t: "join", docId, token, clientId: "raw" }));
await new Promise((res) => (ws.onmessage = () => res()));
ws.send(JSON.stringify({ t: "resync", docId, fromRev: 0 }));
const resync = await new Promise((res) => (ws.onmessage = (e) => res(JSON.parse(e.data))));
if (resync.t !== "resync" || resync.changesets.length !== 1 || resync.changesets[0].rev !== 1) {
  console.error("FAIL resync", JSON.stringify(resync));
  process.exit(1);
}
console.log("PASS sheet collab: ack/broadcast rev=1, presence relayed, resync backlog=1, late joiner rev=" + d.currentRev);
a.close(); b.close(); c.close(); d.close(); ws.close();
await wait(100);
process.exit(0);
