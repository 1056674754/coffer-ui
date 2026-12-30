import React, { useEffect, useState } from "react";

import { DocsIcon } from "./DocsIcon";

type OutlineItem = {
  readonly id: string;
  readonly label: string;
  readonly level: 1 | 2;
};

export type DocsOutlineProps = {
  readonly documentId: string;
};

function readOutline(): OutlineItem[] {
  const editor = document.querySelector('[aria-label="文档正文"]');
  if (!editor) return [];
  return Array.from(editor.querySelectorAll("h1, h2")).flatMap((heading, index) => {
    const label = heading.textContent?.trim();
    if (!label || !(heading instanceof HTMLElement)) return [];
    const id = `docs-heading-${index}`;
    heading.id = id;
    const level: 1 | 2 = heading.tagName === "H1" ? 1 : 2;
    return [{ id, label, level }];
  });
}

export function DocsOutline(props: DocsOutlineProps) {
  const [items, setItems] = useState<readonly OutlineItem[]>([]);

  useEffect(() => {
    const page = document.querySelector(".docs-page");
    if (!page) return;
    const refresh = () => setItems(readOutline());
    refresh();
    const observer = new MutationObserver(refresh);
    observer.observe(page, { characterData: true, childList: true, subtree: true });
    return () => observer.disconnect();
  }, [props.documentId]);

  if (items.length === 0) return null;

  return (
    <nav aria-label="页内目录" className="docs-outline">
      <button
        aria-label="返回文档顶部"
        className="docs-outline__collapse"
        onClick={() => document.querySelector(".docs-editor")?.scrollTo({ behavior: "smooth", top: 0 })}
        type="button"
      >
        <span aria-hidden="true" className="docs-outline__collapse-icons"><DocsIcon name="chevron" size="small" /><DocsIcon name="chevron" size="small" /></span>
      </button>
      <ul>
        {items.map((item) => (
          <li className={`docs-outline__item docs-outline__item--${item.level}`} key={item.id}>
            <button onClick={() => document.getElementById(item.id)?.scrollIntoView({ behavior: "smooth", block: "start" })} type="button">
              {item.label}
            </button>
          </li>
        ))}
      </ul>
    </nav>
  );
}
