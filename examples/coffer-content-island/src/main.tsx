import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";

import "@coffer-ui/core/tokens.css";
import "@coffer-ui/docs/styles.css";
import "@coffer-ui/create/styles.css";
import "@coffer-ui/slides/styles.css";
import "@coffer-ui/sheet/styles.css";
import "@coffer-ui/bitable/styles.css";
import "./island.css";

import { DocsPlateEditor } from "@coffer-ui/docs";
import { CreateMenu } from "@coffer-ui/create";
import { SlidesEditor, slidesTranslationsEn } from "@coffer-ui/slides";
import { XlsxEditor, SheetCollabClient } from "@coffer-ui/sheet";
import { BitableClient, BitableGrid } from "@coffer-ui/bitable";

// pptx-react-viewer 内部直接调用 useTranslation()，不自带 I18nextProvider / i18n 实例；
// 宿主必须在渲染 SlidesEditor 前初始化全局 i18next，否则读取 i18n.options.resources 崩溃。
if (!i18next.isInitialized) {
  void i18next.use(initReactI18next).init({
    lng: "zh-CN",
    fallbackLng: "en",
    resources: { "zh-CN": { translation: slidesTranslationsEn }, en: { translation: slidesTranslationsEn } },
    interpolation: { escapeValue: false },
  });
}

export type ContentKind = "doc" | "folder" | "slides" | "sheet" | "table";

export interface ContentItem {
  id: number;
  parentId: number | null;
  kind: ContentKind;
  title: string;
  sortOrder: number;
  meta: Record<string, unknown>;
  room: string;
  updatedMs: number;
}

export interface PresenceInfo {
  /** 其他在线成员名称（去重） */
  names: string[];
  /** 在线总人数（含本机；0 表示离线/未知） */
  count: number;
}

export interface MountOptions {
  projectId: number;
  archived?: boolean;
  userName?: string;
  /** 深链聚焦的内容节点 id（白板 doc 卡进入内容中心时选中对应文档） */
  initialItemId?: number;
  /** 只渲染右侧编辑区（内容列表由宿主侧栏提供） */
  hideSidebar?: boolean;
  /** 精简编辑区外壳：不渲染标题头和协同状态条（由宿主标签页等承载） */
  hideChrome?: boolean;
  /** 在线成员变化回调（宿主用它把在线状态压缩到标签页） */
  onPresence?: (info: PresenceInfo) => void;
}

const KIND_LABEL: Record<string, string> = {
  doc: "文档",
  folder: "文件夹",
  slides: "幻灯片",
  sheet: "电子表格",
  table: "多维表格",
};

async function api<T = any>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: "same-origin",
    ...init,
    headers: { ...(init?.body && !(init.body instanceof ArrayBuffer) && !(init.body instanceof Uint8Array) ? { "content-type": "application/json" } : {}), ...(init?.headers || {}) },
  });
  if (!res.ok) {
    let msg = `HTTP ${res.status}`;
    try {
      const j = await res.json();
      if (j?.error) msg = j.error;
    } catch { /* ignore */ }
    throw new Error(msg);
  }
  if (res.status === 204) return null as T;
  const ct = res.headers.get("content-type") || "";
  return (ct.includes("json") ? res.json() : res.arrayBuffer()) as Promise<T>;
}

function wsOrigin(path: string): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.host}${path}`;
}

function docsWsUrl(docsPort: number): string {
  const proto = location.protocol === "https:" ? "wss:" : "ws:";
  return `${proto}//${location.hostname}:${docsPort}`;
}

function blobUrl(projectId: number, itemId: number): string {
  return `/api/projects/${projectId}/content/${itemId}/blob`;
}

function sortTree(items: ContentItem[]): ContentItem[] {
  return [...items].sort((a, b) => (a.parentId ?? 0) - (b.parentId ?? 0) || a.sortOrder - b.sortOrder || a.id - b.id);
}

/* ---------------- 文档（Plate + Hocuspocus） ---------------- */
function DocPane(props: { pid: number; item: ContentItem; docsPort: number; readOnly: boolean; userName: string; hideChrome?: boolean; onPresence?: (info: PresenceInfo) => void }) {
  const { pid, item, docsPort, readOnly, userName, hideChrome = false, onPresence } = props;
  const [syncState, setSyncState] = useState("loading");
  const [cloud, setCloud] = useState("connecting");
  // 回调必须保持引用稳定：DocsPlateEditorRuntime 的初始化 effect 依赖 onSyncStateChange，
  // 若每次渲染都新建函数，setSyncState 触发的重渲染会让 effect 反复 cleanup+重跑，永远停在 loading。
  const onSyncStateChange = useCallback((s: string) => setSyncState(s), []);
  const remote = useMemo(
    () => ({
      wsUrl: docsWsUrl(docsPort),
      docId: item.room,
      token: "",
      snapshot: null,
      initialPlainText: null as string | null,
      userName,
      onPresenceChange: (others: string[], total: number) => onPresence?.({ names: others, count: total }),
      onCloudStatusChange: (status: string) => setCloud(status),
      onDigestDue: (plainText: string) => {
        void api(`/api/projects/${pid}/content/${item.id}/text`, { method: "PUT", body: JSON.stringify({ plaintext: plainText }) }).catch(() => {});
      },
    }),
    [docsPort, item.id, item.room, pid, userName, onPresence],
  );
  return (
    <div className="cfcx-doc-pane">
      {hideChrome ? null : (
        <div className="cfcx-doc-status" data-state={syncState}>
          {syncState === "synced" ? `已同步 · 协同 ${cloud}` : `同步中…（${syncState}）`} · {userName}
        </div>
      )}
      <div className="cfcx-doc-editor">
        <DocsPlateEditor
          documentId={item.room}
          syncKey={`coffer-content-${pid}-${item.room}`}
          readOnly={readOnly}
          onSyncStateChange={onSyncStateChange}
          remote={remote as any}
        />
      </div>
    </div>
  );
}

/* ---------------- 电子表格（Univer + changeset 房间） ---------------- */
function SheetPane(props: { pid: number; item: ContentItem; readOnly: boolean; userName: string; hideChrome?: boolean; onPresence?: (info: PresenceInfo) => void }) {
  const { pid, item, readOnly, userName, hideChrome = false, onPresence } = props;
  const [bytes, setBytes] = useState<Uint8Array | null | undefined>(undefined);
  const [err, setErr] = useState("");
  const [collabState, setCollabState] = useState("connecting");
  const [rev, setRev] = useState(0);
  const [peers, setPeers] = useState<string[]>([]);
  const clientRef = useRef<SheetCollabClient | null>(null);
  const handleRef = useRef<any>(null);
  const seenPeersRef = useRef<Set<string>>(new Set());
  const peerClientsRef = useRef<Map<string, string>>(new Map());

  useEffect(() => {
    let cancelled = false;
    setBytes(undefined);
    api<ArrayBuffer | null>(blobUrl(pid, item.id))
      .then((buf) => {
        if (cancelled) return;
        setBytes(buf && buf.byteLength > 0 ? new Uint8Array(buf) : null);
      })
      .catch((e) => { if (!cancelled) { setErr(String(e.message || e)); setBytes(null); } });
    return () => { cancelled = true; };
  }, [pid, item.id]);

  useEffect(() => {
    if (readOnly) return;
    const wsUrl = `${wsOrigin(`/ws/sheet/${item.room}`)}`;
    const client = new SheetCollabClient({
      wsUrl,
      docId: item.room,
      clientId: `c-${Math.random().toString(36).slice(2, 8)}`,
      role: "editor",
      userName,
      onStatus: (s) => {
        setCollabState(s);
        if (s === "synced" && userName) {
          setTimeout(() => clientRef.current?.sendPresence({ userName }), 0);
        }
      },
      onPresence: (p) => {
        if (p.leaving) {
          peerClientsRef.current.delete(p.clientId);
          setPeers(Array.from(new Set(peerClientsRef.current.values())));
          return;
        }
        if (!p.userName) return;
        if (p.userName !== userName && !seenPeersRef.current.has(p.clientId + ":" + p.userName)) {
          seenPeersRef.current.add(p.clientId + ":" + p.userName);
          setTimeout(() => clientRef.current?.sendPresence({ userName }), 0);
        }
        peerClientsRef.current.set(p.clientId, p.userName);
        setPeers(Array.from(new Set(peerClientsRef.current.values())));
      },
      onChangeset: (cs) => {
        // 服务端广播给房间全部连接（含发起者）：自己的 changeset 跳过回放。
        if (cs.clientId && cs.clientId === clientRef.current?.id) return;
        // 实时收到远端 changeset：经 XlsxEditor 的 fromCollab 回放（不再回声给本地监听）。
        const handle = handleRef.current;
        if (!handle?.applyRemoteMutations) return;
        void handle.applyRemoteMutations(cs.mutations);
      },
    });
    client.connect();
    clientRef.current = client;
    return () => { client.close(); clientRef.current = null; seenPeersRef.current.clear(); peerClientsRef.current.clear(); };
  }, [item.room, readOnly, userName]);

  useEffect(() => {
    const others = Array.from(new Set(peers.filter((p) => p && p !== userName)));
    const total = Math.max(1, Array.from(new Set([userName, ...peers].filter(Boolean))).length);
    onPresence?.({ names: others, count: total });
  }, [peers, userName, onPresence]);

  const lastRev = useRef(0);
  useEffect(() => {
    const t = setInterval(() => {
      const c = clientRef.current;
      if (!c) return;
      const cur = c.currentRev;
      if (cur !== lastRev.current) { lastRev.current = cur; setRev(cur); }
    }, 400);
    return () => clearInterval(t);
  }, []);

  if (bytes === undefined) return <div className="cfcx-loading">正在加载电子表格…</div>;
  return (
    <div className="cfcx-editor-col">
      {hideChrome ? (err ? <div className="cfcx-inline-err">{err}</div> : null) : (
        <div className="cfcx-bar">
          <span className="cfcx-chip" data-state={collabState}>{collabState === "synced" ? "协同已连接" : collabState}</span>
          <span className="cfcx-muted">rev {rev}</span>
          {peers.length ? <span className="cfcx-muted">{userName}、{peers.filter((p) => p !== userName).join("、")} 在线</span> : null}
          {err ? <span className="cfcx-error">{err}</span> : null}
        </div>
      )}
      <div className="cfcx-univer">
        <XlsxEditor
          initialBytes={bytes}
          onLocalMutations={(muts) => clientRef.current?.submit(muts)}
          onReady={(h) => { handleRef.current = h as any; }}
          onSave={async (buf) => {
            await api(blobUrl(pid, item.id), { method: "PUT", body: new Uint8Array(buf) as any, headers: { "content-type": "application/octet-stream" } });
          }}
        />
      </div>
    </div>
  );
}

/* ---------------- 幻灯片（pptx-viewer + y-websocket） ---------------- */
function SlidesPane(props: { pid: number; item: ContentItem; readOnly: boolean; userName: string; hideChrome?: boolean; onPresence?: (info: PresenceInfo) => void }) {
  const { pid, item, readOnly, userName, hideChrome = false, onPresence } = props;
  const [bytes, setBytes] = useState<Uint8Array | null | undefined>(undefined);
  const [err, setErr] = useState("");
  const [uploading, setUploading] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setBytes(undefined);
    api<ArrayBuffer | null>(blobUrl(pid, item.id))
      .then((buf) => { if (!cancelled) setBytes(buf && buf.byteLength > 0 ? new Uint8Array(buf) : null); })
      .catch((e) => { if (!cancelled) { setErr(String(e.message || e)); setBytes(null); } });
    return () => { cancelled = true; };
  }, [pid, item.id]);

  const host = useMemo(
    () => ({
      loadBytes: async (_assetId: string) => bytes as Uint8Array,
      saveBytes: async (_assetId: string, next: Uint8Array) => {
        await api(blobUrl(pid, item.id), { method: "PUT", body: next as any, headers: { "content-type": "application/octet-stream" } });
      },
      collab: async (_assetId: string) => ({
        wsUrl: wsOrigin("/ws/yjs"),
        roomId: item.room,
        role: readOnly ? "viewer" : "editor",
      }),
    }),
    [bytes, item.id, item.room, pid, readOnly],
  );

  useEffect(() => {
    if (!bytes) return;
    const el = boxRef.current;
    if (!el) return;
    let last = "";
    const read = () => {
      const st = el.querySelector('[data-testid="collaboration-status"]');
      const text = (st?.textContent || st?.getAttribute("aria-label") || "").trim();
      const m = text.match(/(\d+)/);
      const count = m ? Math.max(1, parseInt(m[1], 10)) : 1;
      const key = String(count);
      if (key === last) return;
      last = key;
      onPresence?.({ names: [], count });
    };
    const mo = new MutationObserver(read);
    mo.observe(el, { childList: true, subtree: true, characterData: true });
    read();
    return () => mo.disconnect();
  }, [bytes, onPresence]);

  const onPick = async (file: File) => {
    setUploading(true);
    setErr("");
    try {
      const buf = new Uint8Array(await file.arrayBuffer());
      await api(blobUrl(pid, item.id), { method: "PUT", body: buf as any, headers: { "content-type": "application/octet-stream" } });
      setBytes(buf);
    } catch (e: any) {
      setErr(String(e.message || e));
    } finally {
      setUploading(false);
    }
  };

  if (bytes === undefined) return <div className="cfcx-loading">正在加载幻灯片…</div>;
  if (!bytes) {
    return (
      <div className="cfcx-empty">
        <div className="cfcx-empty-title">这个幻灯片还没有 pptx 文件</div>
        <div className="cfcx-muted">上传一个 .pptx 后即可在 Coffer 内协作编辑，改动会实时同步并写回存储。</div>
        <button className="cfcx-btn primary" disabled={uploading} onClick={() => fileRef.current?.click()}>{uploading ? "上传中…" : "选择 .pptx 文件"}</button>
        <input ref={fileRef} type="file" accept=".pptx,application/vnd.openxmlformats-officedocument.presentationml.presentation" hidden onChange={(e) => { const f = e.target.files?.[0]; if (f) void onPick(f); }} />
        {err ? <div className="cfcx-error">{err}</div> : null}
      </div>
    );
  }
  return (
    <div className="cfcx-editor-col">
      {hideChrome ? (err ? <div className="cfcx-inline-err">{err}</div> : null) : (
        <div className="cfcx-bar"><span className="cfcx-muted">Yjs 实时协同 · {userName}{readOnly ? "（只读）" : ""}</span>{err ? <span className="cfcx-error">{err}</span> : null}</div>
      )}
      <div className="cfcx-slides" ref={boxRef}>
        <SlidesEditor host={host as any} assetId={item.room} userName={userName} role={readOnly ? "viewer" : "editor"} onError={(m: string) => setErr(m)} />
      </div>
    </div>
  );
}

/* ---------------- 多维表格（coffer-bitable） ---------------- */
function BitablePane(props: { pid: number; item: ContentItem; readOnly: boolean; userName: string; onMeta: (meta: Record<string, unknown>) => Promise<void>; hideChrome?: boolean; onPresence?: (info: PresenceInfo) => void }) {
  const { pid, item, userName, onMeta, hideChrome = false, onPresence } = props;
  const [tableId, setTableId] = useState<string | null>(typeof item.meta.bitableTableId === "string" ? (item.meta.bitableTableId as string) : null);
  const [err, setErr] = useState("");
  const client = useMemo(() => new BitableClient({ baseUrl: "" }), []);

  useEffect(() => {
    if (tableId) return;
    let cancelled = false;
    (async () => {
      try {
        const { table } = await client.createTable(item.title || "未命名多维表格");
        // 建表默认 3 列：名称 / 状态 / 进度
        await client.createField(table.id, "名称", "text");
        await client.createField(table.id, "状态", "single_select", { choices: [{ name: "待开始" }, { name: "进行中" }, { name: "已完成" }] });
        await client.createField(table.id, "进度", "number");
        await onMeta({ ...item.meta, bitableTableId: table.id });
        if (!cancelled) setTableId(table.id);
      } catch (e: any) {
        if (!cancelled) setErr(String(e.message || e));
      }
    })();
    return () => { cancelled = true; };
  }, [client, item.meta, item.title, onMeta, tableId]);

  if (err) return <div className="cfcx-empty"><div className="cfcx-error">{err}</div></div>;
  if (!tableId) return <div className="cfcx-loading">正在初始化多维表格…</div>;
  return (
    <div className="cfcx-editor-col">
      {hideChrome ? null : (
        <div className="cfcx-bar"><span className="cfcx-muted">实时协同 · {userName} · /api/bitable 项目 {pid}</span></div>
      )}
      <div className="cfcx-bitable">
        <BitableGrid client={client} tableId={tableId} userName={userName} live={{ wsUrl: wsOrigin("/ws/bitable") }} onPresenceChange={(names, total) => onPresence?.({ names, count: total })} />
      </div>
    </div>
  );
}

/* ---------------- 工作区 ---------------- */
function ContentWorkspace(props: { opts: MountOptions }) {
  const { opts } = props;
  const { projectId: pid, archived = false, userName = "", hideSidebar = false, hideChrome = false, onPresence } = opts;
  const [items, setItems] = useState<ContentItem[]>([]);
  const [selected, setSelected] = useState<number | null>(null);
  const [docsPort, setDocsPort] = useState<number>(8732);
  const [err, setErr] = useState("");
  const [loading, setLoading] = useState(true);

  const refresh = useCallback(async (selectId?: number | null) => {
    try {
      const d = await api<{ items: ContentItem[] }>(`/api/projects/${pid}/content`);
      const list = sortTree(d.items || []);
      setItems(list);
      if (selectId !== undefined) setSelected(selectId);
      setErr("");
    } catch (e: any) {
      setErr(String(e.message || e));
    } finally {
      setLoading(false);
    }
  }, [pid]);

  useEffect(() => {
    void refresh(opts.initialItemId);
    api<{ docsPort: number }>("/api/content/config").then((c) => setDocsPort(c.docsPort)).catch(() => {});
  }, [refresh, opts.initialItemId]);

  const host = useMemo(
    () => ({
      createNode: async (kind: string, opts?: { parentId?: string | null }) => {
        const d = await api(`/api/projects/${pid}/content`, {
          method: "POST",
          body: JSON.stringify({ kind, parentId: opts?.parentId ? Number(opts.parentId) : undefined }),
        });
        await refresh(d.item.id);
        return { id: String(d.item.id), defaultTitle: d.item.title };
      },
      renameNode: async (id: string, title: string) => {
        await api(`/api/projects/${pid}/content/${id}`, { method: "PATCH", body: JSON.stringify({ title }) });
        await refresh();
      },
    }),
    [pid, refresh],
  );

  const current = items.find((x) => x.id === selected) || null;
  const rename = async (item: ContentItem) => {
    const next = window.prompt("重命名", item.title);
    if (!next || next.trim() === "" || next.trim() === item.title) return;
    try {
      await api(`/api/projects/${pid}/content/${item.id}`, { method: "PATCH", body: JSON.stringify({ title: next.trim() }) });
      await refresh();
    } catch (e: any) { setErr(String(e.message || e)); }
  };
  const remove = async (item: ContentItem) => {
    if (!window.confirm(`删除「${item.title || "未命名"}」？${item.kind === "folder" ? "文件夹内内容会一并删除。" : ""}`)) return;
    try {
      await api(`/api/projects/${pid}/content/${item.id}`, { method: "DELETE" });
      await refresh(selected === item.id ? null : undefined);
    } catch (e: any) { setErr(String(e.message || e)); }
  };

  const depthOf = (item: ContentItem): number => {
    let d = 0;
    let p = item.parentId;
    let guard = 0;
    while (p != null && guard++ < 16) {
      const parent = items.find((x) => x.id === p);
      if (!parent) break;
      d += 1;
      p = parent.parentId;
    }
    return d;
  };

  return (
    <div className={`cfcx-root${hideSidebar ? " cfcx-root--solo" : ""}`}>
      {hideSidebar ? null : (
      <aside className="cfcx-side">
        <div className="cfcx-side-top">
          <span className="cfcx-side-title">内容</span>
          {archived ? null : <CreateMenu host={host as any} onCreated={async () => { await refresh(); }} />}
        </div>
        {err ? <div className="cfcx-error cfcx-side-err">{err}</div> : null}
        {loading ? <div className="cfcx-loading">加载中…</div> : null}
        {!loading && items.length === 0 ? (
          <div className="cfcx-side-empty">
            <div>还没有文档、表格或幻灯片</div>
            <div className="cfcx-muted">用上方「新建」创建第一个内容，或导入已有文件。</div>
          </div>
        ) : null}
        <ul className="cfcx-list">
          {items.map((it) => (
            <li
              key={it.id}
              className={`cfcx-item${selected === it.id ? " on" : ""} cfcx-item--${it.kind}`}
              style={{ paddingLeft: 10 + depthOf(it) * 14 }}
              onClick={() => setSelected(it.id)}
              onDoubleClick={() => { if (!archived) void rename(it); }}
              title={`${KIND_LABEL[it.kind] || it.kind} · ${it.title || "未命名"}（双击重命名）`}
            >
              <span className={`cfcx-ico cfcx-ico--${it.kind}`}>
                {it.kind === "folder" ? "▸" : it.kind === "doc" ? "文" : it.kind === "sheet" ? "表" : it.kind === "slides" ? "演" : "多"}
              </span>
              <span className="cfcx-item-name">{it.title || "未命名"}</span>
              {!archived ? (
                <button className="cfcx-item-del" title="删除" onClick={(e) => { e.stopPropagation(); void remove(it); }}>×</button>
              ) : null}
            </li>
          ))}
        </ul>
      </aside>
      )}
      <section className="cfcx-main">
        {!current ? (
          <div className="cfcx-empty cfcx-empty--big">
            <div className="cfcx-empty-title">Coffer 内容中心</div>
            <div className="cfcx-muted">文档（Plate）、电子表格（Univer）、幻灯片（pptx-viewer）与多维表格都支持多人在线实时协同。从左侧选择或新建内容开始。</div>
          </div>
        ) : current.kind === "folder" ? (
          <div className="cfcx-empty">
            <div className="cfcx-empty-title">{current.title || "未命名文件夹"}</div>
            <div className="cfcx-muted">共 {items.filter((x) => x.parentId === current.id).length} 个子项。文件夹仅用于组织，不含正文。</div>
          </div>
        ) : (
          <>
            {hideChrome ? null : (
              <header className="cfcx-head">
                <span className="cfcx-kind">{KIND_LABEL[current.kind]}</span>
                <span className="cfcx-title">{current.title || "未命名"}</span>
                <span className="cfcx-room" title="协同房间">{current.room}</span>
              </header>
            )}
            <div className="cfcx-body">
              {current.kind === "doc" ? <DocPane key={current.id} pid={pid} item={current} docsPort={docsPort} readOnly={archived} userName={userName} hideChrome={hideChrome} onPresence={onPresence} /> : null}
              {current.kind === "sheet" ? <SheetPane key={current.id} pid={pid} item={current} readOnly={archived} userName={userName} hideChrome={hideChrome} onPresence={onPresence} /> : null}
              {current.kind === "slides" ? <SlidesPane key={current.id} pid={pid} item={current} readOnly={archived} userName={userName} hideChrome={hideChrome} onPresence={onPresence} /> : null}
              {current.kind === "table" ? (
                <BitablePane
                  key={current.id}
                  pid={pid}
                  item={current}
                  readOnly={archived}
                  userName={userName}
                  onMeta={async (meta) => {
                    await api(`/api/projects/${pid}/content/${current.id}`, { method: "PATCH", body: JSON.stringify({ meta }) });
                    await refresh();
                  }}
                  hideChrome={hideChrome}
                  onPresence={onPresence}
                />
              ) : null}
            </div>
          </>
        )}
      </section>
    </div>
  );
}

const roots = new WeakMap<HTMLElement, Root>();

export function mountContentWorkspace(root: HTMLElement, opts: MountOptions): () => void {
  let r = roots.get(root);
  if (!r) {
    r = createRoot(root);
    roots.set(root, r);
  }
  r.render(<ContentWorkspace opts={opts} />);
  return () => {
    r?.unmount();
    roots.delete(root);
  };
}

export function unmountContentWorkspace(root: HTMLElement): void {
  const r = roots.get(root);
  if (r) {
    r.unmount();
    roots.delete(root);
  }
}
