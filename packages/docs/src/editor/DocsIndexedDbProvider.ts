import type { UnifiedProvider } from "@platejs/yjs";
import { Awareness } from "y-protocols/awareness";
import * as Y from "yjs";

export type DocsPersistenceState = "failed" | "synced" | "syncing";

export class DocsIndexedDbProvider implements UnifiedProvider {
  readonly awareness: Awareness;
  readonly document: Y.Doc;
  readonly isLocalPersistence = true;
  readonly type = "indexeddb";

  private database: IDBDatabase | null = null;
  private destroyed = false;
  private openPromise: Promise<void> | null = null;
  private connected = false;
  private synced = false;
  private writeSequence = 0;
  private writeQueue = Promise.resolve();

  constructor(
    private readonly databaseName: string,
    document: Y.Doc,
    private readonly onStateChange: (state: DocsPersistenceState) => void,
  ) {
    this.document = document;
    this.awareness = new Awareness(document);
  }

  get isConnected(): boolean {
    return this.connected;
  }

  get isConnectionPending(): boolean {
    return this.openPromise !== null && !this.connected;
  }

  get isSyncPending(): boolean {
    return this.connected && !this.synced;
  }

  get isSynced(): boolean {
    return this.synced;
  }

  connect = (): void => {
    void this.connectAndWait();
  };

  connectAndWait(): Promise<void> {
    if (!this.openPromise) this.openPromise = this.openAndHydrate();
    return this.openPromise;
  }

  disconnect = (): void => {
    this.document.off("update", this.handleDocumentUpdate);
    this.database?.close();
    this.database = null;
    this.connected = false;
    this.synced = false;
  };

  destroy = (): void => {
    this.destroyed = true;
    this.disconnect();
    this.awareness.destroy();
  };

  private async openAndHydrate() {
    try {
      const database = await this.openDatabase();
      if (this.destroyed) {
        database.close();
        return;
      }
      this.database = database;
      const storedState = await this.readStoredState(database);
      if (storedState) Y.applyUpdate(this.document, storedState, this);
      this.document.on("update", this.handleDocumentUpdate);
      this.connected = true;
      this.synced = true;
      this.onStateChange("synced");
    } catch (error) {
      this.synced = false;
      this.onStateChange("failed");
      throw error;
    }
  }

  private openDatabase() {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const request = window.indexedDB.open(`eduhub-docs:${this.databaseName}`, 1);
      request.addEventListener("upgradeneeded", () => {
        if (!request.result.objectStoreNames.contains("document")) request.result.createObjectStore("document");
      });
      request.addEventListener("success", () => resolve(request.result), { once: true });
      request.addEventListener("error", () => reject(request.error ?? new Error("IndexedDB could not be opened")), { once: true });
      request.addEventListener("blocked", () => reject(new Error("IndexedDB upgrade was blocked")), { once: true });
    });
  }

  private readStoredState(database: IDBDatabase) {
    return new Promise<Uint8Array | null>((resolve, reject) => {
      const transaction = database.transaction("document", "readonly");
      const request = transaction.objectStore("document").get("state");
      let state: Uint8Array | null = null;
      request.addEventListener("success", () => {
        if (request.result instanceof Uint8Array) state = request.result;
        else if (request.result instanceof ArrayBuffer) state = new Uint8Array(request.result);
      }, { once: true });
      transaction.addEventListener("complete", () => resolve(state), { once: true });
      transaction.addEventListener("abort", () => reject(transaction.error ?? new Error("IndexedDB read was aborted")), { once: true });
      transaction.addEventListener("error", () => reject(transaction.error ?? new Error("IndexedDB read failed")), { once: true });
    });
  }

  private readonly handleDocumentUpdate = (_update: Uint8Array, origin: unknown): void => {
    if (origin === this || this.destroyed) return;
    const sequence = ++this.writeSequence;
    this.synced = false;
    this.onStateChange("syncing");
    this.writeQueue = this.writeQueue.then(() => this.writeState()).then(() => {
      if (sequence !== this.writeSequence || this.destroyed) return;
      this.synced = true;
      this.onStateChange("synced");
    }, () => {
      this.synced = false;
      this.onStateChange("failed");
    });
  };

  private writeState() {
    return new Promise<void>((resolve, reject) => {
      if (!this.database) {
        reject(new Error("IndexedDB is not connected"));
        return;
      }
      const transaction = this.database.transaction("document", "readwrite");
      transaction.objectStore("document").put(Y.encodeStateAsUpdate(this.document), "state");
      transaction.addEventListener("complete", () => resolve(), { once: true });
      transaction.addEventListener("abort", () => reject(transaction.error ?? new Error("IndexedDB write was aborted")), { once: true });
      transaction.addEventListener("error", () => reject(transaction.error ?? new Error("IndexedDB write failed")), { once: true });
    });
  }
}
