import { HocuspocusProvider, HocuspocusProviderWebsocket } from "@hocuspocus/provider";
import type * as Y from "yjs";

/**
 * 云端协同 provider(A4)—— @hocuspocus/provider 的 HocuspocusProvider 薄封装。
 *
 * 协议契约见 services/docs-cloud/README.md「WS 协议」:
 *   ws(s)://<host>/kbcloud/ws?token=<kb_docs JWT>&docId=<uuid>
 * - name 必须与 query docId 完全一致(Hocuspocus 消息信封自带文档名,
 *   服务端以信封内文档名为准并与 query docId 交叉校验);
 * - token 同时走 query 与 auth 消息(两处同值,不一致按伪造拒绝);
 * - 服务端为 @hocuspocus/server 4.x(信封 = varstring 文档名 + varuint 类型 + 载荷),
 *   依赖里既有的 @hocuspocus/provider 3.4.4 消息封装与之一致(已对照两侧 dist 核实)。
 *
 * 生命周期:构造即连接(在 DocsPlateEditor 完成 IndexedDB hydrate 之后创建),
 * 与本地 IndexedDB/broadcast 并联在同一个 Y.Doc 上 —— local-first 语义保持:
 * WS 断开或被拒都不影响本机编辑,恢复后由 Yjs CRDT 合并。
 * 鉴权被拒(过期/越权)时主动断开:同一张票重试必然再次被拒,
 * 不做无意义的重连循环;denied 状态锁存(不被后续 onStatus/onDisconnect
 * 覆盖回 offline —— 实例内 token 固定,不存在"被拒后自动恢复"的路径),
 * 恢复协同须经宿主重新换票进入。
 */

/** 云端连接状态(页面状态提示用) */
export type KbCloudStatus =
  /** 握手中 */
  | "connecting"
  /** 已鉴权并完成同步通道建立 */
  | "connected"
  /** 服务端拒绝鉴权(过期/越权等,统一拒绝语义不区分原因) */
  | "denied"
  /** 网络断开(自动重连中) */
  | "offline";

/** REST 预取快照合入 ydoc 时的事务 origin(与 IndexedDB/broadcast 的 origin 区分,便于调试) */
export const KB_CLOUD_UPDATE_ORIGIN = "kb-cloud-rest-snapshot";

type KbHocuspocusOptions = {
  /** 完整 WS 地址(含 ?token=&docId=,由 kbDocsApi.docsWebSocketUrl 组装) */
  readonly wsUrl: string;
  /** 文档 uuid,必须与 wsUrl 中的 docId 一致(Hocuspocus name) */
  readonly docId: string;
  /** kb_docs purpose-JWT(editor-ticket 签发,与 REST 同票) */
  readonly token: string;
  /** 与本地 provider 共享的 Y.Doc */
  readonly document: Y.Doc;
  readonly onStatusChange?: (status: KbCloudStatus) => void;
  readonly onSynced?: () => void;
  readonly userName?: string;
  readonly userColor?: string;
  /** Online peers (excluding local); total includes local when connected. */
  readonly onPresenceChange?: (others: string[], total: number) => void;
};


/** Hocuspocus wire message: varString(documentName) + varUint(MessageType.QueryAwareness=3). */
function encodeQueryAwareness(documentName: string): Uint8Array {
  const name = new TextEncoder().encode(documentName);
  const bytes: number[] = [];
  if (name.length < 128) {
    bytes.push(name.length);
  } else {
    bytes.push(127);
    let n = name.length;
    while (n > 127) {
      bytes.push((n & 127) | 128);
      n >>>= 7;
    }
    bytes.push(n);
  }
  for (const b of name) bytes.push(b);
  bytes.push(3);
  return new Uint8Array(bytes);
}

export class KbHocuspocusProvider extends HocuspocusProvider {
  readonly type = "kb-hocuspocus";
  readonly isLocalPersistence = false;
  readonly waitForInitialSync = true;

  /** denied 锁存:一旦鉴权被拒,后续 socket 事件不得把状态覆盖回 offline */
  private denied = false;
  private presenceKey = "";
  private readonly presenceHandler: (payload: { states: Array<Record<string, any>> }) => void;

  constructor(options: KbHocuspocusOptions) {
    // 自建并手动连接底层 WebSocket：HocuspocusProvider 内部自动创建的实例会
    // 在构造/attach 间重复触发 connect，导致首连在 ~1s 后被重建、在线成员丢失。
    const websocketProvider = new HocuspocusProviderWebsocket({
      url: options.wsUrl,
      autoConnect: false,
    });
    super({
      websocketProvider,
      name: options.docId,
      token: options.token,
      document: options.document,
      onStatus: ({ status }) => {
        if (this.denied) return;
        options.onStatusChange?.(status === "connected" ? "connected" : "offline");
      },
      onDisconnect: () => {
        if (this.denied) return;
        options.onStatusChange?.("offline");
      },
      onSynced: ({ state }) => {
        if (!state) return;
        // hocuspocu 只在连接初始化时推送一次已有 awareness；若对方稍后才连上/重连，
        // 主动请求一次全量 awareness，避免在线成员只能单向看见。
        try {
          this.configuration.websocketProvider.send(encodeQueryAwareness(options.docId));
        } catch {
          /* 连接已断开时忽略，重连后的 synced 会再次请求 */
        }
        options.onSynced?.();
      },
      onAuthenticationFailed: () => {
        // 服务端拒绝后 socket 不会立即关闭,websocket provider 还会按退避重连;
        // 同票重连必然再拒,主动断开终止循环(页面提示从知识库重新进入换票)。
        // 锁存须先置位再断开:disconnect 触发的 onDisconnect 会被它拦下
        this.denied = true;
        options.onStatusChange?.("denied");
        this.disconnect();
      },
    });
    options.onStatusChange?.("connecting");
    this.attach();
    websocketProvider.connect();
    const localClientId = this.awareness?.clientID;
    this.presenceHandler = ({ states }: { states: Array<Record<string, any>> }) => {
      const others: string[] = [];
      for (const st of states || []) {
        const cid = st?.clientId ?? st?.clientID;
        if (localClientId != null && cid === localClientId) continue;
        const name = typeof st?.user?.name === "string" ? st.user.name.trim() : "";
        if (name && !others.includes(name)) others.push(name);
      }
      const total = Math.max(1, Array.isArray(states) ? states.length : 1);
      const key = `${total}|${others.join("\u0001")}`;
      if (key === this.presenceKey) return;
      this.presenceKey = key;
      options.onPresenceChange?.(others, total);
    };
    if (options.userName) {
      this.setAwarenessField("user", { name: options.userName, color: options.userColor || "#a3a3a3" });
    }
    this.on("awarenessUpdate", this.presenceHandler);
    options.onPresenceChange?.([], 1);
  }

  override destroy(): void {
    this.off("awarenessUpdate", this.presenceHandler);
    const websocketProvider = this.configuration.websocketProvider;
    super.destroy();
    // manageSocket=false（外部传入 websocketProvider），需自行释放底层连接。
    websocketProvider.destroy();
  }

  /** socket 级连接读数(附加诊断,页面提示以 onStatusChange 状态机为准) */
  get isSocketConnected(): boolean {
    // websocketProvider.status:"connected" | "disconnected"(WebSocketStatus)
    return this.isAttached && this.configuration.websocketProvider.status === "connected";
  }
}
