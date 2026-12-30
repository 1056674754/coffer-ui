import * as Y from "yjs";
import { HocuspocusProvider } from "@hocuspocus/provider";

const url = process.env.HP_URL || "ws://127.0.0.1:8088";
const phase = process.argv[2] || "write";
const doc = new Y.Doc();
let authFailed = false;
const provider = new HocuspocusProvider({
  url,
  name: "persist-doc",
  token: phase === "badtoken" ? "wrong-token" : (process.env.HP_TOKEN || "secret"),
  document: doc,
  WebSocketPolyfill: WebSocket,
  onAuthenticationFailed: () => { authFailed = true; },
});

const synced = new Promise((resolve, reject) => {
  provider.on("synced", resolve);
  setTimeout(() => reject(new Error("sync timeout")), 5000);
});

if (phase === "write") {
  await synced;
  doc.getText("t").insert(0, "persisted from phase 1");
  await new Promise((r) => setTimeout(r, 800)); // allow debounce store (100ms)
  provider.disconnect();
  console.log("WRITE_DONE");
} else if (phase === "read") {
  await synced;
  const val = doc.getText("t").toString();
  console.log("READ_VALUE:", val);
  if (val !== "persisted from phase 1") throw new Error("persist mismatch: " + val);
  console.log("PERSIST_OK");
  provider.disconnect();
} else if (phase === "badtoken") {
  await new Promise((r) => setTimeout(r, 1500));
  console.log("authFailed =", authFailed);
  if (!authFailed) throw new Error("expected auth failure");
  console.log("AUTH_REJECT_OK");
  provider.disconnect();
}
provider.destroy(); doc.destroy(); process.exit(0);
