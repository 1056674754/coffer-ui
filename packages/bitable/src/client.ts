import type {
  BitableField,
  BitableRecord,
  BitableTable,
  BitableView,
  LiveEvent,
  PresenceMessage,
  QueryResult,
  QuerySpec,
} from "./types";

export interface BitableClientOptions {
  /** Base origin, e.g. "https://coffer.example"; "" = same origin. */
  readonly baseUrl?: string;
  /** Optional bearer token for REST calls. */
  readonly token?: string;
  readonly fetchImpl?: typeof fetch;
}

export class BitableApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly detail?: unknown,
  ) {
    super(message);
  }
}

export class BitableClient {
  private readonly baseUrl: string;
  private readonly token?: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: BitableClientOptions = {}) {
    this.baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
    this.token = options.token;
    this.fetchImpl = options.fetchImpl ?? ((...args) => fetch(...args));
  }

  private headers(json = true): Record<string, string> {
    const h: Record<string, string> = {};
    if (json) h["content-type"] = "application/json";
    if (this.token) h.authorization = `Bearer ${this.token}`;
    return h;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
      method,
      headers: this.headers(body !== undefined),
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      let code = `http_${res.status}`;
      let message = res.statusText || `HTTP ${res.status}`;
      let detail: unknown;
      try {
        const err = (await res.json()) as { code?: string; error?: string; detail?: unknown };
        if (err.code) code = err.code;
        if (err.error) message = err.error;
        detail = err.detail;
      } catch {
        /* ignore */
      }
      throw new BitableApiError(res.status, code, message, detail);
    }
    return (await res.json()) as T;
  }

  listTables(): Promise<{ tables: BitableTable[] }> {
    return this.request("GET", "/api/bitable/tables");
  }

  createTable(name: string): Promise<{ table: BitableTable; defaultView: BitableView }> {
    return this.request("POST", "/api/bitable/tables", { name });
  }

  getTable(tableId: string): Promise<{ table: BitableTable; fields: BitableField[]; views: BitableView[]; recordCount: number }> {
    return this.request("GET", `/api/bitable/tables/${encodeURIComponent(tableId)}`);
  }

  createField(tableId: string, name: string, type: string, options: Record<string, unknown> = {}): Promise<{ field: BitableField }> {
    return this.request("POST", `/api/bitable/tables/${encodeURIComponent(tableId)}/fields`, { name, type, options });
  }

  createRecord(tableId: string, values: Record<string, unknown>, author?: string): Promise<{ record: BitableRecord }> {
    return this.request("POST", `/api/bitable/tables/${encodeURIComponent(tableId)}/records`, { values, author });
  }

  updateRecord(recordId: number, values: Record<string, unknown>, version: number, author?: string): Promise<{ record: BitableRecord }> {
    return this.request("PATCH", `/api/bitable/records/${recordId}`, { values, version, author });
  }

  deleteRecord(recordId: number): Promise<{ ok: boolean }> {
    return this.request("DELETE", `/api/bitable/records/${recordId}`);
  }

  queryRecords(tableId: string, spec: QuerySpec): Promise<QueryResult> {
    return this.request("POST", `/api/bitable/tables/${encodeURIComponent(tableId)}/records/query`, spec);
  }

  createView(tableId: string, name: string, type: string, config: Record<string, unknown> = {}): Promise<{ view: BitableView }> {
    return this.request("POST", `/api/bitable/tables/${encodeURIComponent(tableId)}/views`, { name, type, config });
  }
}

/** Pure state reducer used by the grid when live events arrive. */
export function applyLiveEvent(records: BitableRecord[], event: Pick<LiveEvent, "kind" | "payload">): BitableRecord[] {
  const p = event.payload;
  switch (event.kind) {
    case "record.created": {
      const rec = p.record as BitableRecord | undefined;
      if (!rec) return records;
      return records.some((r) => r.id === rec.id) ? records.map((r) => (r.id === rec.id ? rec : r)) : [...records, rec];
    }
    case "record.updated": {
      const rec = p.record as BitableRecord | undefined;
      if (!rec) return records;
      return records.map((r) => (r.id === rec.id ? rec : r));
    }
    case "record.deleted": {
      const id = p.recordId as number | undefined;
      return id === undefined ? records : records.filter((r) => r.id !== id);
    }
    default:
      return records;
  }
}

export interface BitableLiveOptions {
  readonly wsUrl: string;
  readonly tableId: string;
  readonly token?: string;
  readonly WebSocketImpl?: typeof WebSocket;
  readonly onEvent: (event: LiveEvent) => void;
  readonly onPresence?: (presence: PresenceMessage) => void;
  readonly onStatus?: (status: "connecting" | "open" | "closed") => void;
}

/** Thin live-events client for `/ws/bitable/:tableId` with automatic reconnect. */
export function connectBitableLive(options: BitableLiveOptions): { close: () => void; sendPresence: (p: { row?: number; col?: number; userName?: string }) => void } {
  const Impl = options.WebSocketImpl ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
  if (!Impl) throw new Error("No WebSocket implementation available");
  const sep = options.wsUrl.includes("?") ? "&" : "?";
  const url = options.token ? `${options.wsUrl}${sep}token=${encodeURIComponent(options.token)}` : options.wsUrl;
  let ws: WebSocket | null = null;
  let stopped = false;
  let attempt = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const schedule = () => {
    if (stopped) return;
    const delay = Math.min(5000, 300 * 2 ** attempt);
    attempt += 1;
    timer = setTimeout(() => { timer = null; open(); }, delay);
  };

  const open = () => {
    if (stopped) return;
    options.onStatus?.("connecting");
    let sock: WebSocket;
    try {
      sock = new Impl(url);
    } catch {
      options.onStatus?.("closed");
      schedule();
      return;
    }
    ws = sock;
    sock.onopen = () => {
      if (ws !== sock) return;
      attempt = 0;
      options.onStatus?.("open");
    };
    sock.onclose = () => {
      if (ws !== sock) return;
      ws = null;
      options.onStatus?.("closed");
      schedule();
    };
    sock.onerror = () => {
      /* onclose follows */
    };
    sock.onmessage = (event: MessageEvent) => {
      let msg: Record<string, unknown>;
      try {
        msg = JSON.parse(typeof event.data === "string" ? event.data : String(event.data)) as Record<string, unknown>;
      } catch {
        return;
      }
      const type = String(msg.type ?? "");
      if (type === "event" && msg.tableId === options.tableId) {
        options.onEvent(msg as unknown as LiveEvent);
      } else if (type === "presence" || type === "presence.join" || type === "presence.leave") {
        options.onPresence?.(msg as unknown as PresenceMessage);
      }
    };
  };

  open();
  return {
    close: () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      timer = null;
      const sock = ws;
      ws = null;
      try { sock?.close(); } catch { /* noop */ }
    },
    sendPresence: (p) => {
      if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: "presence", ...p }));
    },
  };
}
