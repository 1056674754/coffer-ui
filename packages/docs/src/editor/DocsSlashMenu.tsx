import React, { useCallback, useEffect, useRef, useState } from "react";

import { toggleList } from "@platejs/list";
import { KEYS } from "platejs";
import { useEditorRef } from "platejs/react";

import { DOCS_LINK_CARD_TYPE } from "./DocsLinkCard";
import { DOCS_BITABLE_EMBED_TYPE, DOCS_SHEET_EMBED_TYPE, DOCS_SLIDES_EMBED_TYPE } from "./embedTypes";

/* eslint-disable @typescript-eslint/no-explicit-any */

type SlashItem = {
  readonly id: string;
  readonly label: string;
  readonly glyph: string;
  readonly hint: string;
  readonly keywords: string;
  readonly apply: (editor: any, path: number[]) => void;
};

/** 空段落里输入 "/" 唤起的插入菜单(飞书/Notion 习惯);也是后续嵌入块(文件卡/多维表格/Excel)的插入入口 */
const SLASH_ITEMS: readonly SlashItem[] = [
  {
    id: "h1",
    label: "标题 1",
    glyph: "H1",
    hint: "# 空格",
    keywords: "h1 标题 heading title 大标题",
    apply: (editor, path) => {
      editor.tf.setNodes({ type: editor.getType(KEYS.h1) }, { at: path });
    },
  },
  {
    id: "h2",
    label: "标题 2",
    glyph: "H2",
    hint: "## 空格",
    keywords: "h2 标题 heading 小标题",
    apply: (editor, path) => {
      editor.tf.setNodes({ type: editor.getType(KEYS.h2) }, { at: path });
    },
  },
  {
    id: "h3",
    label: "标题 3",
    glyph: "H3",
    hint: "### 空格",
    keywords: "h3 标题 heading",
    apply: (editor, path) => {
      editor.tf.setNodes({ type: editor.getType(KEYS.h3) }, { at: path });
    },
  },
  {
    id: "ul",
    label: "无序列表",
    glyph: "•",
    hint: "- 空格",
    keywords: "ul 无序 bullet list 列表",
    apply: (editor) => {
      // 必须走包内 toggleList:裸 setNodes listStyleType 缺 indent:1,
      // 列表法化器会把属性剥掉 → 什么都不渲染(1004 实测)
      toggleList(editor, { listStyleType: KEYS.ul });
    },
  },
  {
    id: "ol",
    label: "有序列表",
    glyph: "1.",
    hint: "1. 空格",
    keywords: "ol 有序 number list 列表",
    apply: (editor) => {
      toggleList(editor, { listStyleType: KEYS.ol });
    },
  },
  {
    id: "todo",
    label: "任务列表",
    glyph: "☑",
    hint: "[] 空格",
    keywords: "task todo 任务 待办 checklist 清单",
    apply: (editor) => {
      toggleList(editor, { listStyleType: KEYS.listTodo });
    },
  },
  {
    id: "bitable",
    label: "多维表格",
    glyph: "📊",
    hint: "",
    keywords: "bitable 多维表格 数据中心 data center 表格 database",
    apply: (editor, path) => {
      editor.tf.setNodes({ type: DOCS_BITABLE_EMBED_TYPE }, { at: path });
    },
  },
  {
    id: "sheet",
    label: "Excel 表格",
    glyph: "▦",
    hint: "",
    keywords: "excel xlsx sheet 表格 电子表格 spreadsheet univer",
    apply: (editor, path) => {
      editor.tf.setNodes({ type: DOCS_SHEET_EMBED_TYPE }, { at: path });
    },
  },
  {
    id: "slides",
    label: "幻灯片",
    glyph: "🎞",
    hint: "",
    keywords: "ppt pptx slides 幻灯片 演示 放映 slideshare",
    apply: (editor, path) => {
      editor.tf.setNodes({ type: DOCS_SLIDES_EMBED_TYPE }, { at: path });
    },
  },
  {
    id: "linkcard",
    label: "文件/网页链接卡",
    glyph: "🔗",
    hint: "",
    keywords: "link 链接 文件 卡片 ppt 网页 url 附件",
    apply: (editor, path) => {
      editor.tf.setNodes({ type: DOCS_LINK_CARD_TYPE }, { at: path });
    },
  },
  {
    id: "quote",
    label: "引用块",
    glyph: "❝",
    hint: "> 空格",
    keywords: "quote 引用 blockquote",
    apply: (editor, path) => {
      editor.tf.setNodes({ type: editor.getType(KEYS.blockquote) }, { at: path });
    },
  },
  {
    id: "code",
    label: "代码块",
    glyph: "{ }",
    hint: "```",
    keywords: "code 代码 codeblock",
    apply: (editor, path) => {
      editor.tf.removeNodes({ at: path });
      editor.tf.insertNodes(
        {
          children: [{ children: [{ text: "" }], type: editor.getType(KEYS.codeLine) }],
          type: editor.getType(KEYS.codeBlock),
        },
        { at: path },
      );
      const start = editor.api.start([...path, 0]);
      if (start) editor.tf.select(start);
    },
  },
  {
    id: "hr",
    label: "分割线",
    glyph: "—",
    hint: "---",
    keywords: "hr 分割线 divider 横线",
    apply: (editor, path) => {
      editor.tf.removeNodes({ at: path });
      editor.tf.insertNodes({ children: [{ text: "" }], type: editor.getType(KEYS.hr) }, { at: path });
      const nextPath = [...path.slice(0, -1), (path[path.length - 1] ?? 0) + 1];
      editor.tf.insertNodes({ children: [{ text: "" }], type: editor.getType(KEYS.p) }, { at: nextPath });
      const start = editor.api.start(nextPath);
      if (start) editor.tf.select(start);
    },
  },
];

type CaretRect = { readonly left: number; readonly top: number };

/** 允许唤起斜杠菜单的空块:段落/标题族/引用(列表项带序号列,不在此列) */
function insertableBlockTypes(editor: any): string[] {
  return [editor.getType(KEYS.p), ...KEYS.heading.map((key: string) => editor.getType(key)), editor.getType(KEYS.blockquote)];
}

function currentSlashBlock(editor: any): { path: number[]; query: string } | null {
  if (!editor.selection || !editor.api.isCollapsed(editor.selection)) return null;
  const entry = editor.api.block?.();
  if (!entry) return null;
  const [node, path] = entry;
  if (!insertableBlockTypes(editor).includes(node.type)) return null;
  if (!editor.api.isEnd(editor.selection.focus, path)) return null;
  const text = editor.api.string(path) ?? "";
  if (!text.startsWith("/")) return null;
  // 查询串太长(>16)视为普通文字,不当菜单过滤词
  if (text.length > 17) return null;
  return { path, query: text.slice(1) };
}

function caretRect(): CaretRect | null {
  const domSelection = window.getSelection();
  if (!domSelection || domSelection.rangeCount === 0) return null;
  const rect = domSelection.getRangeAt(0).getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0 && rect.top === 0) return null;
  return { left: rect.left, top: rect.bottom };
}

export function DocsSlashMenu() {
  const editor = useEditorRef() as any;
  const [openState, setOpenState] = useState<{ query: string; rect: CaretRect } | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);
  const slashPathRef = useRef<number[] | null>(null);

  const close = useCallback(() => {
    slashPathRef.current = null;
    setOpenState(null);
    setActiveIndex(0);
  }, []);

  const refresh = useCallback(() => {
    const block = currentSlashBlock(editor);
    if (slashPathRef.current) {
      if (!block || block.path.join() !== slashPathRef.current.join()) {
        close();
        return;
      }
      const rect = caretRect();
      setOpenState((prev) => ({ query: block.query, rect: rect ?? prev?.rect ?? { left: 0, top: 0 } }));
      return;
    }
    // 捕网:keydown 时 selection 尚未就绪会漏开(selection 为 null 拦在门外),
    // 块文本恰为 "/" 时在 selectionchange 里补开
    if (block && block.query === "") {
      slashPathRef.current = block.path;
      setActiveIndex(0);
      setOpenState({ query: "", rect: caretRect() ?? { left: 0, top: 0 } });
    }
  }, [close, editor]);

  const selectItem = useCallback(
    (item: SlashItem) => {
      const path = slashPathRef.current;
      close();
      if (!path) return;
      const start = editor.api.start(path);
      const end = editor.api.end(path);
      if (start && end) editor.tf.delete({ at: { anchor: start, focus: end } });
      item.apply(editor, path);
    },
    [close, editor],
  );

  useEffect(() => {
    const editable = () => {
      const root = document.querySelector('[data-slate-editor="true"]');
      return root instanceof HTMLElement ? root : null;
    };

    const isKeyInEditable = (event: KeyboardEvent) =>
      event.target instanceof Node && editable()?.contains(event.target) === true;

    const onKeyDown = (event: KeyboardEvent) => {
      if (openState) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
          event.preventDefault();
          event.stopPropagation();
          const delta = event.key === "ArrowDown" ? 1 : -1;
          const count = filteredItems(openState.query).length;
          if (count === 0) return;
          setActiveIndex((idx) => (idx + delta + count) % count);
          return;
        }
        if (event.key === "Enter" || event.key === "Tab") {
          event.preventDefault();
          event.stopPropagation();
          const items = filteredItems(openState.query);
          const item = items[activeIndex] ?? items[0];
          if (item) selectItem(item);
          return;
        }
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          close();
          return;
        }
        return;
      }
      if (event.key === "/" && isKeyInEditable(event)) {
        // 只在"还是空的段落/标题/引用"上触发:此时 "/" 尚未插入,块文本必为空串
        if (editor.selection && editor.api.isCollapsed(editor.selection)) {
          const entry = editor.api.block?.();
          if (entry) {
            const [node, path] = entry;
            const text = editor.api.string(path) ?? "";
            if (text === "" && insertableBlockTypes(editor).includes(node.type) && editor.api.isEnd(editor.selection.focus, path)) {
              slashPathRef.current = path;
              requestAnimationFrame(() => {
                const rect = caretRect();
                setOpenState({ query: "", rect: rect ?? { left: 0, top: 0 } });
                setActiveIndex(0);
              });
            }
          }
        }
      }
    };

    const onPointerDown = (event: MouseEvent) => {
      if (!openState) return;
      const menu = document.querySelector(".docs-slash-menu");
      if (menu instanceof Node && event.target instanceof Node && !menu.contains(event.target)) close();
    };

    document.addEventListener("keydown", onKeyDown, true);
    document.addEventListener("mousedown", onPointerDown, true);
    document.addEventListener("selectionchange", refresh);
    return () => {
      document.removeEventListener("keydown", onKeyDown, true);
      document.removeEventListener("mousedown", onPointerDown, true);
      document.removeEventListener("selectionchange", refresh);
    };
  }, [activeIndex, close, editor, openState, refresh, selectItem]);

  if (!openState) return null;
  const items = filteredItems(openState.query);
  const active = items[activeIndex] ?? items[0];
  const flipUp = openState.rect.top + 300 > window.innerHeight;
  const style: React.CSSProperties = {
    left: openState.rect.left,
    top: flipUp ? undefined : openState.rect.top + 8,
    bottom: flipUp ? window.innerHeight - openState.rect.top + 24 : undefined,
  };

  return (
    <div className="docs-slash-menu" contentEditable={false} style={style}>
      {items.length === 0 ? (
        <div className="docs-slash-menu__empty">没有匹配的块</div>
      ) : (
        items.map((item, index) => (
          <button
            aria-label={`插入${item.label}`}
            className={`docs-slash-menu__item${item.id === active?.id ? " is-active" : ""}`}
            key={item.id}
            onClick={() => selectItem(item)}
            onMouseDown={(event) => event.preventDefault()}
            onMouseEnter={() => setActiveIndex(index)}
            type="button"
          >
            <span className="docs-slash-menu__glyph">{item.glyph}</span>
            <span className="docs-slash-menu__label">{item.label}</span>
            <span className="docs-slash-menu__hint">{item.hint}</span>
          </button>
        ))
      )}
    </div>
  );
}

function filteredItems(query: string): SlashItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [...SLASH_ITEMS];
  return SLASH_ITEMS.filter((item) => item.keywords.toLowerCase().includes(q) || item.label.includes(q));
}
