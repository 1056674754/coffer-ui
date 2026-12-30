import React, { useState } from "react";

import { PlateElement, type PlateElementProps } from "platejs/react";

type DocsCodeLine = { readonly children?: ReadonlyArray<{ readonly text?: string }> };
type DocsCodeBlockElement = { readonly lang?: unknown; readonly children?: ReadonlyArray<DocsCodeLine> };

/**
 * 代码块元素:包内默认只渲染裸 pre(1003 owner 反馈"没有包裹,像普通文字"),
 * 这里在 pre 顶部加一行实心头部行:左侧纯文字语言名 + 右侧复制按钮,
 * 头部与代码行之间用横线分割(owner 指定,禁浮动标签防与首行重叠);
 * 面板壳在 DocsWorkspacePage.css 的 .docs-code-block。
 */
export function DocsCodeBlock(props: PlateElementProps) {
  const element = props.element as DocsCodeBlockElement;
  const lang = typeof element.lang === "string" ? element.lang : "";
  const [copied, setCopied] = useState(false);
  const onCopy = () => {
    const text = (element.children ?? []).map((line) => (line.children ?? []).map((leaf) => leaf.text ?? "").join("")).join("\n");
    navigator.clipboard
      ?.writeText(text)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => {});
  };
  return (
    <PlateElement as="pre" className="docs-code-block" {...props}>
      <span className="docs-code-block__meta" contentEditable={false}>
        {lang ? <span className="docs-code-block__lang">{lang}</span> : null}
        <button
          aria-label="复制代码"
          className="docs-code-block__copy"
          onClick={onCopy}
          onMouseDown={(event) => event.preventDefault()}
          type="button"
        >
          {copied ? "已复制" : "复制"}
        </button>
      </span>
      {props.children}
    </PlateElement>
  );
}
