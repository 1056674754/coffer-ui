import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";

const url = process.env.HP_URL || "ws://127.0.0.1:8088";
const name = "spike-doc-" + Date.now();

const docA = new Y.Doc();
const docB = new Y.Doc();

function makeProvider(doc) {
  return new HocuspocusProvider({ url, name, document: doc, WebSocketPolyfill: WebSocket });
}
const a = makeProvider(docA);
const b = makeProvider(docB);

const waitFor = (predicate, label, timeoutMs = 8000) =>
  new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (predicate()) { clearInterval(timer); resolve(); }
      else if (Date.now() - started > timeoutMs) { clearInterval(timer); reject(new Error("timeout: " + label)); }
    }, 20);
  });

const syncedA = new Promise((r) => a.on("synced", r));
const syncedB = new Promise((r) => b.on("synced", r));
await Promise.all([
  Promise.race([syncedA, new Promise((_, rej) => setTimeout(() => rej(new Error("A synced timeout")), 5000))]),
  Promise.race([syncedB, new Promise((_, rej) => setTimeout(() => rej(new Error("B synced timeout")), 5000))]),
]);
console.log("both providers synced");

docA.getText("t").insert(0, "hello from A");
await waitFor(() => docB.getText("t").toString() === "hello from A", "A->B text");
console.log("A->B ok:", docB.getText("t").toString());

docB.getText("t").insert(docB.getText("t").length, " + B");
await waitFor(() => docA.getText("t").toString() === "hello from A + B", "B->A text");
console.log("B->A ok:", docA.getText("t").toString());

// offline merge: disconnect A, edit both, reconnect and expect convergence (CRDT)
a.disconnect();
docA.getText("t").insert(0, "[A-offline] ");
docB.getText("t").insert(docB.getText("t").length, " [B-online]");
await waitFor(() => docB.getText("t").toString().includes("[B-online]"), "B edit");
a.connect();
await waitFor(() => docA.getText("t").toString() === docB.getText("t").toString(), "offline merge");
console.log("offline merge ok:", docA.getText("t").toString());

// persistence check is separate: restart server to check store hook later
a.destroy(); b.destroy(); docA.destroy(); docB.destroy();
console.log("SPIKE_OK");
process.exit(0);
