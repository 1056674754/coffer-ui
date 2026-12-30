import type { UnifiedProvider } from "@platejs/yjs";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

type DocsBroadcastMessage =
  | { readonly kind: "sync-request" }
  | { readonly kind: "update"; readonly update: Uint8Array };

export class DocsBroadcastProvider implements UnifiedProvider {
  readonly awareness: Awareness;
  readonly document: Y.Doc;
  readonly isLocalPersistence = false;
  readonly type = "docs-broadcast";

  private channel: BroadcastChannel | null = null;
  private connected = false;
  private synced = false;
  private readonly storageKey: string;

  constructor(private readonly channelName: string, document: Y.Doc) {
    this.document = document;
    this.awareness = new Awareness(document);
    this.storageKey = `${channelName}:update`;
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get isSynced(): boolean {
    return this.synced;
  }

  connect = (): void => {
    if (this.connected) return;
    if (typeof window.BroadcastChannel === "function") {
      this.channel = new window.BroadcastChannel(`eduhub-docs-yjs:${this.channelName}`);
      this.channel.addEventListener("message", this.handleMessage);
    }
    window.addEventListener("storage", this.handleStorage);
    this.document.on("update", this.handleDocumentUpdate);
    this.connected = true;
    this.synced = true;
    this.channel?.postMessage({ kind: "sync-request" } satisfies DocsBroadcastMessage);
  };

  disconnect = (): void => {
    if (!this.connected) return;
    this.document.off("update", this.handleDocumentUpdate);
    this.channel?.removeEventListener("message", this.handleMessage);
    window.removeEventListener("storage", this.handleStorage);
    this.channel?.close();
    this.channel = null;
    this.connected = false;
    this.synced = false;
  };

  destroy = (): void => {
    this.disconnect();
    this.awareness.destroy();
  };

  private readonly handleDocumentUpdate = (update: Uint8Array, origin: unknown): void => {
    if (origin === this) return;
    this.channel?.postMessage({ kind: "update", update } satisfies DocsBroadcastMessage);
    try {
      window.localStorage.setItem(this.storageKey, this.encodeUpdate(update));
      window.localStorage.removeItem(this.storageKey);
    } catch (error) {
      if (!(error instanceof DOMException)) throw error;
    }
  };

  private readonly handleMessage = (event: MessageEvent<unknown>): void => {
    const message = event.data;
    if (typeof message !== "object" || message === null || !("kind" in message)) return;

    if (message.kind === "sync-request") {
      this.channel?.postMessage({ kind: "update", update: Y.encodeStateAsUpdate(this.document) } satisfies DocsBroadcastMessage);
      return;
    }
    if (message.kind === "update" && "update" in message && message.update instanceof Uint8Array) {
      Y.applyUpdate(this.document, message.update, this);
    }
  };

  private readonly handleStorage = (event: StorageEvent): void => {
    if (event.key !== this.storageKey || !event.newValue) return;
    Y.applyUpdate(this.document, this.decodeUpdate(event.newValue), this);
  };

  private readonly encodeUpdate = (update: Uint8Array): string => {
    let binary = "";
    update.forEach((byte) => { binary += String.fromCharCode(byte); });
    return window.btoa(binary);
  };

  private readonly decodeUpdate = (value: string): Uint8Array => {
    const binary = window.atob(value);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
  };
}
