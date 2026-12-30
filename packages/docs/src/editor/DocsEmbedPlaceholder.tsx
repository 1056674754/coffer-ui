import React from "react";

import { PlateElement, type PlateElementProps } from "platejs/react";

import {
  DOCS_BITABLE_EMBED_TYPE,
  DOCS_SHEET_EMBED_TYPE,
  DOCS_SLIDES_EMBED_TYPE,
} from "./embedTypes";

const EMBED_LABELS: Record<string, string> = {
  [DOCS_BITABLE_EMBED_TYPE]: "多维表格",
  [DOCS_SHEET_EMBED_TYPE]: "Excel 表格",
  [DOCS_SLIDES_EMBED_TYPE]: "幻灯片",
};

/** Neutral placeholder for embed nodes until the matching @coffer-ui package supplies a renderer. */
export function DocsEmbedPlaceholder(props: PlateElementProps) {
  const type = String((props.element as { type?: unknown }).type ?? "");
  const label = EMBED_LABELS[type] ?? "嵌入内容";
  return (
    <PlateElement as="div" className="docs-embed-placeholder" {...props}>
      <div className="docs-embed-placeholder__label" contentEditable={false}>
        嵌入块 · {label}
      </div>
      <div className="docs-embed-placeholder__hint" contentEditable={false}>
        尚未接入渲染组件
      </div>
    </PlateElement>
  );
}
