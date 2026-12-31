import React from "react";

import { KEYS } from "platejs";
import { useReadOnly, type PlateElementProps } from "platejs/react";

import { refocusDocsEditor, useDocsEditorRoot } from "./DocsHost";

/**
 * 嵌入块删除按钮：hover 随块浮现（与编辑铅笔同排），点击删块；删除后若
 * 文档以 void 结尾（无段落可落笔）自动补一个空段。挂在所有 void 嵌入块右上角。
 */
export function DocsBlockRemove(props: PlateElementProps) {
  const editor = props.editor as any;
  const element = props.element;
  const readOnly = useReadOnly();
  const rootRef = useDocsEditorRoot();
  if (readOnly) return null;

  const handleRemove = () => {
    if (editor.dom?.readOnly) return;
    const path = editor.api.findPath(element);
    if (!path) return;
    editor.tf.removeNodes({ at: path });
    // 全 void 结尾=没法继续输入：补空段（位置在当前删除点之后）
    const after = [...path.slice(0, -1), path[path.length - 1]];
    const tail = editor.children[after[after.length - 1]];
    if (tail === undefined || tail.type !== editor.getType(KEYS.p)) {
      editor.tf.insertNodes(
        { children: [{ text: "" }], type: editor.getType(KEYS.p) },
        { at: after },
      );
    }
    refocusDocsEditor(rootRef, editor, editor.api.start(after) ?? undefined);
  };

  return (
    <button
      aria-label="删除此块"
      className="docs-block-remove"
      contentEditable={false}
      onClick={handleRemove}
      onMouseDown={(event) => event.preventDefault()}
      title="删除此块"
      type="button"
    >
      <svg aria-hidden="true" fill="none" height="14" stroke="currentColor" strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" viewBox="0 0 24 24" width="14">
        <path d="M3 6h18M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2m3 0v14a2 2 0 0 1-2 2H7a2 2 0 0 1-2-2V6" />
      </svg>
    </button>
  );
}
