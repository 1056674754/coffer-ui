import { z } from "zod";

export type WorkspaceDocument = {
  readonly id: string;
  readonly title: string;
  readonly updatedAt: string;
};

export const DOCS_STORAGE_PREFIX = "coffer_ui_docs_yjs_v1";
export const DOCS_SYNC_PREFIX = "coffer-ui-doc";

const workspaceDocumentSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  updatedAt: z.iso.datetime(),
}).strict();

const workspaceDocumentsSchema = z.array(workspaceDocumentSchema).min(1);
const seedTimestamp = "2026-12-30T09:00:00.000Z";

export function createSeedDocuments(): WorkspaceDocument[] {
  return [
    { id: "product-brief", title: "产品协作说明", updatedAt: seedTimestamp },
    { id: "meeting-notes", title: "周会记录", updatedAt: seedTimestamp },
    { id: "research-notes", title: "调研笔记", updatedAt: seedTimestamp },
  ];
}

export function createInitialValue(documentId: string) {
  switch (documentId) {
    case "product-brief":
      return [
        { type: "h1", children: [{ text: "一、项目背景" }] },
        { type: "blockquote", children: [{ text: "记录项目目标、范围与预期成果，让团队成员始终共享同一份上下文。" }] },
        { type: "p", listStyleType: "todo", checked: true, indent: 1, children: [{ text: "整理项目背景与关键资料" }] },
        { type: "p", listStyleType: "todo", checked: false, indent: 1, children: [{ text: "确认本周负责人和交付物" }] },
        { type: "h1", children: [{ text: "二、实施策略" }] },
        { type: "h2", children: [{ text: "2.1 本周计划" }] },
        { type: "p", children: [{ text: "使用 Plate 编辑正文，Yjs 自动同步修改。" }] },
        { type: "h2", children: [{ text: "2.2 项目时间线" }] },
        { type: "p", children: [{ text: "重要决定、里程碑与下一步行动在此记录。" }] },
      ];
    case "meeting-notes":
      return [
        { type: "h1", children: [{ text: "本周项目周会" }] },
        { type: "p", children: [{ text: "记录决定、负责人和下一步行动。" }] },
      ];
    case "research-notes":
      return [
        { type: "h1", children: [{ text: "用户反馈整理" }] },
        { type: "p", children: [{ text: "将访谈发现、截图和数据结论集中在这里。" }] },
      ];
    default:
      return [{ type: "p", children: [{ text: "" }] }];
  }
}

export function storageKey(projectId: string): string {
  return `${DOCS_STORAGE_PREFIX}:${projectId}`;
}

export function documentSyncKey(projectId: string, documentId: string): string {
  return `${DOCS_SYNC_PREFIX}:${projectId}:${documentId}`;
}

export function parseDocuments(raw: string | null): WorkspaceDocument[] {
  if (!raw) return createSeedDocuments();
  try {
    const parsed = workspaceDocumentsSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : createSeedDocuments();
  } catch (error) {
    if (error instanceof SyntaxError) return createSeedDocuments();
    throw error;
  }
}

export function createDocument(sequence: number): WorkspaceDocument {
  const timestamp = new Date().toISOString();
  return {
    id: `document-${Date.now()}-${sequence}`,
    title: "未命名文档",
    updatedAt: timestamp,
  };
}

export function updateDocument(
  documents: readonly WorkspaceDocument[],
  documentId: string,
  transform: (document: WorkspaceDocument) => WorkspaceDocument,
): WorkspaceDocument[] {
  return documents.map((document) => document.id === documentId
    ? { ...transform(document), updatedAt: new Date().toISOString() }
    : document);
}
