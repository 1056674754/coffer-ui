/* eslint-disable @typescript-eslint/no-explicit-any */
/**
 * 文件块上传状态机（块即文件，上传是块的状态）。
 *
 * 拖入/粘贴的一瞬间，在光标处创建终态类型的文件块（image/sheet/slides），
 * 块上带 uploadId + fileName —— “上传中”是这个块的一个渲染状态；上传完成后
 * 按 uploadId 属性匹配 setNodes 原地回填，同一个块不替换身份。
 *
 * 真正的上传动作由宿主通过 `DocsHostAdapter.uploadFile` 提供，包内不依赖任何
 * 具体后端（eduhub 的 S3 / Coffer 的内容中心都只是不同 adapter）。
 */
import { KEYS } from "platejs";

import { refocusDocsEditor, type DocsUploadKind } from "./DocsHost";

export type UploadKind = DocsUploadKind;

export type UploadFn = (kind: UploadKind, file: File) => Promise<Record<string, unknown>>;

export type PendingUpload = {
  readonly file: File;
  readonly upload: UploadFn;
  /** 图片：本地预览（createObjectURL，即拖即见） */
  readonly blobUrl?: string;
};

/** 进行中的上传（组件渲染“上传中”状态从这里取上下文） */
export const pendingUploads = new Map<string, PendingUpload>();

export function newUploadId(): string {
  return `up-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

const NODE_TYPE: Record<UploadKind, string> = {
  image: "docs-image-embed",
  sheet: "docs-sheet-embed",
  slides: "docs-slides-embed",
};

/** 按 uploadId 属性匹配（Yjs 会替换节点对象，identity 匹配恒失效） */
const byUploadId = (uploadId: string, nodeType: string) => (node: { type?: unknown; uploadId?: unknown }) =>
  node.type === nodeType && node.uploadId === uploadId;

function releasePendingUpload(uploadId: string) {
  const pending = pendingUploads.get(uploadId);
  if (pending?.blobUrl) URL.revokeObjectURL(pending.blobUrl);
  pendingUploads.delete(uploadId);
}

function settle(editor: any, uploadId: string, kind: UploadKind, props: Record<string, unknown>) {
  releasePendingUpload(uploadId);
  if (editor.dom?.readOnly) return;
  const nodeType = NODE_TYPE[kind];
  const match = byUploadId(uploadId, nodeType);
  editor.tf.setNodes(props, { at: [], match } as never);
  editor.tf.unsetNodes("uploadId", { at: [], match } as never);
  editor.tf.unsetNodes("uploadError", { at: [], match: byUploadId(uploadId, nodeType) } as never);
}

function fail(editor: any, uploadId: string, kind: UploadKind, err: unknown) {
  if (editor.dom?.readOnly) {
    releasePendingUpload(uploadId);
    return;
  }
  const nodeType = NODE_TYPE[kind];
  const match = byUploadId(uploadId, nodeType);
  const message = err instanceof Error ? err.message.slice(0, 120) : String(err).slice(0, 120);
  // 保留 uploadId：错误卡上的“重试”要按 uploadId 找回原文件并继续上传
  editor.tf.setNodes({ uploadError: message }, { at: [], match } as never);
}

/** 失败后的重试（错误卡按钮）：用原文件重跑上传 */
export function retryUpload(editor: any, uploadId: string, kind: UploadKind) {
  if (editor.dom?.readOnly) return;
  const pending = pendingUploads.get(uploadId);
  if (!pending) return;
  const nodeType = NODE_TYPE[kind];
  const match = byUploadId(uploadId, nodeType);
  editor.tf.unsetNodes("uploadError", { at: [], match } as never);
  void start(editor, uploadId, kind, pending.file);
}

/** 上传主流程（完成 settle / 失败 fail） */
function start(editor: any, uploadId: string, kind: UploadKind, file: File) {
  if (editor.dom?.readOnly) return;
  const pending = pendingUploads.get(uploadId);
  if (!pending) return;
  void pending
    .upload(kind, file)
    .then((props) => settle(editor, uploadId, kind, props))
    .catch((err: unknown) => fail(editor, uploadId, kind, err));
}

/** 失败后移除错误块（退回段落） */
export function removeFailedBlock(
  editor: any,
  element: { type?: unknown; uploadId?: unknown },
  rootRef?: { readonly current: HTMLElement | null } | null,
) {
  if (editor.dom?.readOnly) return;
  const path = editor.api.findPath(element);
  if (!path) return;
  if (typeof element.uploadId === "string") releasePendingUpload(element.uploadId);
  editor.tf.setNodes({ type: editor.getType(KEYS.p) }, { at: path } as never);
  editor.tf.unsetNodes("uploadError", { at: path } as never);
  editor.tf.unsetNodes("uploadId", { at: path } as never);
  refocusDocsEditor(rootRef, editor, editor.api.start(path) ?? undefined);
}

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/;

/**
 * 拖/粘入口：识别类型 → 插终态块（uploadId + fileName）→ 登记 → 启动上传。
 * 图片同时做本地预览 blobUrl。返回 false = 不是支持的文件（不拦截）。
 */
export function beginFileBlock(editor: any, file: File, upload: UploadFn | undefined): boolean {
  if (editor.dom?.readOnly || !upload) return false;
  const name = file.name.toLowerCase();
  let kind: UploadKind | null = null;
  if (file.type.startsWith("image/") || IMAGE_EXT_RE.test(name)) kind = "image";
  else if (name.endsWith(".xlsx")) kind = "sheet";
  else if (name.endsWith(".pptx")) kind = "slides";
  if (!kind) return false;

  const uploadId = newUploadId();
  const blobUrl = kind === "image" ? URL.createObjectURL(file) : undefined;
  pendingUploads.set(uploadId, { file, upload, blobUrl });
  editor.tf.insertNodes(
    { type: NODE_TYPE[kind], uploadId, fileName: file.name, children: [{ text: "" }] },
    { select: true } as never,
  );
  start(editor, uploadId, kind, file);
  return true;
}
