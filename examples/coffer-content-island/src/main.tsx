import React, { useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from "react";
import { createRoot, type Root } from "react-dom/client";
import i18next from "i18next";
import { initReactI18next } from "react-i18next";

import "@coffer-ui/core/tokens.css";
import "@coffer-ui/create/styles.css";
import "./island.css";

import type { DocsHostAdapter, DocsEmbedKind } from "@coffer-ui/docs";
import { CreateMenu } from "@coffer-ui/create";

// 样式按内容类型懒加载：首屏只加载基础 island.css（tokens + create + 壳样式），
// 文档/表格/幻灯片/多维表格各自的大样式包在对应内容首次打开时再加载。
const stylePromises = new Map<string, Promise<void>>();
function ensureStyle(name: string): Promise<void> {
  const key = `style-${name}`;
  const existing = stylePromises.get(key);
  if (existing) return existing;
  const promise = new Promise<void>((resolve) => {
    const id = `cofferUiStyle-${name}`;
    let link = document.getElementById(id) as HTMLLinkElement | null;
    if (link) {
      if ((link as any).__loaded) { resolve(); return; }
      link.addEventListener("load", () => resolve(), { once: true });
      link.addEventListener("error", () => resolve(), { once: true });
      return;
    }
    link = document.createElement("link");
    link.id = id;
    link.rel = "stylesheet";
    link.href = `/coffer-ui/chunks/style-${name}.css`;
    link.addEventListener("load", () => { (link as any).__loaded = true; resolve(); }, { once: true });
    link.addEventListener("error", () => resolve(), { once: true });
    document.head.appendChild(link);
  });
  stylePromises.set(key, promise);
  return promise;
}
function ensureContentStyles(kind: "doc" | "sheet" | "slides" | "table"): Promise<void> {
  if (kind === "doc") return Promise.all([ensureStyle("docs"), ensureStyle("katex")]).then(() => undefined);
  if (kind === "sheet") return ensureStyle("sheet");
  if (kind === "slides") return ensureStyle("slides");
  return ensureStyle("bitable");
}

// 按内容类型懒加载：文档(Plate)、电子表格(Univer)、幻灯片(pptx-viewer)、多维表格分别打包为
// 独立 chunk，只在对应类型的标签页/嵌入块挂载时才动态加载，避免打开任意内容都下载全部 20MB 依赖。
type DocsModule = typeof import("@coffer-ui/docs");
type SheetModule = typeof import("@coffer-ui/sheet");
type SlidesModule = typeof import("@coffer-ui/slides");
type BitableModule = typeof import("@coffer-ui/bitable");

// pptx-react-viewer 内部直接调用 useTranslation()，不自带 I18nextProvider / i18n 实例；
// 宿主必须在渲染 SlidesEditor 前初始化全局 i18next，否则读取 i18n.options.resources 崩溃。
function ensureSlidesI18n(mod: SlidesModule) {
  if (i18next.isInitialized) return;
  void i18next.use(initReactI18next).init({
    lng: "zh-CN",
    fallbackLng: "en",
    resources: { "zh-CN": { translation: { ...mod.slidesTranslationsEn, ...mod.slidesTranslationsZh } }, en: { translation: mod.slidesTranslationsEn } },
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
  /** 只读（归档项目或只读成员 viewer）；不传时兼容旧调用按 archived 处理 */
  readOnly?: boolean;
  userName?: string;
  /** 深链聚焦的内容节点 id（白板 doc 卡进入内容中心时选中对应文档） */
  initialItemId?: number;
  /** 只渲染右侧编辑区（内容列表由宿主侧栏提供） */
  hideSidebar?: boolean;
  /** 精简编辑区外壳：不渲染标题头和协同状态条（由宿主标签页等承载） */
  hideChrome?: boolean;
  /** 在线成员变化回调（宿主用它把在线状态压缩到标签页） */
  onPresence?: (info: PresenceInfo) => void;
  /** 宿主承接新建内容（如标签页模式；未提供时文档页的「新建」不可用） */
  onCreateContent?: (kind: ContentKind) => void | Promise<void>;
  /** 宿主承接删除内容（同步关闭标签页/刷新侧栏） */
  onDeleteContent?: (item: ContentItem) => void | Promise<void>;
  /** 文档标题等元数据保存后通知宿主刷新侧栏与标签页 */
  onContentChanged?: () => void | Promise<void>;
  /** 在宿主标签页/内容中心打开指定的内容项（文档内嵌入块页脚“打开”按钮） */
  onOpenContent?: (itemId: number) => void | Promise<void>;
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
function DocPane(props: {
  pid: number;
  item: ContentItem;
  docsPort: number;
  readOnly: boolean;
  userName: string;
  hideChrome?: boolean;
  onPresence?: (info: PresenceInfo) => void;
  onCreateContent?: (kind: ContentKind) => void | Promise<void>;
  onDeleteContent?: (item: ContentItem) => void | Promise<void>;
  onContentChanged?: () => void | Promise<void>;
  onOpenContent?: (itemId: number) => void | Promise<void>;
}) {
  const { pid, item, docsPort, readOnly, userName, onPresence, onCreateContent, onDeleteContent, onContentChanged, onOpenContent } = props;
  const [error, setError] = useState("");
  const [DocsView, setDocsView] = useState<ComponentType<any> | null>(null);
  useEffect(() => {
    let alive = true;
    Promise.all([ensureContentStyles("doc"), import("@coffer-ui/docs")]).then(([, mod]) => { if (alive) setDocsView(() => mod.DocsDocumentView); })
      .catch((e) => { if (alive) setError(String((e as Error)?.message || e)); });
    return () => { alive = false; };
  }, []);
  const initialTitle = item.title || "未命名文档";
  const [title, setTitle] = useState(initialTitle);
  const titleRef = useRef(title);
  const savedTitleRef = useRef(initialTitle);
  const titleTimerRef = useRef<number | undefined>(undefined);
  titleRef.current = title;

  useEffect(() => {
    const next = item.title || "未命名文档";
    savedTitleRef.current = next;
    setTitle(next);
    titleRef.current = next;
  }, [item.id, item.title]);

  useEffect(() => () => window.clearTimeout(titleTimerRef.current), []);

  // 回调必须保持引用稳定：DocsPlateEditorRuntime 的初始化 effect 依赖 onSyncStateChange。
  const onSyncStateChange = useCallback(() => {}, []);
  // 宿主回调单独放 ref：remote 必须保持引用稳定，否则父组件每次重渲染都会重建
  // provider，导致连接反复断开重连并丢失在线成员 awareness。
  const onPresenceRef = useRef(onPresence);
  onPresenceRef.current = onPresence;
  const [remote, setRemote] = useState<any | null>(null);
  useEffect(() => {
    let alive = true;
    setRemote(null);
    setError("");
    (async () => {
      if (readOnly) {
        // 只读成员 / 归档项目：不连文档协同 WS，直接拉取服务端 Yjs 快照以只读方式渲染。
        const res = await fetch(`/api/projects/${pid}/content/${item.id}/yjs`, { credentials: "same-origin" });
        if (!res.ok) {
          let msg = `HTTP ${res.status}`;
          try { const j = await res.json(); if (j?.error) msg = j.error; } catch { /* ignore */ }
          throw new Error(msg);
        }
        let snapshot: Uint8Array | null = null;
        if (res.status !== 204) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength > 0) snapshot = new Uint8Array(buf);
        }
        if (!alive) return;
        setRemote({
          wsUrl: "",
          docId: item.room,
          token: "",
          snapshot,
          snapshotOnly: true,
          initialPlainText: null as string | null,
          userName,
          onPresenceChange: (others: string[], total: number) => onPresenceRef.current?.({ names: others, count: total }),
        });
        return;
      }
      // 可编辑成员：先向主服务领取绑定 room 的短期协同票据，再连文档协同 WS。
      const ticket = await api<{ token: string }>(`/api/projects/${pid}/content/${item.id}/collab-ticket`, { method: "POST" });
      if (!alive) return;
      setRemote({
        wsUrl: docsWsUrl(docsPort),
        docId: item.room,
        token: ticket.token,
        snapshot: null,
        snapshotOnly: false,
        initialPlainText: null as string | null,
        userName,
        onPresenceChange: (others: string[], total: number) => onPresenceRef.current?.({ names: others, count: total }),
        onDigestDue: (plainText: string) => {
          void api(`/api/projects/${pid}/content/${item.id}/text`, { method: "PUT", body: JSON.stringify({ plaintext: plainText }) }).catch(() => {});
        },
      });
    })().catch((e) => { if (alive) setError(String((e as Error)?.message || e)); });
    return () => { alive = false; };
  }, [docsPort, item.id, item.room, pid, readOnly, userName]);

  const commitTitle = useCallback(
    async (raw?: string) => {
      window.clearTimeout(titleTimerRef.current);
      titleTimerRef.current = undefined;
      const next = (raw ?? titleRef.current).trim();
      if (!next) {
        setTitle(savedTitleRef.current);
        titleRef.current = savedTitleRef.current;
        return;
      }
      if (next === savedTitleRef.current) return;
      try {
        const res = await api<{ item?: { title?: string } }>(`/api/projects/${pid}/content/${item.id}`, {
          method: "PATCH",
          body: JSON.stringify({ title: next }),
        });
        const saved = res?.item?.title || next;
        savedTitleRef.current = saved;
        if (titleRef.current.trim() === next) {
          setTitle(saved);
          titleRef.current = saved;
        }
        setError("");
        await onContentChanged?.();
      } catch (err) {
        setTitle(savedTitleRef.current);
        titleRef.current = savedTitleRef.current;
        setError(String((err as Error)?.message || err));
      }
    },
    [item.id, onContentChanged, pid],
  );

  const handleTitleChange = useCallback(
    (next: string) => {
      setTitle(next);
      titleRef.current = next;
      window.clearTimeout(titleTimerRef.current);
      if (!next.trim()) return;
      titleTimerRef.current = window.setTimeout(() => { void commitTitle(next); }, 600);
    },
    [commitTitle],
  );

  const handleTitleCommit = useCallback(() => {
    if (titleTimerRef.current !== undefined) void commitTitle();
  }, [commitTitle]);

  const handleShare = useCallback(() => {
    const url = `${location.origin}/projects?project=${pid}&tab=docs&doc=${item.id}`;
    try {
      void navigator.clipboard?.writeText(url).catch(() => {});
    } catch {
      // clipboard unavailable in non-secure contexts; the button still acknowledges the action
    }
  }, [item.id, pid]);

  const handleCreate = useCallback(() => {
    void onCreateContent?.("doc");
  }, [onCreateContent]);

  const handleDelete = useCallback(() => {
    void onDeleteContent?.(item);
  }, [item, onDeleteContent]);

  const uploadContentFile = useCallback(
    async (kind: "sheet" | "slides", file: File): Promise<{ itemId: number; title: string }> => {
      const fallbackTitle = kind === "sheet" ? "未命名电子表格" : "未命名幻灯片";
      const title = file.name.replace(/\.(xlsx|pptx)$/i, "").trim() || fallbackTitle;
      const created = await api<{ item: ContentItem }>(`/api/projects/${pid}/content`, {
        method: "POST",
        body: JSON.stringify({ kind, title }),
      });
      const buf = await file.arrayBuffer();
      await api(blobUrl(pid, created.item.id), {
        method: "PUT",
        body: new Uint8Array(buf),
        headers: { "content-type": "application/octet-stream" },
      });
      await onContentChanged?.();
      return { itemId: created.item.id, title: created.item.title || title };
    },
    [onContentChanged, pid],
  );

  const hostAdapter = useMemo<DocsHostAdapter>(
    () => ({
      uploadDocAsset: async (file: File) => {
        const buf = await file.arrayBuffer();
        const res = await api<{ id: number; url: string }>(`/api/projects/${pid}/doc-assets`, {
          method: "POST",
          body: buf,
          headers: { "content-type": file.type || "application/octet-stream" },
        });
        return { url: res.url, name: file.name };
      },
      uploadContentFile,
      uploadFile: async (kind, file) => {
        if (kind === "image") {
          const buf = await file.arrayBuffer();
          const res = await api<{ id: number; url: string }>(`/api/projects/${pid}/doc-assets`, {
            method: "POST",
            body: buf,
            headers: { "content-type": file.type || "application/octet-stream" },
          });
          return { url: res.url, fileName: file.name };
        }
        const uploaded = await uploadContentFile(kind, file);
        return { itemId: uploaded.itemId, title: uploaded.title, fileName: file.name };
      },
      listEmbedCandidates: async (kind: DocsEmbedKind) => {
        const d = await api<{ items: ContentItem[] }>(`/api/projects/${pid}/content`);
        return sortTree(d.items || [])
          .filter((entry) => entry.kind === kind)
          .map((entry) => ({ id: entry.id, title: entry.title || "未命名" }));
      },
      renderEmbed: ({ kind, itemId, readOnly: embedReadOnly }) => (
        <DocEmbedContent pid={pid} kind={kind} itemId={itemId} readOnly={embedReadOnly} userName={userName} />
      ),
      openContent: (_kind, itemId) => {
        void onOpenContent?.(itemId);
      },
    }),
    [onContentChanged, onOpenContent, pid, uploadContentFile, userName],
  );

  return (
    <div className="cfcx-doc-pane">
      {error ? <div className="cfcx-inline-err" role="alert">{error}</div> : null}
      <div className="cfcx-doc-view">
        {DocsView && remote ? (
          <DocsView
            canDeleteDocument={!readOnly && !!onDeleteContent}
            documentId={item.room}
            host={hostAdapter}
            onDeleteDocument={onDeleteContent ? handleDelete : undefined}
            onCreateDocument={onCreateContent ? handleCreate : undefined}
            onShare={handleShare}
            onSyncStateChange={onSyncStateChange}
            onTitleChange={handleTitleChange}
            onTitleCommit={handleTitleCommit}
            readOnly={readOnly}
            remote={remote as never}
            syncKey={`coffer-content-${pid}-${item.room}`}
            title={title}
            updatedAt={item.updatedMs}
            userName={userName}
            workspaceLabel="项目文档"
          />
        ) : (
          <div className="cfcx-loading">正在加载文档编辑器…</div>
        )}
      </div>
    </div>
  );
}

/** 文档内嵌内容块的真实渲染：复用页面里的 SheetPane / SlidesPane / BitablePane。 */
function DocEmbedContent(props: { pid: number; kind: DocsEmbedKind; itemId: number; readOnly: boolean; userName: string }) {
  const { pid, kind, itemId, readOnly, userName } = props;
  const [item, setItem] = useState<ContentItem | null | undefined>(undefined);
  const [err, setErr] = useState("");
  const label = kind === "sheet" ? "电子表格" : kind === "slides" ? "幻灯片" : "多维表格";

  useEffect(() => {
    let active = true;
    setItem(undefined);
    setErr("");
    api<{ items: ContentItem[] }>(`/api/projects/${pid}/content`)
      .then((d) => {
        if (!active) return;
        const found = sortTree(d.items || []).find((entry) => entry.id === itemId && entry.kind === kind);
        setItem(found ?? null);
      })
      .catch((e: any) => {
        if (!active) return;
        setErr(String(e?.message || e));
        setItem(null);
      });
    return () => { active = false; };
  }, [kind, pid, itemId]);

  if (item === undefined) return <div className="cfcx-embed-state">正在打开{label}…</div>;
  if (item === null) return <div className="cfcx-embed-state">{err || `引用的${label}已不存在，点击右上角重新选择`}</div>;

  if (kind === "sheet") {
    return (
      <div className="cfcx-embed-pane">
        <SheetPane key={item.id} pid={pid} item={item} readOnly={readOnly} userName={userName} hideChrome />
        {readOnly ? <div className="cfcx-embed-lock" title="只读模式" /> : null}
      </div>
    );
  }
  if (kind === "slides") {
    return (
      <div className="cfcx-embed-pane">
        <SlidesPane
          pid={pid}
          item={item}
          readOnly
          userName={userName}
          hideChrome
          viewerProps={{
            chromeLayout: "host",
            hiddenActions: [
              "file", "home", "insert", "draw", "design", "transitions", "animations",
              "slideShow", "record", "review", "view", "help",
              "share", "broadcast", "export", "undo", "redo", "notes", "fullscreen",
            ],
          }}
        />
      </div>
    );
  }
  return (
    <div className="cfcx-embed-pane">
      <BitablePane
        pid={pid}
        item={item}
        readOnly={readOnly}
        userName={userName}
        hideChrome
        onMeta={async (meta) => {
          const res = await api<{ item?: ContentItem }>(`/api/projects/${pid}/content/${itemId}`, {
            method: "PATCH",
            body: JSON.stringify({ meta }),
          });
          setItem((prev) => (res?.item ?? (prev ? { ...prev, meta } : prev)) as ContentItem);
        }}
      />
      {readOnly ? <div className="cfcx-embed-lock" title="只读模式" /> : null}
    </div>
  );
}

type SheetPaneProps = { pid: number; item: ContentItem; readOnly: boolean; userName: string; hideChrome?: boolean; workbookTools?: boolean; onPresence?: (info: PresenceInfo) => void };
function SheetPane(props: SheetPaneProps) {
  const [mod, setMod] = useState<SheetModule | null>(null);
  useEffect(() => {
    let alive = true;
    ensureContentStyles("sheet").then(() => import("@coffer-ui/sheet")).then((m) => { if (alive) setMod(m); });
    return () => { alive = false; };
  }, []);
  if (!mod) return <div className="cfcx-loading">正在加载电子表格组件…</div>;
  return <SheetPaneInner {...props} mod={mod} />;
}
function SheetPaneInner(props: SheetPaneProps & { mod: SheetModule }) {
  const { pid, item, readOnly, userName, hideChrome = false, workbookTools = false, onPresence, mod } = props;
  const [bytes, setBytes] = useState<Uint8Array | null | undefined>(undefined);
  const [blobRev, setBlobRev] = useState<number | null>(null);
  const [wsEpoch, setWsEpoch] = useState(0);
  const [blobVersion, setBlobVersion] = useState<number | null>(null);
  const blobVersionRef = useRef(0);
  const [err, setErr] = useState("");
  const [collabState, setCollabState] = useState("connecting");
  const [rev, setRev] = useState(0);
  const [peers, setPeers] = useState<string[]>([]);
  const clientRef = useRef<any>(null);
  const handleRef = useRef<any>(null);
  const seenPeersRef = useRef<Set<string>>(new Set());
  const peerClientsRef = useRef<Map<string, string>>(new Map());
  const mountedRef = useRef(true);
  const readyRef = useRef<{ promise: Promise<void>; resolve: () => void } | null>(null);
  if (!readyRef.current) {
    let resolve: () => void = () => {};
    const promise = new Promise<void>((r) => { resolve = r; });
    readyRef.current = { promise, resolve };
  }
  const applyChainRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => () => { mountedRef.current = false; }, []);

  useEffect(() => {
    let cancelled = false;
    setBytes(undefined);
    setBlobRev(null);
    setBlobVersion(null);
    blobVersionRef.current = 0;
    setErr("");
    (async () => {
      try {
        const res = await fetch(blobUrl(pid, item.id), { credentials: "same-origin" });
        if (!res.ok) {
          let msg = `HTTP ${res.status}`;
          try { const j = await res.json(); if (j?.error) msg = j.error; } catch { /* ignore */ }
          throw new Error(msg);
        }
        const savedRev = Math.max(0, Number(res.headers.get("x-coffer-sheet-rev") || 0) || 0);
        const savedVersion = Math.max(0, Number(res.headers.get("x-coffer-blob-rev") || 0) || 0);
        blobVersionRef.current = savedVersion;
        let next: Uint8Array | null = null;
        if (res.status !== 204) {
          const buf = await res.arrayBuffer();
          if (buf.byteLength > 0) next = new Uint8Array(buf);
        }
        if (cancelled) return;
        setBlobRev(savedRev);
        setBlobVersion(savedVersion);
        setBytes(next);
      } catch (e: any) {
        if (!cancelled) {
          setErr(String(e.message || e));
          setBlobRev(0);
          setBytes(null);
        }
      }
    })();
    return () => { cancelled = true; };
  }, [pid, item.id]);

  // 远端 changeset 串行回放到 Univer：先等编辑器 ready，避免 welcome 回放的增量早于 handle 就绪而丢失。
  const enqueueRemote = useCallback((mutations: any[]) => {
    applyChainRef.current = applyChainRef.current.then(async () => {
      await readyRef.current?.promise;
      if (!mountedRef.current) return;
      const handle = handleRef.current;
      if (handle?.applyRemoteMutations) await handle.applyRemoteMutations(mutations);
    });
    return applyChainRef.current;
  }, []);

  const onEditorReady = useCallback((h: any) => {
    handleRef.current = h;
    readyRef.current?.resolve();
  }, []);

  useEffect(() => {
    if (readOnly || bytes === undefined || blobRev === null) return;
    const wsUrl = `${wsOrigin(`/ws/sheet/${item.room}`)}`;
    const client = new mod.SheetCollabClient({
      wsUrl,
      docId: item.room,
      clientId: `c-${Math.random().toString(36).slice(2, 8)}`,
      role: "editor",
      userName,
      initialRev: blobRev,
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
        if (cs.clientId && cs.clientId === client.id) return;
        return enqueueRemote(cs.mutations as any[]);
      },
    });
    client.connect();
    clientRef.current = client;
    return () => {
      client.close();
      if (clientRef.current === client) clientRef.current = null;
      seenPeersRef.current.clear();
      peerClientsRef.current.clear();
    };
  }, [item.room, readOnly, userName, bytes, blobRev, wsEpoch, enqueueRemote, mod]);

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

  // 乐观锁写回：PUT 带 x-coffer-blob-base-rev；409 时刷新 base、等协同 rev 追上/重新同步后重放。
  const saveBlob = useCallback(async (buf: ArrayBuffer | Uint8Array) => {
    if (readOnly) return;
    let lastErr: any = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const sentRev = Math.max(clientRef.current?.currentRev ?? 0, blobRev ?? 0);
      const res = await fetch(blobUrl(pid, item.id), {
        method: "PUT",
        credentials: "same-origin",
        body: new Uint8Array(buf) as any,
        headers: {
          "content-type": "application/octet-stream",
          "x-coffer-sheet-rev": String(sentRev),
          "x-coffer-blob-base-rev": String(blobVersionRef.current),
        },
      });
      if (res.ok) {
        const j = await res.json().catch(() => null);
        const nextVersion = Math.max(0, (Number(j?.blobRev ?? res.headers.get("x-coffer-blob-rev") ?? 0) || 0)) || blobVersionRef.current + 1;
        blobVersionRef.current = nextVersion;
        setBlobVersion(nextVersion);
        return;
      }
      const j = await res.json().catch(() => null);
      if (res.status === 409) {
        const latest = Math.max(0, (Number(j?.blobRev ?? res.headers.get("x-coffer-blob-rev") ?? 0) || 0));
        let latestSheet = Math.max(0, (Number(j?.sheetRev ?? res.headers.get("x-coffer-sheet-rev") ?? 0) || 0));
        if (latest > 0) { blobVersionRef.current = latest; setBlobVersion(latest); }
        lastErr = new Error(j?.error || "内容已被其他协作者更新，正在重试");
        // 若本地协同客户端未连上或落后于服务端，先从本地已应用到的 rev 重连，
        // 让 welcome 回放缺失增量（不能直接以 latestSheet 重连，否则会跳过本地尚未应用的变更）；
        // 重连前等本地增量回放链清空，避免回放与本地编辑交错。
        const c0 = clientRef.current;
        const localRev = c0?.currentRev ?? 0;
        const localSynced = c0?.currentStatus === "synced" && localRev >= latestSheet;
        if (!localSynced) {
          await applyChainRef.current;
          setBlobRev(localRev);
          setWsEpoch((n) => n + 1);
        }
        // 等协同客户端恢复 synced 且 rev 追上最新版本，再带着新 base 重放本地快照。
        const deadline = Date.now() + 2600;
        while (Date.now() < deadline) {
          const c = clientRef.current;
          if (!c) break;
          if (c.currentStatus === "synced" && c.currentRev >= latestSheet) break;
          await new Promise((r) => window.setTimeout(r, 120));
        }
        continue;
      }
      let msg = `HTTP ${res.status}`;
      if (j?.error) msg = j.error;
      throw new Error(msg);
    }
    throw lastErr || new Error("保存冲突，请稍后重试");
  }, [blobRev, item.id, pid, readOnly]);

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
        <mod.XlsxEditor
          initialBytes={bytes}
          readOnly={readOnly}
          workbookTools={workbookTools && !readOnly}
          fileName={item.title || "工作簿"}
          onLocalMutations={(muts) => { if (!readOnly) clientRef.current?.submit(muts); }}
          onReady={onEditorReady}
          onSave={saveBlob}
        />
      </div>
    </div>
  );
}

/* ---------------- 幻灯片（pptx-viewer + y-websocket） ---------------- */
type SlidesPaneProps = { pid: number; item: ContentItem; readOnly: boolean; userName: string; hideChrome?: boolean; onPresence?: (info: PresenceInfo) => void; viewerProps?: Record<string, unknown> };
function SlidesPane(props: SlidesPaneProps) {
  const [mod, setMod] = useState<SlidesModule | null>(null);
  useEffect(() => {
    let alive = true;
    ensureContentStyles("slides").then(() => import("@coffer-ui/slides")).then((m) => { ensureSlidesI18n(m); if (alive) setMod(m); });
    return () => { alive = false; };
  }, []);
  if (!mod) return <div className="cfcx-loading">正在加载幻灯片组件…</div>;
  return <SlidesPaneInner {...props} mod={mod} />;
}
function SlidesPaneInner(props: SlidesPaneProps & { mod: SlidesModule }) {
  const { pid, item, readOnly, userName, hideChrome = false, onPresence, viewerProps, mod } = props;
  const [bytes, setBytes] = useState<Uint8Array | null | undefined>(undefined);
  const [err, setErr] = useState("");
  const [uploading, setUploading] = useState(false);
  const blobVersionRef = useRef(0);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const boxRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    let cancelled = false;
    setBytes(undefined);
    blobVersionRef.current = 0;
    (async () => {
      const res = await fetch(blobUrl(pid, item.id), { credentials: "same-origin" });
      if (!res.ok) {
        let msg = `HTTP ${res.status}`;
        try { const j = await res.json(); if (j?.error) msg = j.error; } catch { /* ignore */ }
        throw new Error(msg);
      }
      const ver = Math.max(0, Number(res.headers.get("x-coffer-blob-rev") || 0) || 0);
      blobVersionRef.current = ver;
      if (res.status === 204) return null;
      const buf = await res.arrayBuffer();
      return buf.byteLength > 0 ? new Uint8Array(buf) : null;
    })()
      .then((next) => { if (!cancelled) setBytes(next); })
      .catch((e) => { if (!cancelled) { setErr(String(e.message || e)); setBytes(null); } });
    return () => { cancelled = true; };
  }, [pid, item.id]);

  const saveSlidesBytes = async (next: Uint8Array) => {
    if (readOnly) return;
    let lastErr: any = null;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const res = await fetch(blobUrl(pid, item.id), {
        method: "PUT",
        credentials: "same-origin",
        body: next as any,
        headers: {
          "content-type": "application/octet-stream",
          "x-coffer-blob-base-rev": String(blobVersionRef.current),
        },
      });
      if (res.ok) {
        const j = await res.json().catch(() => null);
        const nextVersion = Math.max(0, (Number(j?.blobRev ?? res.headers.get("x-coffer-blob-rev") ?? 0) || 0)) || blobVersionRef.current + 1;
        blobVersionRef.current = nextVersion;
        return;
      }
      const j = await res.json().catch(() => null);
      if (res.status === 409) {
        const latest = Math.max(0, (Number(j?.blobRev ?? res.headers.get("x-coffer-blob-rev") ?? 0) || 0));
        if (latest > 0) blobVersionRef.current = latest;
        lastErr = new Error(j?.error || "内容已被其他协作者更新，正在重试");
        // 等 Yjs 协同收敛（对端页面变更先同步进当前文档模型），再用新 base 重放导出。
        await new Promise((r) => window.setTimeout(r, 800 * (attempt + 1)));
        continue;
      }
      let msg = `HTTP ${res.status}`;
      if (j?.error) msg = j.error;
      throw new Error(msg);
    }
    throw lastErr || new Error("幻灯片保存冲突，请稍后重试");
  };

  const host = useMemo(
    () => ({
      loadBytes: async (_assetId: string) => bytes as Uint8Array,
      saveBytes: async (_assetId: string, next: Uint8Array) => {
        await saveSlidesBytes(next);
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
      const res = await fetch(blobUrl(pid, item.id), { method: "PUT", credentials: "same-origin", body: buf as any, headers: { "content-type": "application/octet-stream" } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json().catch(() => null);
      blobVersionRef.current = Math.max(0, (Number(j?.blobRev ?? res.headers.get("x-coffer-blob-rev") ?? 0) || 0));
      setBytes(buf);
    } catch (e: any) {
      setErr(String(e.message || e));
    } finally {
      setUploading(false);
    }
  };

  if (bytes === undefined) return <div className="cfcx-loading">正在加载幻灯片…</div>;
  if (!bytes) {
    if (readOnly) {
      return (
        <div className="cfcx-empty">
          <div className="cfcx-empty-title">这个幻灯片还没有 pptx 文件</div>
          <div className="cfcx-muted">只读模式无法上传文件。</div>
        </div>
      );
    }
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
        <mod.SlidesEditor host={host as any} assetId={item.room} userName={userName} role={readOnly ? "viewer" : "owner"} localOnly={readOnly} viewerProps={viewerProps} onError={(m: string) => setErr(m)} />
      </div>
    </div>
  );
}

/* ---------------- 多维表格（coffer-bitable） ---------------- */
type BitablePaneProps = { pid: number; item: ContentItem; readOnly: boolean; userName: string; onMeta: (meta: Record<string, unknown>) => Promise<void>; hideChrome?: boolean; onPresence?: (info: PresenceInfo) => void };
function BitablePane(props: BitablePaneProps) {
  const [mod, setMod] = useState<BitableModule | null>(null);
  useEffect(() => {
    let alive = true;
    ensureContentStyles("table").then(() => import("@coffer-ui/bitable")).then((m) => { if (alive) setMod(m); });
    return () => { alive = false; };
  }, []);
  if (!mod) return <div className="cfcx-loading">正在加载多维表格组件…</div>;
  return <BitablePaneInner {...props} mod={mod} />;
}
function BitablePaneInner(props: BitablePaneProps & { mod: BitableModule }) {
  const { pid, item, readOnly, userName, onMeta, hideChrome = false, onPresence, mod } = props;
  const propTableId = typeof item.meta.bitableTableId === "string" ? (item.meta.bitableTableId as string) : null;
  const [tableId, setTableId] = useState<string | null>(propTableId);
  const [err, setErr] = useState("");
  const client = useMemo(() => new mod.BitableClient({ baseUrl: "" }), [mod]);
  const itemRef = useRef(item);
  itemRef.current = item;
  const onMetaRef = useRef(onMeta);
  onMetaRef.current = onMeta;
  const initStartedRef = useRef(false);
  const aliveRef = useRef(true);
  const liveConfig = useMemo(() => (readOnly ? undefined : { wsUrl: wsOrigin("/ws/bitable") }), [readOnly]);

  useEffect(() => () => { aliveRef.current = false; }, []);
  useEffect(() => {
    if (propTableId && propTableId !== tableId) setTableId(propTableId);
  }, [propTableId, tableId]);

  useEffect(() => {
    if (tableId || readOnly || initStartedRef.current) return;
    initStartedRef.current = true;
    (async () => {
      try {
        const { table } = await client.createTable(itemRef.current.title || "未命名多维表格");
        // 服务端按 project_docs.meta.bitableTableId 校验项目成员归属：建表后立刻绑定到本项目节点，
        // 再补建默认 3 列（名称 / 状态 / 进度）。绑定后即使节点刷新/props 更新也继续补列。
        await onMetaRef.current({ ...itemRef.current.meta, bitableTableId: table.id });
        if (aliveRef.current) setTableId(table.id);
        await client.createField(table.id, "名称", "text");
        await client.createField(table.id, "状态", "single_select", { choices: [{ name: "待开始" }, { name: "进行中" }, { name: "已完成" }] });
        await client.createField(table.id, "进度", "number");
      } catch (e: any) {
        initStartedRef.current = false;
        if (aliveRef.current) setErr(String(e.message || e));
      }
    })();
  }, [client, readOnly, tableId]);

  if (err) return <div className="cfcx-empty"><div className="cfcx-error">{err}</div></div>;
  if (!tableId && readOnly) return <div className="cfcx-empty"><div className="cfcx-empty-title">多维表格尚未初始化</div><div className="cfcx-muted">只读模式无法创建表格数据。</div></div>;
  if (!tableId) return <div className="cfcx-loading">正在初始化多维表格…</div>;
  return (
    <div className="cfcx-editor-col">
      {hideChrome ? null : (
        <div className="cfcx-bar"><span className="cfcx-muted">实时协同 · {userName} · /api/bitable 项目 {pid}</span></div>
      )}
      <div className="cfcx-bitable">
        <mod.BitableGrid
          client={client}
          tableId={tableId}
          userName={userName}
          readOnly={readOnly}
          live={liveConfig}
          onPresenceChange={(names, total) => onPresence?.({ names, count: total })}
        />
      </div>
    </div>
  );
}

/* ---------------- 工作区 ---------------- */
function ContentWorkspace(props: { opts: MountOptions }) {
  const { opts } = props;
  const { projectId: pid, archived = false, readOnly: readOnlyOpt, userName = "", hideSidebar = false, hideChrome = false, onPresence } = opts;
  const readOnly = readOnlyOpt ?? archived;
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
          {readOnly ? null : <CreateMenu host={host as any} onCreated={async () => { await refresh(); }} />}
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
              onDoubleClick={() => { if (!readOnly) void rename(it); }}
              title={`${KIND_LABEL[it.kind] || it.kind} · ${it.title || "未命名"}（双击重命名）`}
            >
              <span className={`cfcx-ico cfcx-ico--${it.kind}`}>
                {it.kind === "folder" ? "▸" : it.kind === "doc" ? "文" : it.kind === "sheet" ? "表" : it.kind === "slides" ? "演" : "多"}
              </span>
              <span className="cfcx-item-name">{it.title || "未命名"}</span>
              {!readOnly ? (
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
              {current.kind === "doc" ? <DocPane key={current.id} pid={pid} item={current} docsPort={docsPort} readOnly={readOnly} userName={userName} hideChrome={hideChrome} onPresence={onPresence} onCreateContent={opts.onCreateContent} onDeleteContent={opts.onDeleteContent} onContentChanged={opts.onContentChanged || refresh} onOpenContent={opts.onOpenContent || ((id: number) => { void refresh(id); })} /> : null}
              {current.kind === "sheet" ? <SheetPane key={current.id} pid={pid} item={current} readOnly={readOnly} userName={userName} hideChrome={hideChrome} workbookTools onPresence={onPresence} /> : null}
              {current.kind === "slides" ? <SlidesPane key={current.id} pid={pid} item={current} readOnly={readOnly} userName={userName} hideChrome={hideChrome} onPresence={onPresence} /> : null}
              {current.kind === "table" ? (
                <BitablePane
                  key={current.id}
                  pid={pid}
                  item={current}
                  readOnly={readOnly}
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

// ESM 入口（esbuild splitting 输出）无法用 global-name 挂到 window，加载完成后显式暴露给宿主壳。
if (typeof window !== "undefined") {
  (window as unknown as { CofferUI?: unknown }).CofferUI = { mountContentWorkspace, unmountContentWorkspace };
}
