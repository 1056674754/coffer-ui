import React, { useEffect, useRef, useState } from "react";

import { CodeBlockPlugin, CodeLinePlugin } from "@platejs/code-block/react";
import { IndentPlugin } from "@platejs/indent/react";
import { BulletedListRules, OrderedListRules, TaskListRules } from "@platejs/list";
import { ListPlugin } from "@platejs/list/react";
import { BasicBlocksPlugin, BasicMarksPlugin, H1Plugin, H2Plugin, H3Plugin, H4Plugin, H5Plugin, H6Plugin } from "@platejs/basic-nodes/react";
import {
  BlockquoteRules,
  BoldRules,
  CodeRules,
  HeadingRules,
  HorizontalRuleRules,
  ItalicRules,
  MarkComboRules,
  StrikethroughRules,
  UnderlineRules,
} from "@platejs/basic-nodes";
import { YjsPlugin } from "@platejs/yjs/react";
import { KEYS } from "platejs";
import { createPlateEditor, Plate, PlateContainer, PlateContent } from "platejs/react";
import { createSlatePlugin } from "platejs";
import { BlockHandlePlugin, DndPlugin, DocsDragLayer } from "./DocsBlockHandle";
import { DndProvider } from "react-dnd";
import { HTML5Backend } from "react-dnd-html5-backend";
import * as Y from "yjs";

import { DocsBroadcastProvider } from "./DocsBroadcastProvider";
import { DocsIndexedDbProvider } from "./DocsIndexedDbProvider";
import { DocsCodeBlock } from "./DocsCodeBlock";
import { DocsLinkCard, DOCS_LINK_CARD_TYPE } from "./DocsLinkCard";
import { DocsContentEmbed } from "./DocsContentEmbed";
import { DocsImageEmbed } from "./DocsImageEmbed";
import { DocsFormulaBlock } from "./DocsFormulaBlock";
import { beginFileBlock } from "./DocsFileUpload";
import { DocsEditorRootContext, DocsHostContext, type DocsHostAdapter } from "./DocsHost";
import {
  DOCS_BITABLE_EMBED_TYPE,
  DOCS_FORMULA_BLOCK_TYPE,
  DOCS_IMAGE_EMBED_TYPE,
  DOCS_SHEET_EMBED_TYPE,
  DOCS_SLIDES_EMBED_TYPE,
} from "./embedTypes";
import { DocsSlashMenu } from "./DocsSlashMenu";
import { renderDocsBlockList } from "./DocsListBlock";
import { createInitialValue } from "./docsWorkspace";
import { parseDocsPlainText, serializeDocsPlainText } from "./docsPlainText";
import { KB_CLOUD_UPDATE_ORIGIN, KbHocuspocusProvider, type KbCloudStatus } from "./KbHocuspocusProvider";

export type DocsSyncState = "failed" | "loading" | "synced" | "syncing";

/**
 * 列表输入规则同型改写:包内 apply 是 toggleList——光标已在目标样式列表里时
 * 再打 "-"/"1."/"[]" 前缀会把块 toggle 回段落(1003 本地实测:有序列表第 2 项
 * 打 "2. " 直接断列表)。同型时改为「删掉前缀、保持原列表」(任务列表再补
 * checked),既不破列表也不留字面前缀。
 */
/* eslint-disable @typescript-eslint/no-explicit-any */
/** 围栏规则默认 apply(包内未导出,按 @platejs/code-block 实现复刻):块原地变代码块 */
function defaultCodeBlockApply(context: any, match: any): void {
  const editor = context.editor;
  editor.tf.removeNodes({ at: match.path });
  editor.tf.insertNodes(
    {
      children: [{ children: [{ text: "" }], type: editor.getType(KEYS.codeLine) }],
      type: editor.getType(KEYS.codeBlock),
    },
    { at: match.path },
  );
  const start = editor.api.start([...match.path, 0]);
  if (start) editor.tf.select(start);
}

function listRule(rule: any, listStyleType: string, sameTypeApply?: (context: any, match: any) => void): any {
  const originalApply = rule.apply;
  return {
    ...rule,
    apply: (context: any, match: any) => {
      const entry: { listStyleType?: string } | undefined = context?.editor?.api?.block?.()?.[0];
      if (entry?.listStyleType === listStyleType) {
        sameTypeApply?.(context, match);
        return true;
      }
      return originalApply(context, match);
    },
  };
}

/**
 * 代码块内禁触发 markdown 块级规则。包内只有 Blockquote/TaskList 自带同款
 * enabled 守卫,HR/Heading/项目符号/有序漏了——1003 本地实测:代码行里打
 * "--" 会触发 HR 规则把 code_line 原地改成 hr,腐蚀代码块结构。
 */
function guardOutsideCodeBlock(rule: any): any {
  const originalEnabled = rule.enabled;
  return {
    ...rule,
    enabled: (context: any) => {
      const editor = context?.editor;
      if (editor?.api?.some?.({ match: { type: [editor.getType(KEYS.codeBlock)] } })) return false;
      if (!originalEnabled) return true;
      return originalEnabled(context) !== false;
    },
  };
}

/** digest 上行防抖:本地写入(含远端合并)静默 1.5s 后序列化一次 */
const DIGEST_DEBOUNCE_MS = 1500;
/** 云端不可达时不能无限阻塞 local-first 编辑器初始化 */
const INITIAL_CLOUD_SYNC_WAIT_MS = 1500;

/**
 * 云端协同配置(独立路由 /kb-docs/:docId 专用;不传 = 旧项目页本地路径,零变化)。
 *
 * 并联拓扑:IndexedDB(本地持久化,先 hydrate)+ Broadcast(同浏览器多标签)
 * + Hocuspocus(云端,本 prop)挂在同一个 Y.Doc 上 —— local-first 语义保持:
 * 断线/被拒仍可写(IndexedDB 兜底),恢复后由 Yjs CRDT 合并。
 * 实现注:remote provider 在 effect 内创建(与 broadcast 同为手动 connect/destroy,
 * 不进 YjsPlugin options.providers 数组 —— 该数组在 usePlateEditor 装配期就固化,
 * 而 provider 必须等 ydoc 就绪后在 effect 里建,提前建会因构造即连接造成 StrictMode 泄漏)。
 */
export type DocsRemoteCollaboration = {
  /** 完整 WS 地址(含 ?token=&docId=) */
  readonly wsUrl: string;
  /** 文档 uuid(= Hocuspocus name,服务端交叉校验项) */
  readonly docId: string;
  /** kb_docs purpose-JWT(与 REST 同票) */
  readonly token: string;
  /** REST 预取的服务端快照;null = 服务端尚无内容(空文档由初始值兜底) */
  readonly snapshot: Uint8Array | null;
  /** 只读快照模式：只把 snapshot 应用到 Y.Doc，不连 IndexedDB / Broadcast / WebSocket，不写回。 */
  readonly snapshotOnly?: boolean;
  readonly initialPlainText?: string | null;
  readonly onCloudStatusChange?: (status: KbCloudStatus) => void;
  /** 正文变更防抖后的纯文本回调;页面负责 PUT /api/kb-docs/:id/digest 与重试 */
  readonly onDigestDue?: (plainText: string) => void;
  /** 当前用户显示名（用于协同在线成员） */
  readonly userName?: string;
  readonly userColor?: string;
  /** 在线成员回调：others 为其他在线成员名称（去重），total 含本机 */
  readonly onPresenceChange?: (others: string[], total: number) => void;
  /** 测试 seam:默认仍创建真实 Hocuspocus provider */
  readonly createProvider?: (options: {
    readonly wsUrl: string;
    readonly docId: string;
    readonly token: string;
    readonly document: Y.Doc;
    readonly onStatusChange?: (status: KbCloudStatus) => void;
    readonly onSynced?: () => void;
    readonly userName?: string;
    readonly userColor?: string;
    readonly onPresenceChange?: (others: string[], total: number) => void;
  }) => { destroy: () => void; waitForInitialSync?: boolean };
};

type DocsPlateEditorProps = {
  readonly documentId: string;
  readonly onSyncStateChange: (state: DocsSyncState) => void;
  readonly readOnly: boolean;
  readonly syncKey: string;
  readonly remote?: DocsRemoteCollaboration;
  readonly onEditorReady?: (editor: ReturnType<typeof createPlateEditor>) => void;
  /** 宿主适配器：内容嵌入块渲染、图片/文件上传等（不传时嵌入块只读展示占位） */
  readonly host?: DocsHostAdapter;
};

type DocsInitialValueOptions = {
  readonly documentId: string;
  readonly hasLocalContent: boolean;
  readonly initialPlainText?: string | null;
  readonly remoteSnapshot: Uint8Array | null;
};

function hasYjsSnapshotState(snapshot: Uint8Array | null): boolean {
  return snapshot !== null && snapshot.byteLength > 0;
}

export function resolveInitialEditorValue(options: DocsInitialValueOptions) {
  const hasRemoteSnapshot = hasYjsSnapshotState(options.remoteSnapshot);
  if (hasRemoteSnapshot || options.hasLocalContent) return null;
  if (options.initialPlainText !== undefined && options.initialPlainText !== null) {
    return parseDocsPlainText(options.initialPlainText);
  }
  return createInitialValue(options.documentId);
}

type DocsEditorRuntime = {
  readonly editor: ReturnType<typeof createPlateEditor>;
  readonly lifecycle: {
    failed: boolean;
    ready: boolean;
  };
  readonly persistenceProvider: DocsIndexedDbProvider;
  readonly syncKey: string;
  readonly ydoc: Y.Doc;
  destroyed: boolean;
  ownerReleased: boolean;
  pendingInitializations: number;
  viewCount: number;
  yjsInitialized: boolean;
};

function createDocsEditorRuntime(
  syncKey: string,
  onPersistenceState: (runtime: DocsEditorRuntime, state: DocsSyncState) => void,
): DocsEditorRuntime {
  const ydoc = new Y.Doc();
  const lifecycle = { failed: false, ready: false };
  let runtime: DocsEditorRuntime;
  const persistenceProvider = new DocsIndexedDbProvider(syncKey, ydoc, (state) => {
    onPersistenceState(runtime, state);
  });
  const editor = createPlateEditor({
    plugins: [
      DndPlugin,
      BlockHandlePlugin,
      BasicBlocksPlugin,
      BasicMarksPlugin,
      // markdown 输入规则(1003 owner 实拍纠偏:此前只接了列表族,标题/引用/
      // 分割线/行内样式全没接线 → 图例条宣传的快捷键大半不生效)
      // 挂在独立裸插件上:组插件(BasicBlocks)的 configure 在展开为子插件时
      // 会吃掉自己的 inputRules——列表规则之所以活着,正因为它挂在单插件上。
      // 标题规则的 # 前缀从 pluginKey(h1..h6)提取——规则必须挂在真标题插件上
      // (自带 h1..h6 节点定义;自造 key 宿主会与 BasicBlocks 展开的子插件撞 key)
      H1Plugin.configure({ inputRules: [guardOutsideCodeBlock(HeadingRules.markdown())] }),
      H2Plugin.configure({ inputRules: [guardOutsideCodeBlock(HeadingRules.markdown())] }),
      H3Plugin.configure({ inputRules: [guardOutsideCodeBlock(HeadingRules.markdown())] }),
      H4Plugin.configure({ inputRules: [guardOutsideCodeBlock(HeadingRules.markdown())] }),
      H5Plugin.configure({ inputRules: [guardOutsideCodeBlock(HeadingRules.markdown())] }),
      H6Plugin.configure({ inputRules: [guardOutsideCodeBlock(HeadingRules.markdown())] }),
      createSlatePlugin({
        key: "docs-markdown-input-rules",
        inputRules: [
          guardOutsideCodeBlock(BlockquoteRules.markdown()),
          // 围栏代码块:包内 CodeBlockRules 引擎先要求整块文本严格等于 "```"
          // 才轮到 resolveMatch,```ts 永远匹配不上——自写 insertBreak 规则
          // 支持 ```lang(Notion 习惯);语言写回 code_block.language(不启
          // syntax 高亮,零依赖渲染)
          {
            target: "insertBreak",
            priority: 100,
            resolve: (context: any) => {
              if (!context.isCollapsed) return undefined;
              const blockEntry = context.getBlockEntry?.();
              if (!blockEntry) return undefined;
              const [blockNode, path] = blockEntry;
              if (blockNode.type !== context.editor.getType(KEYS.p)) return undefined;
              const selection = context.editor.selection;
              if (!selection) return undefined;
              const endPoint = context.editor.api.end(path);
              if (!endPoint || !context.editor.api.isEnd(selection.focus, path)) return undefined;
              const blockText = context.getBlockStartText?.();
              const match = blockText ? /^```([A-Za-z0-9+#._-]*)$/.exec(blockText) : null;
              return match ? { lang: match[1], path } : undefined;
            },
            apply: (context: any, match: any) => {
              defaultCodeBlockApply(context, match);
              if (match?.lang) {
                context.editor.tf.setNodes({ lang: match.lang }, { at: match.path });
              }
              return true;
            },
          } as any,
          guardOutsideCodeBlock(HorizontalRuleRules.markdown()),
          // 空行退出代码块(Notion 习惯):包内 withCodeBlock 的 Enter 永远新建
          // code_line,没有出口——用户写完代码会被困在块里。空且末位的
          // code_line 上按 Enter = 代码块后插段落并把光标移过去
          {
            target: "insertBreak",
            priority: 90,
            resolve: (context: any) => {
              if (!context.isCollapsed) return undefined;
              const blockEntry = context.getBlockEntry?.();
              if (!blockEntry) return undefined;
              const [blockNode, path] = blockEntry;
              if (blockNode.type !== context.editor.getType(KEYS.codeLine)) return undefined;
              const text = blockNode.children?.[0]?.text ?? "";
              if (text !== "") return undefined;
              const parent = context.editor.api.parent(path);
              if (!parent) return undefined;
              const [parentNode, parentPath] = parent;
              if (parentNode.children.length - 1 !== path[path.length - 1]) return undefined;
              return { blockIndex: parentPath[0] };
            },
            apply: (context: any, match: any) => {
              const editor = context.editor;
              const insertPath: number[] = [match.blockIndex + 1];
              editor.tf.insertNodes({ children: [{ text: "" }], type: editor.getType(KEYS.p) }, { at: insertPath });
              const start = editor.api.start(insertPath);
              if (start) editor.tf.select(start);
              return true;
            },
          } as any,
          BoldRules.markdown(),
          ItalicRules.markdown(),
          CodeRules.markdown(),
          StrikethroughRules.markdown(),
          UnderlineRules.markdown(),
          MarkComboRules.markdown({ variant: "boldItalic" }),
          MarkComboRules.markdown({ variant: "boldUnderline" }),
          MarkComboRules.markdown({ variant: "italicUnderline" }),
          MarkComboRules.markdown({ variant: "boldItalicUnderline" }),
        ],
      }),
      IndentPlugin.configure({ inject: { targetPlugins: [...KEYS.heading, KEYS.p, KEYS.blockquote] } }),
      CodeBlockPlugin.withComponent(DocsCodeBlock),
      CodeLinePlugin,
      createSlatePlugin({
        key: DOCS_LINK_CARD_TYPE,
        node: { component: DocsLinkCard, isElement: true, isVoid: true },
      }),
      createSlatePlugin({
        key: DOCS_BITABLE_EMBED_TYPE,
        node: { component: DocsContentEmbed, isElement: true, isVoid: true },
      }),
      createSlatePlugin({
        key: DOCS_SHEET_EMBED_TYPE,
        node: { component: DocsContentEmbed, isElement: true, isVoid: true },
      }),
      createSlatePlugin({
        key: DOCS_SLIDES_EMBED_TYPE,
        node: { component: DocsContentEmbed, isElement: true, isVoid: true },
      }),
      createSlatePlugin({
        key: DOCS_IMAGE_EMBED_TYPE,
        node: { component: DocsImageEmbed, isElement: true, isVoid: true },
      }),
      createSlatePlugin({
        key: DOCS_FORMULA_BLOCK_TYPE,
        node: { component: DocsFormulaBlock, isElement: true, isVoid: true },
      }),
      ListPlugin.configure({
        inject: { targetPlugins: [...KEYS.heading, KEYS.p, KEYS.blockquote] },
        inputRules: [
          guardOutsideCodeBlock(
            listRule(BulletedListRules.markdown({ variant: "-" }), KEYS.ul, (ctx, match) => {
              ctx.editor.tf.delete({ at: match.range });
            }),
          ),
          guardOutsideCodeBlock(
            listRule(OrderedListRules.markdown({ variant: "." }), KEYS.ol, (ctx, match) => {
              ctx.editor.tf.delete({ at: match.range });
            }),
          ),
          // checked 必须闭包捕获:createRuleFactory 只在包内自己的 apply 包装里
          // 合并 config 进 context,同型改写替换掉了那层包装,ctx.checked 恒为
          // undefined(1003 实测:[x] 打完勾选框仍是未勾态)
          guardOutsideCodeBlock(
            listRule(TaskListRules.markdown({ checked: false }), KEYS.listTodo, (ctx, match) => {
              ctx.editor.tf.delete({ at: match.range });
              ctx.editor.tf.setNodes({ checked: false, listStyleType: KEYS.listTodo });
            }),
          ),
          guardOutsideCodeBlock(
            listRule(TaskListRules.markdown({ checked: true }), KEYS.listTodo, (ctx, match) => {
              ctx.editor.tf.delete({ at: match.range });
              ctx.editor.tf.setNodes({ checked: true, listStyleType: KEYS.listTodo });
            }),
          ),
        ],
        render: { belowNodes: renderDocsBlockList },
      }),
      YjsPlugin.configure({
        options: {
          cursors: null,
          providers: [persistenceProvider],
          ydoc,
        },
      }),
    ],
    skipInitialization: true,
  });
  runtime = {
    destroyed: false,
    editor,
    lifecycle,
    ownerReleased: false,
    pendingInitializations: 0,
    persistenceProvider,
    syncKey,
    viewCount: 0,
    yjsInitialized: false,
    ydoc,
  };
  return runtime;
}

function destroyDocsEditorRuntime(runtime: DocsEditorRuntime) {
  if (runtime.destroyed) return;
  runtime.destroyed = true;
  runtime.lifecycle.ready = false;
  try {
    if (runtime.yjsInitialized) runtime.editor.getApi(YjsPlugin).yjs.destroy();
  } finally {
    runtime.persistenceProvider.destroy();
    runtime.ydoc.destroy();
  }
}

function destroyDocsEditorRuntimeIfUnused(runtime: DocsEditorRuntime) {
  if (!runtime.ownerReleased || runtime.pendingInitializations > 0 || runtime.viewCount > 0) return;
  destroyDocsEditorRuntime(runtime);
}

function DocsPlateEditorRuntime(props: DocsPlateEditorProps & { readonly runtime: DocsEditorRuntime }) {
  const { documentId, onSyncStateChange, runtime, syncKey } = props;
  const { editor, lifecycle, persistenceProvider, ydoc } = runtime;
  const [ready, setReady] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    runtime.viewCount += 1;
    return () => {
      runtime.viewCount -= 1;
      queueMicrotask(() => destroyDocsEditorRuntimeIfUnused(runtime));
    };
  }, [runtime]);

  useEffect(() => {
    onSyncStateChange("loading");
    lifecycle.failed = false;
    lifecycle.ready = false;
    setReady(false);
    let active = true;
    const remote = props.remote;
    let remoteProvider: { destroy: () => void; waitForInitialSync?: boolean } | null = null;
    const broadcastProvider = new DocsBroadcastProvider(syncKey, ydoc);
    let setupProvidersDestroyed = false;
    const destroySetupProviders = () => {
      if (setupProvidersDestroyed) return;
      setupProvidersDestroyed = true;
      broadcastProvider.destroy();
      remoteProvider?.destroy();
    };
    const snapshotOnly = !!remote?.snapshotOnly;
    const initialization = (async () => {
      if (!snapshotOnly) {
        try {
          await persistenceProvider.connectAndWait();
        } catch {
          if (active) {
            lifecycle.failed = true;
            onSyncStateChange("failed");
          }
        }
      }
      if (!active) return;
      const remoteSnapshot = remote?.snapshot;
      if (remoteSnapshot && remoteSnapshot.byteLength > 0) {
        // 云端快照先于编辑器初始化合入(REST 预取,免等 WS 握手即可渲染已存内容);
        // origin 用云端语义:IndexedDB 照常回写(把服务端内容缓存到本机),
        // broadcast 尚未 connect,不会向同浏览器其他标签发回声
        Y.applyUpdate(ydoc, remoteSnapshot, KB_CLOUD_UPDATE_ORIGIN);
      }
      if (!snapshotOnly) broadcastProvider.connect();
      let cloudInitialSyncCompleted = false;
      if (remote && !snapshotOnly) {
        let markInitialSyncComplete: (() => void) | undefined;
        const initialSync = new Promise<void>((resolve) => {
          markInitialSyncComplete = () => {
            cloudInitialSyncCompleted = true;
            resolve();
          };
        });
        // 远端并联:构造即连接(握手换服务端快照,此后增量双向);
        // 断线/被拒由 provider 内部处理,本地照常可写
        remoteProvider = remote.createProvider
          ? remote.createProvider({
            wsUrl: remote.wsUrl,
            docId: remote.docId,
            token: remote.token,
            document: ydoc,
            onStatusChange: remote.onCloudStatusChange,
            onSynced: markInitialSyncComplete,
            userName: remote.userName,
            userColor: remote.userColor,
            onPresenceChange: remote.onPresenceChange,
          })
          : new KbHocuspocusProvider({
            wsUrl: remote.wsUrl,
            docId: remote.docId,
            token: remote.token,
            document: ydoc,
            onStatusChange: remote.onCloudStatusChange,
            onSynced: markInitialSyncComplete,
            userName: remote.userName,
            userColor: remote.userColor,
            onPresenceChange: remote.onPresenceChange,
          });
        if (remoteProvider.waitForInitialSync) {
          await Promise.race([
            initialSync,
            new Promise<void>((resolve) => window.setTimeout(resolve, INITIAL_CLOUD_SYNC_WAIT_MS)),
          ]);
          if (!active) return;
        }
      }
      const sharedRoot = ydoc.get("content", Y.XmlText);
      const hasLocalContent = sharedRoot.length > 0 || sharedRoot._start != null || ydoc.store.clients.size > 0;
      const awaitingInitialCloudState = remoteProvider?.waitForInitialSync && !cloudInitialSyncCompleted;
      const initialValue = awaitingInitialCloudState
        ? null
        : resolveInitialEditorValue({
          documentId,
          hasLocalContent,
          initialPlainText: remote?.initialPlainText,
          remoteSnapshot: remote?.snapshot ?? null,
        });
      runtime.pendingInitializations += 1;
      try {
        await editor.getApi(YjsPlugin).yjs.init({
          autoConnect: false,
          id: syncKey,
          value: initialValue,
        });
        runtime.yjsInitialized = true;
      } finally {
        runtime.pendingInitializations -= 1;
        queueMicrotask(() => destroyDocsEditorRuntimeIfUnused(runtime));
      }
    })();
    void initialization.then(() => {
      if (!active) return;
      lifecycle.ready = true;
      setReady(true);
      props.onEditorReady?.(editor);
      if (!lifecycle.failed) onSyncStateChange(snapshotOnly || persistenceProvider.isSynced ? "synced" : "syncing");
    }, (error: unknown) => {
      if (!active) return;
      lifecycle.failed = true;
      onSyncStateChange("failed");
      if (!(error instanceof Error)) console.error("Plate Yjs initialization failed with a non-error value");
    });

    return () => {
      active = false;
      lifecycle.ready = false;
      destroySetupProviders();
    };
  }, [documentId, editor, lifecycle, onSyncStateChange, persistenceProvider, props.onEditorReady, props.remote, syncKey, ydoc]);

  // digest 上行防抖:任何来源的 ydoc 变更(本地输入/远端合并/快照合入)静默 1.5s 后
  // 序列化一次已渲染正文回调给页面(页面负责 PUT /digest 与静默重试)。
  // 首帧未就绪不序列化:DOM 还没有内容,避免空文本误上行覆盖服务端已有 digest。
  const onDigestDue = props.readOnly ? undefined : props.remote?.onDigestDue;
  useEffect(() => {
    if (!onDigestDue) return;
    let timer: number | undefined;
    const handleDocumentUpdate = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        timer = undefined;
        if (!lifecycle.ready) return;
        onDigestDue(serializeDocsPlainText());
      }, DIGEST_DEBOUNCE_MS);
    };
    ydoc.on("update", handleDocumentUpdate);
    return () => {
      window.clearTimeout(timer);
      ydoc.off("update", handleDocumentUpdate);
    };
  }, [lifecycle, onDigestDue, ydoc]);

  // 文件 → 块（块即文件）：拖/粘文件瞬间在光标处创建终态类型的文件块，
  // capture 阶段先于 Plate 管道拦截；PlateContainer 不透传事件，挂普通包裹 div。
  const onPasteCapture = (event: React.ClipboardEvent) => {
    if (props.readOnly || !ready) return;
    const file = event.clipboardData?.files?.[0];
    if (file && beginFileBlock(editor, file, props.host?.uploadFile)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };
  const onDropCapture = (event: React.DragEvent) => {
    if (props.readOnly || !ready) return;
    const file = event.dataTransfer?.files?.[0];
    if (file && beginFileBlock(editor, file, props.host?.uploadFile)) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  return (
    <DndProvider backend={HTML5Backend}>
      <DocsDragLayer />
      <DocsHostContext.Provider value={props.host ?? null}>
        <DocsEditorRootContext.Provider value={rootRef}>
          <Plate editor={editor} readOnly={!ready || props.readOnly}>
            <div className="docs-plate-host" onDropCapture={onDropCapture} onPasteCapture={onPasteCapture} ref={rootRef}>
              <PlateContainer className="docs-plate-container">
                <PlateContent aria-busy={!ready} aria-label="文档正文" className="docs-plate-content" placeholder="输入正文" readOnly={!ready || props.readOnly} spellCheck />
                <DocsSlashMenu />
              </PlateContainer>
            </div>
          </Plate>
        </DocsEditorRootContext.Provider>
      </DocsHostContext.Provider>
    </DndProvider>
  );
}

export function DocsPlateEditor(props: DocsPlateEditorProps) {
  const { onSyncStateChange, syncKey } = props;
  const onSyncStateChangeRef = useRef(onSyncStateChange);
  onSyncStateChangeRef.current = onSyncStateChange;
  const [runtime, setRuntime] = useState<DocsEditorRuntime | null>(null);

  useEffect(() => {
    const nextRuntime = createDocsEditorRuntime(syncKey, (activeRuntime, state) => {
      if (state === "failed") {
        activeRuntime.lifecycle.failed = true;
        onSyncStateChangeRef.current("failed");
        return;
      }
      if (activeRuntime.lifecycle.ready && !activeRuntime.lifecycle.failed) {
        onSyncStateChangeRef.current(state);
      }
    });
    setRuntime(nextRuntime);
    return () => {
      nextRuntime.ownerReleased = true;
      destroyDocsEditorRuntimeIfUnused(nextRuntime);
    };
  }, [syncKey]);

  if (!runtime || runtime.syncKey !== syncKey) {
    return (
      <div className="docs-plate-container">
        <div aria-busy="true" aria-label="文档正文" className="docs-plate-content" />
      </div>
    );
  }

  return <DocsPlateEditorRuntime {...props} key={runtime.syncKey} runtime={runtime} />;
}
