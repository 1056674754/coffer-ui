import type { CollabRole } from "@coffer-ui/core";

/**
 * Coffer sheet changeset protocol (JSON over WebSocket, path /ws/sheet/:docId).
 *
 * Client → server:
 *   { t: "join", docId, token?, clientId, role }
 *   { t: "cs", docId, baseRev, mutations, clientId, reqId }   (changeset)
 *   { t: "resync", docId, fromRev }
 * Server → client:
 *   { t: "welcome", rev, snapshot?, changesets? }         rev = latest rev at join; changesets = backlog after lastRev
 *   { t: "cs", changeset: { rev, baseRev, mutations, clientId } }
 *   { t: "ack", reqId, rev }
 *   { t: "rej", reqId, rev, reason }                      client must resync from rev
 *   { t: "resync", changesets: [...] }                    backlog in rev order
 *   { t: "presence", clientId, sheetId, row, col, userName? }
 *   { t: "error", message }
 *
 * Concurrency model (server-authoritative, linearised): the server assigns
 * consecutive `rev`s in arrival order. A changeset carrying a stale baseRev is
 * still accepted and rebased (its mutations are appended after the latest rev;
 * cells carry their own addresses so last-arrival wins per cell); the client
 * passes `{ fromCollab: true }` when replaying remote mutations so they never
 * echo back.
 */
export interface SheetMutation {
  /** Univer mutation name, e.g. "set-range-values". */
  readonly id: string;
  /** Mutation params (addresses + values), opaque to the transport. */
  readonly params: Record<string, unknown>;
  /** Optional syncOnly flag forwarded from IExecutionOptions. */
  readonly syncOnly?: boolean;
}

export interface SheetChangeset {
  readonly rev: number;
  readonly baseRev: number;
  readonly mutations: readonly SheetMutation[];
  readonly clientId: string;
}

export type SheetCollabStatus = "connecting" | "synced" | "reconnecting" | "closed" | "rejected";

export interface SheetCollabOptions {
  readonly wsUrl: string;
  readonly docId: string;
  readonly token?: string;
  readonly role?: CollabRole;
  readonly clientId?: string;
  readonly userName?: string;
  readonly WebSocketImpl?: typeof WebSocket;
  /** 本地 blob 对应的协同 rev；重连/刷新时服务端会据此在 welcome 里回放增量。 */
  readonly initialRev?: number;
  readonly onChangeset: (changeset: SheetChangeset) => void | Promise<void>;
  readonly onStatus?: (status: SheetCollabStatus) => void;
  readonly onPresence?: (msg: PresenceMessage) => void;
  readonly reconnect?: boolean;
}

export interface PresenceMessage {
  readonly clientId: string;
  readonly sheetId?: string;
  readonly row?: number;
  readonly col?: number;
  readonly userName?: string;
  readonly leaving?: boolean;
}

type ServerMessage =
  | { t: "welcome"; rev: number; snapshot?: unknown; changesets?: SheetChangeset[] }
  | { t: "cs"; changeset: SheetChangeset }
  | { t: "ack"; reqId: string; rev: number }
  | { t: "rej"; reqId: string; rev: number; reason: string }
  | { t: "resync"; changesets: SheetChangeset[] }
  | { t: "presence"; clientId: string; sheetId?: string; row?: number; col?: number; userName?: string }
  | { t: "presence.leave"; clientId: string }
  | { t: "error"; message: string };

interface Pending {
  readonly reqId: string;
  readonly mutations: readonly SheetMutation[];
  sentAtRev: number;
}

export class SheetCollabClient {
  private ws: WebSocket | null = null;
  private readonly opts: SheetCollabOptions;
  private readonly clientId: string;
  private status: SheetCollabStatus = "closed";
  private rev = 0;
  private reqSeq = 0;
  /** 串行执行远端 changeset 回放，避免异步 apply 乱序。 */
  private chain: Promise<void> = Promise.resolve();
  private readonly pending: Pending[] = [];
  private closedByUser = false;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private reconnectAttempt = 0;

  constructor(opts: SheetCollabOptions) {
    this.opts = opts;
    this.clientId = opts.clientId ?? `c-${Math.random().toString(36).slice(2, 10)}`;
    this.rev = Math.max(0, opts.initialRev ?? 0);
  }

  get currentRev(): number {
    return this.rev;
  }

  get currentStatus(): SheetCollabStatus {
    return this.status;
  }

  get id(): string {
    return this.clientId;
  }

  connect(): void {
    this.closedByUser = false;
    this.open();
  }

  /** Queue local mutations: sent immediately when synced, otherwise on welcome. */
  submit(mutations: readonly SheetMutation[]): void {
    if (mutations.length === 0) return;
    if (this.status !== "synced" || !this.ws || this.ws.readyState !== 1) {
      this.pending.push({ reqId: "", mutations, sentAtRev: this.rev });
      return;
    }
    this.flush(mutations);
  }

  /** Send cursor/selection presence (best effort). */
  sendPresence(presence: Omit<PresenceMessage, "clientId">): void {
    if (!this.ws || this.ws.readyState !== 1) return;
    this.ws.send(JSON.stringify({ t: "presence", clientId: this.clientId, ...presence }));
  }

  close(): void {
    this.closedByUser = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    this.ws?.close();
    this.ws = null;
    this.setStatus("closed");
  }

  private setStatus(status: SheetCollabStatus): void {
    if (this.status === status) return;
    this.status = status;
    this.opts.onStatus?.(status);
  }

  private open(): void {
    const Impl = this.opts.WebSocketImpl ?? (globalThis as { WebSocket?: typeof WebSocket }).WebSocket;
    if (!Impl) throw new Error("No WebSocket implementation available");
    this.setStatus(this.reconnectAttempt > 0 ? "reconnecting" : "connecting");
    const ws = new Impl(this.opts.wsUrl);
    this.ws = ws;
    ws.onopen = () => {
      ws.send(
        JSON.stringify({
          t: "join",
          docId: this.opts.docId,
          token: this.opts.token,
          clientId: this.clientId,
          role: this.opts.role ?? "editor",
          userName: this.opts.userName,
          lastRev: this.rev,
        }),
      );
    };
    ws.onmessage = (event: MessageEvent) => {
      let msg: ServerMessage;
      try {
        msg = JSON.parse(typeof event.data === "string" ? event.data : String(event.data)) as ServerMessage;
      } catch {
        return;
      }
      this.handle(msg, ws);
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      if (this.closedByUser) return;
      this.setStatus("reconnecting");
      this.scheduleReconnect();
    };
    ws.onerror = () => {
      /* onclose follows */
    };
  }

  private scheduleReconnect(): void {
    if (this.opts.reconnect === false) return;
    const delay = Math.min(5000, 300 * 2 ** this.reconnectAttempt);
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (!this.closedByUser) this.open();
    }, delay);
  }

  private flush(mutations: readonly SheetMutation[]): void {
    if (!this.ws) return;
    const reqId = `r-${++this.reqSeq}`;
    this.pending.push({ reqId, mutations, sentAtRev: this.rev });
    this.ws.send(
      JSON.stringify({ t: "cs", docId: this.opts.docId, baseRev: this.rev, mutations, clientId: this.clientId, reqId }),
    );
  }

  private enqueue(task: () => Promise<void> | void): void {
    this.chain = this.chain.then(task).catch((err) => {
      console.error("[sheet-collab] apply remote changeset failed", err);
    });
  }

  private async replay(changesets: readonly SheetChangeset[]): Promise<void> {
    for (const cs of changesets) {
      if (cs.rev <= this.rev) continue;
      if (cs.clientId === this.clientId) {
        // 本客户端自己提交的变更已在本地应用过，回放时跳过，避免重复插入行/列。
        this.rev = Math.max(this.rev, cs.rev);
        continue;
      }
      await this.opts.onChangeset(cs);
      this.rev = Math.max(this.rev, cs.rev);
    }
  }

  private handle(msg: ServerMessage, ws: WebSocket): void {
    switch (msg.t) {
      case "welcome": {
        const backlog = msg.changesets ?? [];
        // 先按序回放 welcome 里自 lastRev 以来的全部远端增量，再标记 synced 并冲刷离线队列。
        this.enqueue(async () => {
          await this.replay(backlog);
          this.rev = Math.max(this.rev, msg.rev);
          this.reconnectAttempt = 0;
          this.setStatus("synced");
          if (this.pending.length > 0) {
            const queued = this.pending.splice(0, this.pending.length);
            for (const item of queued) this.flush(item.mutations);
          }
        });
        break;
      }
      case "cs": {
        const cs = msg.changeset;
        this.enqueue(async () => {
          if (cs.rev <= this.rev) return;
          await this.replay([cs]);
        });
        break;
      }
      case "ack":
        this.rev = Math.max(this.rev, msg.rev);
        this.dropPending(msg.reqId);
        break;
      case "rej":
        this.dropPending(msg.reqId);
        this.rev = msg.rev;
        ws.send(JSON.stringify({ t: "resync", docId: this.opts.docId, fromRev: this.rev }));
        break;
      case "resync": {
        const list = msg.changesets;
        this.enqueue(async () => {
          await this.replay(list);
        });
        break;
      }
      case "presence":
        this.opts.onPresence?.({
          clientId: msg.clientId,
          sheetId: msg.sheetId,
          row: msg.row,
          col: msg.col,
          userName: msg.userName,
        });
        break;
      case "presence.leave":
        this.opts.onPresence?.({ clientId: msg.clientId, leaving: true });
        break;
      case "error":
        if (/auth|token|forbidden|unauthorized/i.test(msg.message)) this.setStatus("rejected");
        break;
    }
  }

  private dropPending(reqId: string): void {
    const idx = this.pending.findIndex((p) => p.reqId === reqId);
    if (idx >= 0) this.pending.splice(idx, 1);
  }
}
