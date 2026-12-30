import React, { type FC } from "react";

import type { PlateElementProps } from "platejs/react";

import { DocsIcon } from "./DocsIcon";

function DocsBlockListWrapper(props: PlateElementProps) {
  const style = typeof props.element.listStyleType === "string" ? props.element.listStyleType : null;
  const ordinal = typeof props.element.listStart === "number" ? `${props.element.listStart}.` : "1.";
  const marker = style === "decimal" ? ordinal : "•";
  const path = props.editor.api.findPath(props.element);
  const blockIndex = path?.[0] ?? 0;
  const styleAt = (index: number) => {
    const node = props.editor.children[index];
    return node && typeof node === "object" && "listStyleType" in node && typeof node.listStyleType === "string" ? node.listStyleType : null;
  };
  let runStart = blockIndex;
  let runEnd = blockIndex;
  while (runStart > 0 && styleAt(runStart - 1) === style) runStart -= 1;
  while (runEnd + 1 < props.editor.children.length && styleAt(runEnd + 1) === style) runEnd += 1;
  const itemId = `docs-list-item-${blockIndex}`;
  const ownedItemIds = Array.from({ length: runEnd - runStart }, (_, offset) => `docs-list-item-${runStart + offset + 1}`).join(" ");

  return (
    <span aria-owns={blockIndex === runStart && ownedItemIds ? ownedItemIds : undefined} className="docs-list-block-group" role={blockIndex === runStart ? "list" : "presentation"}>
      <span aria-posinset={blockIndex - runStart + 1} aria-setsize={runEnd - runStart + 1} className={`docs-list-block docs-list-block--${style}`} id={itemId} role="listitem">
        {style === "todo" ? (
          <button
            aria-checked={props.element.checked === true}
            aria-label="切换待办完成状态"
            className="docs-list-block__checkbox"
            contentEditable={false}
            onClick={() => {
              const path = props.editor.api.findPath(props.element);
              if (path) props.editor.tf.setNodes({ checked: props.element.checked !== true }, { at: path });
            }}
            onMouseDown={(event) => event.preventDefault()}
            role="checkbox"
            type="button"
          >
            <span className="docs-list-block__checkbox-box">{props.element.checked === true && <DocsIcon name="check" size="small" />}</span>
          </button>
        ) : (
          <span aria-hidden="true" className="docs-list-block__marker">{marker}</span>
        )}
        <span className="docs-list-block__content">{props.children}</span>
      </span>
    </span>
  );
}

export function renderDocsBlockList(props: PlateElementProps): FC<PlateElementProps> | undefined {
  return typeof props.element.listStyleType === "string" ? DocsBlockListWrapper : undefined;
}
