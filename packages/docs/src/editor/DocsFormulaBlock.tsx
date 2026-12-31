import React, { useEffect, useRef, useState } from "react";

import { KEYS } from "platejs";
import { PlateElement, useReadOnly, type PlateElementProps } from "platejs/react";

import { DocsBlockRemove } from "./DocsBlockRemove";
import { refocusDocsEditor, useDocsEditorRoot } from "./DocsHost";

export const DOCS_FORMULA_BLOCK_TYPE = "docs-formula-block";

type DocsFormulaElement = {
  readonly formula?: unknown;
  readonly children?: ReadonlyArray<{ readonly text?: string }>;
};

/** KaTeX 渲染（katex 随文档包打包；esbuild 内联字体，无运行时外链）。 */
async function renderLatex(formula: string, display: boolean): Promise<string> {
  const mod = (await import("katex")) as unknown as {
    default?: { renderToString: (tex: string, options?: Record<string, unknown>) => string };
    renderToString?: (tex: string, options?: Record<string, unknown>) => string;
  };
  const katex = mod.default ?? mod;
  if (!katex?.renderToString) throw new Error("公式渲染器不可用");
  return katex.renderToString(formula, {
    displayMode: display,
    throwOnError: false,
    strict: false,
    output: "html",
  });
}

/**
 * 公式块：块内 LaTeX 编辑 + 实时预览；源码存块属性 element.formula（纯文本，无需上传）。
 * 空公式提交 = 退回段落；点击渲染结果回编辑态。
 */
export function DocsFormulaBlock(props: PlateElementProps) {
  const element = props.element as DocsFormulaElement;
  const editor = props.editor as any;
  const readOnly = useReadOnly();
  const rootRef = useDocsEditorRoot();
  const committed = typeof element.formula === "string" && element.formula.trim() !== "";
  const [editing, setEditing] = useState(!committed);
  const [draft, setDraft] = useState(committed ? (element.formula as string) : "");
  const [html, setHtml] = useState("");
  const [renderError, setRenderError] = useState("");
  const areaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (editing && !readOnly) areaRef.current?.focus();
  }, [editing, readOnly]);

  const embedPath = () => editor.api.findPath(props.element);

  const commit = () => {
    if (editor.dom?.readOnly) return;
    const trimmed = draft.trim();
    const path = embedPath();
    if (!path) return;
    if (!trimmed) {
      // 空公式 = 退回普通段落
      editor.tf.setNodes({ type: editor.getType(KEYS.p) }, { at: path });
      editor.tf.unsetNodes("formula", { at: path });
      refocusDocsEditor(rootRef, editor, editor.api.start(path) ?? undefined);
      return;
    }
    editor.tf.setNodes({ formula: trimmed }, { at: path });
    setEditing(false);
    const nextPath = [...path.slice(0, -1), path[path.length - 1] + 1];
    if (editor.children[nextPath[nextPath.length - 1]] === undefined) {
      editor.tf.insertNodes({ children: [{ text: "" }], type: editor.getType(KEYS.p) }, { at: nextPath });
    }
    refocusDocsEditor(rootRef, editor, editor.api.start(nextPath) ?? undefined);
  };

  const formula = committed ? (element.formula as string) : draft.trim();
  useEffect(() => {
    if (!formula) {
      setHtml("");
      setRenderError("");
      return;
    }
    let active = true;
    setRenderError("");
    void renderLatex(formula, true)
      .then((out) => {
        if (active) setHtml(out);
      })
      .catch((err: unknown) => {
        if (active) setRenderError(err instanceof Error ? err.message : "公式渲染失败");
      });
    return () => {
      active = false;
    };
  }, [formula]);

  if (readOnly && !committed) {
    return (
      <PlateElement as="div" className="docs-formula" {...props}>
        <span className="docs-formula__placeholder" contentEditable={false}>公式尚未设置 · 只读</span>
      {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
    );
  }

  if ((editing || !committed) && !readOnly) {
    return (
      <PlateElement as="div" className="docs-formula docs-formula--editing" {...props}>
        <div className="docs-formula__panel" contentEditable={false}>
          <textarea
            className="docs-formula__input"
            onChange={(event) => setDraft(event.target.value)}
            onKeyDown={(event) => {
              event.stopPropagation();
              if (event.key === "Escape") {
                event.preventDefault();
                if (committed) {
                  setEditing(false);
                  return;
                }
                const path = embedPath();
                if (!path) return;
                editor.tf.setNodes({ type: editor.getType(KEYS.p) }, { at: path });
                editor.tf.unsetNodes("formula", { at: path });
                refocusDocsEditor(rootRef, editor, editor.api.start(path) ?? undefined);
                return;
              }
              // Enter 提交（KaTeX 为单行公式）；Shift+Enter 允许换行
              if (event.key === "Enter" && !event.shiftKey) {
                event.preventDefault();
                commit();
              }
            }}
            placeholder="输入 LaTeX 公式，如 \frac{a}{b} = c（回车确认，Esc 取消）"
            ref={areaRef}
            rows={2}
            spellCheck={false}
            value={draft}
          />
          <div className="docs-formula__preview">
            {renderError ? <span className="docs-formula__error">{renderError}</span> : null}
            {html ? <div className="katex-display docs-formula__rendered" dangerouslySetInnerHTML={{ __html: html }} /> : null}
            {!html && !renderError ? <span className="docs-formula__placeholder">实时预览</span> : null}
          </div>
        </div>
      {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
    );
  }

  return (
    <PlateElement as="div" className="docs-formula" {...props}>
      <DocsBlockRemove {...props} />
      <button
        className="docs-formula__view"
        contentEditable={false}
        disabled={readOnly}
        onClick={() => {
          if (editor.dom?.readOnly) return;
          setDraft((element.formula as string) ?? "");
          setEditing(true);
        }}
        onMouseDown={(event) => event.preventDefault()}
        title="点击编辑公式"
        type="button"
      >
        {html ? <div dangerouslySetInnerHTML={{ __html: html }} /> : <span className="docs-formula__placeholder">正在渲染…</span>}
      </button>
    {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
  );
}
