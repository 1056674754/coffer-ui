import React, { useEffect, useState } from "react";

import { DocsIcon } from "./DocsIcon";

type OutlineItem = {
  readonly index: number;
  readonly label: string;
  readonly level: 1 | 2;
};

type ContainerRef = { readonly current: HTMLElement | null };

export type DocsOutlineProps = {
  readonly documentId: string;
  /** Root element of this document view; required when multiple editors stay mounted. */
  readonly containerRef?: ContainerRef;
};

function readOutline(root: ParentNode): OutlineItem[] {
  const editor = root.querySelector('[aria-label="文档正文"]');
  if (!editor) return [];
  return Array.from(editor.querySelectorAll("h1, h2")).flatMap((heading, index) => {
    const label = heading.textContent?.trim();
    if (!label || !(heading instanceof HTMLElement)) return [];
    heading.dataset.docsHeading = String(index);
    const level: 1 | 2 = heading.tagName === "H1" ? 1 : 2;
    return [{ index, label, level }];
  });
}

export function DocsOutline(props: DocsOutlineProps) {
  const [items, setItems] = useState<readonly OutlineItem[]>([]);

  useEffect(() => {
    const root: ParentNode = props.containerRef?.current ?? document;
    const page = root.querySelector(".docs-page") ?? root;
    const refresh = () => setItems(readOutline(root));
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(page, { characterData: true, childList: true, subtree: true });
    return () => observer.disconnect();
  }, [props.documentId, props.containerRef]);

  if (items.length === 0) return null;

  const getRoot = (): ParentNode => props.containerRef?.current ?? document;

  return (
    <nav aria-label="页内目录" className="docs-outline">
      <button
        aria-label="返回文档顶部"
        className="docs-outline__collapse"
        onClick={() => getRoot().querySelector(".docs-editor")?.scrollTo({ behavior: "smooth", top: 0 })}
        type="button"
      >
        <span aria-hidden="true" className="docs-outline__collapse-icons"><DocsIcon name="chevron" size="small" /><DocsIcon name="chevron" size="small" /></span>
      </button>
      <ul>
        {items.map((item) => (
          <li className={`docs-outline__item docs-outline__item--${item.level}`} key={`${item.level}-${item.index}`}>
            <button
              onClick={() => getRoot().querySelector(`[data-docs-heading="${item.index}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" })}
              type="button"
            >
              {item.label}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
