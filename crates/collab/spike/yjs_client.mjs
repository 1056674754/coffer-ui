// End-to-end proof: two y-websocket clients (the provider @coffer-ui/slides uses)
// sync a Y.Text through the Rust coffer-collab `/ws/yjs/{room}` endpoint.
import * as Y from "yjs";
import { WebsocketProvider } from "y-websocket";

const port = process.env.COLLAB_PORT || "8787";
const room = "p1-slides-room-" + Date.now();
const url = `ws://127.0.0.1:${port}/ws/yjs`;
const docA = new Y.Doc();
const docB = new Y.Doc();
const opts = process.env.COLLAB_TOKEN ? { params: { token: process.env.COLLAB_TOKEN } } : {};
const a = new WebsocketProvider(url, room, docA, opts);
const b = new WebsocketProvider(url, room, docB, opts);

const wait = (ms) => new Promise((r) => setTimeout(r, ms));
await Promise.all([
  new Promise((res) => a.on("sync", (s) => s && res())),
  new Promise((res) => b.on("sync", (s) => s && res())),
]);
docA.getText("deck").insert(0, "幻灯片协同 A→B");
await wait(300);
const seenByB = docB.getText("deck").toString();
if (seenByB !== "幻灯片协同 A→B") {
  console.error("FAIL: B saw", JSON.stringify(seenByB));
  process.exit(1);
}
docB.getText("deck").insert(8, " ✓");
await wait(300);
const seenByA = docA.getText("deck").toString();
if (seenByA !== "幻灯片协同 A→ ✓B") {
  console.error("FAIL: A saw", JSON.stringify(seenByA));
  process.exit(1);
}
console.log("PASS y-websocket sync A<->B:", seenByA, "| awareness clients:", [...(a.awareness.getStates().keys())].length >= 1);
a.destroy();
b.destroy();
await wait(2600);
process.exit(0);
