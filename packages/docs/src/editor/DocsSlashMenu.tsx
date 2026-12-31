import React, { useCallback, useEffect, useRef, useState } from "react";

import { toggleList } from "@platejs/list";
import { KEYS } from "platejs";
import { useEditorReadOnly, useEditorRef } from "platejs/react";

import { DOCS_LINK_CARD_TYPE } from "./DocsLinkCard";
import { useDocsEditorRoot } from "./DocsHost";
import {
  DOCS_BITABLE_EMBED_TYPE,
  DOCS_FORMULA_BLOCK_TYPE,
  DOCS_IMAGE_EMBED_TYPE,
  DOCS_SHEET_EMBED_TYPE,
  DOCS_SLIDES_EMBED_TYPE,
} from "./embedTypes";

/* eslint-disable @typescript-eslint/no-explicit-any */

type SlashItem = {
  readonly id: string;
  readonly label: string;
  readonly glyph: string;
  readonly hint: string;
  readonly keywords: string;
  readonly apply: (editor: any, path: number[]) => void;
  /** 即将支持：置灰展示、不可选中（对齐飞书「/」菜单全貌） */
  readonly disabled?: boolean;
};

/** 空段落里输入 "/" 唤起的插入菜单(飞书/Notion 习惯);也是后续嵌入块(文件卡/多维表格/Excel)的插入入口 */
export const SLASH_ITEMS: readonly SlashItem[] = [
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
    id: "image",
    label: "图片",
    glyph: "IMG",
    hint: "",
    keywords: "image 图片 照片 粘贴 截图",
    apply: (editor, path) => {
      editor.tf.setNodes({ type: DOCS_IMAGE_EMBED_TYPE }, { at: path });
    },
  },
  {
    id: "formula",
    label: "公式",
    glyph: "FX",
    hint: "",
    keywords: "formula 公式 latex 数学",
    apply: (editor, path) => {
      editor.tf.setNodes({ type: DOCS_FORMULA_BLOCK_TYPE }, { at: path });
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

/**
 * 即将支持（对标飞书「/」菜单全貌）：先在菜单露面、置灰不可点、搜索可命中；
 * 实现一块就从这里挪进 SLASH_ITEMS 并接上 apply。与 SLASH_ITEMS 合计 57 项。
 */
export const UPCOMING_ITEMS: readonly SlashItem[] = [
  { id: "x-video", label: "视频", glyph: "VID", hint: "", keywords: "video 视频", apply: () => undefined, disabled: true },
  { id: "x-table", label: "表格", glyph: "TBL", hint: "", keywords: "table 表格", apply: () => undefined, disabled: true },
  { id: "x-columns", label: "分栏", glyph: "COLS", hint: "", keywords: "columns 分栏 布局", apply: () => undefined, disabled: true },
  { id: "x-callout", label: "高亮块", glyph: "CALL", hint: "", keywords: "callout 高亮块 提示框", apply: () => undefined, disabled: true },
  { id: "x-sync", label: "同步块", glyph: "SYNC", hint: "", keywords: "sync 同步块", apply: () => undefined, disabled: true },
  { id: "x-template", label: "模板", glyph: "TMPL", hint: "", keywords: "template 模板", apply: () => undefined, disabled: true },
  { id: "x-subdoc", label: "子文档", glyph: "SUBD", hint: "", keywords: "subdoc 子文档 嵌套", apply: () => undefined, disabled: true },
  { id: "x-btn-link", label: "打开超链接", glyph: "BTN", hint: "", keywords: "button 超链接 打开按钮", apply: () => undefined, disabled: true },
  { id: "x-btn-copy", label: "创建副本", glyph: "BTN", hint: "", keywords: "button 副本按钮 复制按钮", apply: () => undefined, disabled: true },
  { id: "x-btn-watch", label: "关注文档更新", glyph: "BTN", hint: "", keywords: "button 关注按钮 订阅", apply: () => undefined, disabled: true },
  { id: "x-view-kanban", label: "看板", glyph: "BIT", hint: "", keywords: "kanban 看板 视图", apply: () => undefined, disabled: true },
  { id: "x-view-gantt", label: "甘特图", glyph: "BIT", hint: "", keywords: "gantt 甘特图 视图", apply: () => undefined, disabled: true },
  { id: "x-view-gallery", label: "画册", glyph: "BIT", hint: "", keywords: "gallery 画册 视图", apply: () => undefined, disabled: true },
  { id: "x-view-link", label: "关联已有多维表格", glyph: "BIT", hint: "", keywords: "关联 多维表格 链接视图", apply: () => undefined, disabled: true },
  { id: "x-board", label: "画板", glyph: "BRSH", hint: "", keywords: "board 画板 绘画", apply: () => undefined, disabled: true },
  { id: "x-mindmap", label: "思维导图", glyph: "MIND", hint: "", keywords: "mindmap 思维导图 思维笔记", apply: () => undefined, disabled: true },
  { id: "x-flow", label: "流程图", glyph: "FLOW", hint: "", keywords: "flow 流程图 flowchart", apply: () => undefined, disabled: true },
  { id: "x-uml", label: "UML 图", glyph: "UML", hint: "", keywords: "uml uml图", apply: () => undefined, disabled: true },
  { id: "x-people", label: "人员", glyph: "PPL", hint: "", keywords: "people 人员 at 成员", apply: () => undefined, disabled: true },
  { id: "x-group-card", label: "群名片", glyph: "GRP", hint: "", keywords: "group 群名片 群聊", apply: () => undefined, disabled: true },
  { id: "x-cloud-doc", label: "云文档", glyph: "DOC", hint: "", keywords: "clouddoc 云文档", apply: () => undefined, disabled: true },
  { id: "x-task-list", label: "任务清单", glyph: "TASK", hint: "", keywords: "task 任务清单", apply: () => undefined, disabled: true },
  { id: "x-poll", label: "投票", glyph: "POLL", hint: "", keywords: "poll 投票", apply: () => undefined, disabled: true },
  { id: "x-date", label: "日期提醒", glyph: "DATE", hint: "", keywords: "date 日期 提醒", apply: () => undefined, disabled: true },
  { id: "x-form-collect", label: "信息收集", glyph: "SRVY", hint: "", keywords: "信息收集 表单 收集", apply: () => undefined, disabled: true },
  { id: "x-schedule", label: "日程", glyph: "CAL", hint: "", keywords: "schedule 日程 日历", apply: () => undefined, disabled: true },
  { id: "x-meeting", label: "会议议程", glyph: "MEET", hint: "", keywords: "meeting 会议 议程", apply: () => undefined, disabled: true },
  { id: "x-subpages", label: "子页面列表", glyph: "SUBP", hint: "", keywords: "子页面 列表", apply: () => undefined, disabled: true },
  { id: "x-wiki-feed", label: "知识库动态", glyph: "FEED", hint: "", keywords: "知识库 动态", apply: () => undefined, disabled: true },
  { id: "x-jira", label: "Jira", glyph: "JIRA", hint: "", keywords: "jira 项目", apply: () => undefined, disabled: true },
  { id: "x-view-table", label: "视图表格", glyph: "VWTB", hint: "", keywords: "视图表格 项目", apply: () => undefined, disabled: true },
  { id: "x-detail-card", label: "详情卡片", glyph: "CARD", hint: "", keywords: "详情卡片 项目", apply: () => undefined, disabled: true },
  { id: "x-web-card", label: "网页卡片", glyph: "WEB", hint: "", keywords: "网页 卡片 链接预览", apply: () => undefined, disabled: true },
  { id: "x-wechat-article", label: "订阅号文章", glyph: "WCHA", hint: "", keywords: "订阅号 公众号 文章", apply: () => undefined, disabled: true },
  { id: "x-countdown", label: "倒计时", glyph: "CDWN", hint: "", keywords: "倒计时 countdown", apply: () => undefined, disabled: true },
  { id: "x-html", label: "HTML 块", glyph: "HTML", hint: "", keywords: "html 代码块", apply: () => undefined, disabled: true },
  { id: "x-toc", label: "目录导航", glyph: "TOC", hint: "", keywords: "目录 导航 大纲", apply: () => undefined, disabled: true },
  { id: "x-timeline", label: "时间轴", glyph: "TIME", hint: "", keywords: "时间轴 timeline", apply: () => undefined, disabled: true },
  { id: "x-text-draw", label: "文本绘图", glyph: "TXTD", hint: "", keywords: "文本绘图 diagram", apply: () => undefined, disabled: true },
  { id: "x-widgets", label: "更多小组件", glyph: "WGT", hint: "", keywords: "小组件 widget", apply: () => undefined, disabled: true },
  { id: "x-emb-douyin", label: "抖音", glyph: "DY", hint: "", keywords: "抖音 douyin 视频", apply: () => undefined, disabled: true },
  { id: "x-emb-bilibili", label: "哔哩哔哩", glyph: "BILI", hint: "", keywords: "哔哩哔哩 bilibili B站", apply: () => undefined, disabled: true },
  { id: "x-emb-youku", label: "优酷", glyph: "YKU", hint: "", keywords: "优酷 youku 视频", apply: () => undefined, disabled: true },
  { id: "x-emb-iqiyi", label: "爱奇艺", glyph: "IQY", hint: "", keywords: "爱奇艺 iqiyi 视频", apply: () => undefined, disabled: true },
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
  const readOnly = useEditorReadOnly();
  const rootRef = useDocsEditorRoot();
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
      if (item.disabled || editor.dom.readOnly) { close(); return; }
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
      const root = rootRef.current?.querySelector('[data-slate-editor="true"]');
      return root instanceof HTMLElement ? root : null;
    };

    const isKeyInEditable = (event: KeyboardEvent) =>
      event.target instanceof Node && editable()?.contains(event.target) === true;

    if (readOnly) { close(); return; }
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
          if (item && !item.disabled) selectItem(item);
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
      const menu = rootRef.current?.querySelector(".docs-slash-menu");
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
  }, [activeIndex, close, editor, openState, readOnly, refresh, rootRef, selectItem]);

  if (!openState || readOnly) return null;
  const items = filteredItems(openState.query);
  const active = items[activeIndex] ?? items[0];
  const rect = openState.rect;
  const flipUp = rect.top + 300 > window.innerHeight;
  const style: React.CSSProperties = {
    left: rect.left,
    top: flipUp ? undefined : rect.top + 8,
    bottom: flipUp ? window.innerHeight - rect.top + 24 : undefined,
  };

  return (
    <div className="docs-slash-menu" contentEditable={false} style={style}>
      {items.length === 0 ? (
        <div className="docs-slash-menu__empty">没有匹配的块</div>
      ) : (
        items.map((item, index) => {
          const previous = index > 0 ? items[index - 1] : undefined;
          const showGroupHeader = item.disabled && !previous?.disabled;
          return (
            <React.Fragment key={item.id}>
              {showGroupHeader ? <p className="docs-slash-menu__group">即将支持</p> : null}
              <button
                aria-disabled={item.disabled || undefined}
                aria-label={item.disabled ? `${item.label}(即将支持)` : `插入${item.label}`}
                className={`docs-slash-menu__item${item.id === active?.id && !item.disabled ? " is-active" : ""}${item.disabled ? " docs-slash-menu__item--disabled" : ""}`}
                onClick={() => {
                  if (!item.disabled) selectItem(item);
                }}
                onMouseDown={(event) => event.preventDefault()}
                onMouseEnter={() => {
                  if (!item.disabled) setActiveIndex(index);
                }}
                type="button"
              >
                <span className="docs-slash-menu__glyph">{item.glyph}</span>
                <span className="docs-slash-menu__label">{item.label}</span>
                <span className="docs-slash-menu__hint">{item.disabled ? "即将支持" : item.hint}</span>
              </button>
            </React.Fragment>
          );
        })
      )}
    </div>
  );
}

export function filteredItems(query: string): SlashItem[] {
  const all = [...SLASH_ITEMS, ...UPCOMING_ITEMS];
  const q = query.trim().toLowerCase();
  if (!q) return all;
  return all.filter((item) => item.keywords.toLowerCase().includes(q) || item.label.includes(q));
}
