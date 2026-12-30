// 段落操作符(Notion 式 ⋮⋮ 块把手):hover 浮现于块左缘,可拖拽重排块。
// 1004 对齐飞书拖拽 UX:拖动时其余块变暗(body.dragging 由 @platejs/dnd
// 自动维护)、被拖元素缩成小卡**实时跟随鼠标**(react-dnd DragLayer,
// native 拖影用 getEmptyImage 禁掉)、落点处显示插入指示线(useDropLine)。
import React, { useRef } from "react";
import { createPortal } from "react-dom";
import { useDragLayer } from "react-dnd";

import { DndPlugin, useDraggable, useDropLine } from "@platejs/dnd";
import { createSlatePlugin } from "platejs";
import type { PlateElementProps } from "platejs/react";

import { DOCS_BITABLE_EMBED_TYPE } from "./embedTypes";
import { DOCS_LINK_CARD_TYPE, describeUrl, FileTypeIcon } from "./DocsLinkCard";
import { DocsIcon } from "./DocsIcon";

/** ⋮⋮ 把手(不可编辑、不进正文、块 hover 才现身);嵌入块用飞书式大胶囊 */
function DocsGrip({ embedIcon, handleRef }: { embedIcon?: React.ReactNode; handleRef: React.Ref<any> }) {
  return (
    <div
      aria-hidden="true"
      className={`docs-block-handle${embedIcon ? " docs-block-handle--embed" : ""}`}
      contentEditable={false}
      data-testid="docs-block-handle"
      draggable
      ref={handleRef as React.Ref<HTMLDivElement>}
    >
      {embedIcon ? <span className="docs-block-handle__type">{embedIcon}</span> : null}
      <svg aria-hidden="true" fill="currentColor" focusable="false" height="12" viewBox="0 0 10 12" width="10">
        <circle cx="2.5" cy="2" r="1.35" />
        <circle cx="7.5" cy="2" r="1.35" />
        <circle cx="2.5" cy="6" r="1.35" />
        <circle cx="7.5" cy="6" r="1.35" />
        <circle cx="2.5" cy="10" r="1.35" />
        <circle cx="7.5" cy="10" r="1.35" />
      </svg>
    </div>
  );
}

function blockSnippet(element: any): string {
  if (element?.type === DOCS_LINK_CARD_TYPE) {
    try {
      const raw = String(element.url ?? "");
      const url = new URL(/^https?:\/\//i.test(raw) ? raw : `https://${raw}`);
      const fileName = url.pathname.split("/").filter(Boolean).pop();
      if (fileName) return decodeURIComponent(fileName).slice(0, 24);
      return url.host;
    } catch {
      return "链接卡";
    }
  }
  const text = (element?.children ?? [])
    .map((child: any) => (typeof child?.text === "string" ? child.text : ""))
    .join("")
    .trim();
  return text.slice(0, 24) || "块";
}

/** 顶层块包装:把手 + 内容 + 落点指示线。nodeRef 必须挂包裹 div(= drop 目标挂点) */
function embedTypeIcon(element: any): React.ReactNode {
  if (element?.type === DOCS_BITABLE_EMBED_TYPE) {
    return <FileTypeIcon kind="bitable" label="BIT" size={16} />;
  }
  if (element?.type === DOCS_LINK_CARD_TYPE) {
    const raw = String(element.url ?? "");
    try {
      const info = describeUrl(raw);
      if (info.icon === "globe") {
        return <DocsIcon name="globe" size="small" />;
      }
      return (
        <FileTypeIcon
          kind={info.icon === "archive" ? "archive" : "file"}
          label={info.extLabel || "FILE"}
          size={16}
        />
      );
    } catch {
      return <DocsIcon name="globe" size="small" />;
    }
  }
  return null;
}

function DraggableBlock(props: PlateElementProps) {
  // native 拖影指向 1x1 隐形占位(视觉上无鬼影);不能用 preview.disable——
  // 那条路走 getEmptyImage()→new Image(),node 测试环境无 Image 全局直接炸(CI 15331 实证)
  const ghostRef = useRef<HTMLDivElement | null>(null);
  const { isDragging, handleRef, nodeRef } = useDraggable({
    element: props.element,
    preview: { ref: ghostRef },
  });
  const { dropLine } = useDropLine({ id: (props.element as { id?: string }).id });
  const embedIcon = embedTypeIcon(props.element);
  return (
    <div className="docs-block-wrap" data-dragging={isDragging ? "true" : undefined} ref={nodeRef as React.RefObject<HTMLDivElement>}>
      <DocsGrip embedIcon={embedIcon} handleRef={handleRef} />
      <div className="docs-block-body">{props.children}</div>
      {dropLine === "top" && <div className="docs-drop-line docs-drop-line--top" />}
      {dropLine === "bottom" && <div className="docs-drop-line docs-drop-line--bottom" />}
      <div aria-hidden="true" ref={ghostRef} style={{ height: 1, opacity: 0, pointerEvents: "none", position: "absolute", width: 1 }} />
    </div>
  );
}

/** 只包顶层块(嵌套内容不重复挂把手) */
function renderAboveTopLevel(props: any): any {
  const path: number[] | undefined = props?.path;
  if (!path || path.length !== 1) return undefined;
  return DraggableBlock as any;
}

/** 拖拽跟随小卡:挂在 DndProvider 下,拖动中渲染在 body 顶层跟随鼠标。
 * 图标卡片形态(1004 owner 指正):链接卡=折角文件图标卡,文字块=文档图标+摘要 */
function DragCardLayer() {
  const { isDragging, clientOffset, element } = useDragLayer((monitor) => ({
    clientOffset: monitor.getClientOffset(),
    element: (monitor.getItem() as any)?.element,
    isDragging: monitor.isDragging(),
  }));
  if (!isDragging || !clientOffset) return null;
  const isLink = element?.type === DOCS_LINK_CARD_TYPE;
  return createPortal(
    <div
      className="docs-drag-card"
      style={{ left: clientOffset.x, position: "fixed", top: clientOffset.y, transform: "translate(-50%, -50%)" }}
    >
      {isLink ? (
        (() => {
          const info = describeUrl(String(element.url ?? ""));
          return info.icon === "globe" ? (
            <span className="docs-drag-card__icon docs-drag-card__icon--web">
              <DocsIcon name="globe" size="medium" />
            </span>
          ) : (
            <FileTypeIcon kind={info.icon === "archive" ? "archive" : "file"} label={info.extLabel || "FILE"} size={30} />
          );
        })()
      ) : (
        <span className="docs-drag-card__icon docs-drag-card__icon--doc">
          <DocsIcon name="document" size="medium" />
        </span>
      )}
      <span className="docs-drag-card__name">{blockSnippet(element)}</span>
    </div>,
    document.body,
  );
}

export const BlockHandlePlugin = createSlatePlugin({
  key: "docs-block-handle",
  render: { aboveNodes: renderAboveTopLevel as never },
});

export { DndPlugin };
export { DragCardLayer as DocsDragLayer };
