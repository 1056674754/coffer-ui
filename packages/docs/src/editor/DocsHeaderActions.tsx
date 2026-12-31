import React, { useEffect, useRef, useState } from "react";

import { DocsIcon } from "./DocsIcon";

type OpenMenu = "edit" | "more" | null;

type ContainerRef = { readonly current: HTMLElement | null };

export type DocsHeaderActionsProps = {
  readonly canDeleteDocument?: boolean;
  readonly canEdit?: boolean;
  readonly editing: boolean;
  readonly onCreateDocument?: () => void;
  readonly onDeleteDocument?: () => void;
  readonly onEditingChange: (editing: boolean) => void;
  readonly onOpenSearch?: () => void;
  readonly onShare?: () => void;
  readonly onThemeChange?: () => void;
  readonly theme?: "dark" | "light";
  readonly title: string;
  /** Root element of this document view; scopes downloads when several doc panes are kept alive. */
  readonly containerRef?: ContainerRef;
};

function downloadMarkdown(title: string, containerRef?: ContainerRef): void {
  const root = containerRef?.current ?? document;
  const editor = root.querySelector('[aria-label="文档正文"]');
  if (!(editor instanceof HTMLElement)) return;
  const blocks = Array.from(editor.querySelectorAll(".docs-block-wrap")).map((wrap) => wrap.querySelector(".docs-block-body > *")).filter((node): node is Element => !!node);
  const lines = blocks.flatMap((block) => {
    const text = block.textContent?.trim();
    if (!text) return [];
    if (block.tagName === "H1") return [`# ${text}`];
    if (block.tagName === "H2") return [`## ${text}`];
    if (block.tagName === "H3") return [`### ${text}`];
    if (block.tagName === "BLOCKQUOTE") return [`> ${text}`];
    if (block.tagName === "UL") return Array.from(block.querySelectorAll("li")).map((li) => `- ${li.textContent?.trim() || ""}`);
    if (block.tagName === "OL") return Array.from(block.querySelectorAll("li")).map((li, index) => `${index + 1}. ${li.textContent?.trim() || ""}`);
    return [text];
  });
  const blob = new Blob([`${lines.join("\n\n")}\n`], { type: "text/markdown;charset=utf-8" });
  const href = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.download = `${title.trim() || "未命名文档"}.md`;
  link.href = href;
  link.click();
  URL.revokeObjectURL(href);
}

export function DocsHeaderActions(props: DocsHeaderActionsProps) {
  const [openMenu, setOpenMenu] = useState<OpenMenu>(null);
  const [deleteArmed, setDeleteArmed] = useState(false);
  const [shared, setShared] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const editTriggerRef = useRef<HTMLButtonElement>(null);
  const moreTriggerRef = useRef<HTMLButtonElement>(null);
  const shareTimerRef = useRef<number | undefined>(undefined);

  const closeMenu = (restoreFocus: boolean) => {
    const trigger = openMenu === "edit" ? editTriggerRef.current : moreTriggerRef.current;
    setOpenMenu(null);
    setDeleteArmed(false);
    if (restoreFocus) window.requestAnimationFrame(() => trigger?.focus());
  };

  useEffect(() => {
    if (!openMenu) return;
    const handlePointerDown = (event: PointerEvent) => {
      if (event.target instanceof Node && !rootRef.current?.contains(event.target)) closeMenu(true);
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") closeMenu(true);
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [openMenu]);

  useEffect(() => () => window.clearTimeout(shareTimerRef.current), []);

  const chooseEditing = (editing: boolean) => {
    props.onEditingChange(editing);
    closeMenu(true);
  };

  const handleShare = () => {
    if (!props.onShare) return;
    props.onShare();
    setShared(true);
    window.clearTimeout(shareTimerRef.current);
    shareTimerRef.current = window.setTimeout(() => setShared(false), 1600);
  };

  const canEdit = props.canEdit !== false;

  return (
    <div className="docs-header-actions" ref={rootRef}>
      <button
        className="docs-header-action docs-header-action--share"
        disabled={!props.onShare}
        onClick={handleShare}
        title={props.onShare ? "复制文档链接" : "暂不支持分享"}
        type="button"
      >
        <DocsIcon name="share" size="small" />
        <span>{shared ? "已复制" : "分享"}</span>
      </button>
      <div className="docs-header-disclosure">
        <button
          aria-expanded={openMenu === "edit"}
          aria-haspopup="menu"
          aria-label={props.editing ? "编辑模式" : "只读模式"}
          className="docs-header-action"
          onClick={() => {
            setDeleteArmed(false);
            setOpenMenu((current) => (current === "edit" ? null : "edit"));
          }}
          ref={editTriggerRef}
          type="button"
        >
          <DocsIcon name="edit" size="small" />
          <span>{props.editing ? "编辑" : "只读"}</span>
          <DocsIcon name="chevron" size="small" />
        </button>
        {openMenu === "edit" ? (
          <div aria-label="编辑模式" className="docs-header-menu docs-header-menu--edit" role="menu">
            <button
              aria-checked={props.editing}
              disabled={!canEdit}
              onClick={() => chooseEditing(true)}
              role="menuitemradio"
              type="button"
            >
              <DocsIcon name="edit" size="small" />
              <span>
                <strong>编辑模式</strong>
                <small>可修改标题与正文</small>
              </span>
            </button>
            <button
              aria-checked={!props.editing}
              onClick={() => chooseEditing(false)}
              role="menuitemradio"
              type="button"
            >
              <DocsIcon name="document" size="small" />
              <span>
                <strong>只读模式</strong>
                <small>专注阅读，避免误改</small>
              </span>
            </button>
          </div>
        ) : null}
      </div>
      <button
        aria-label="文档通知不可用"
        className="docs-icon-button docs-header-secondary"
        disabled
        title="消息服务未接入，不可用"
        type="button"
      >
        <DocsIcon name="bell" />
      </button>
      <button
        aria-label="搜索文档"
        className="docs-icon-button docs-header-secondary"
        disabled={!props.onOpenSearch}
        onClick={props.onOpenSearch}
        title="查找正文"
        type="button"
      >
        <DocsIcon name="search" />
      </button>
      <button
        aria-label="新建文档"
        className="docs-icon-button docs-header-secondary"
        disabled={!props.onCreateDocument}
        onClick={props.onCreateDocument}
        title="新建文档"
        type="button"
      >
        <DocsIcon name="add" />
      </button>
      <div className="docs-header-disclosure">
        <button
          aria-expanded={openMenu === "more"}
          aria-haspopup="menu"
          aria-label="更多文档操作"
          className="docs-icon-button"
          onClick={() => {
            setDeleteArmed(false);
            setOpenMenu((current) => (current === "more" ? null : "more"));
          }}
          ref={moreTriggerRef}
          type="button"
        >
          <DocsIcon name="more" />
        </button>
        {openMenu === "more" ? (
          <div aria-label="更多文档操作" className="docs-header-menu docs-header-menu--more" role="menu">
            {props.onThemeChange ? (
              <button
                onClick={() => {
                  props.onThemeChange?.();
                  closeMenu(true);
                }}
                role="menuitem"
                type="button"
              >
                <DocsIcon name={props.theme === "dark" ? "sun" : "moon"} size="small" />
                <span>{props.theme === "dark" ? "切换为白天模式" : "切换为夜间模式"}</span>
              </button>
            ) : null}
            <button
              disabled={!props.onCreateDocument}
              onClick={() => {
                props.onCreateDocument?.();
                closeMenu(true);
              }}
              role="menuitem"
              type="button"
            >
              <DocsIcon name="add" size="small" />
              <span>新建文档</span>
            </button>
            <button
              onClick={() => {
                downloadMarkdown(props.title, props.containerRef);
                closeMenu(true);
              }}
              role="menuitem"
              type="button"
            >
              <DocsIcon name="download" size="small" />
              <span>下载为 Markdown</span>
            </button>
            {props.onDeleteDocument ? (
              <>
                <span aria-hidden="true" className="docs-header-menu__separator" />
                <button
                  className="docs-header-menu__danger"
                  disabled={props.canDeleteDocument === false}
                  onClick={() => {
                    if (!deleteArmed) {
                      setDeleteArmed(true);
                      return;
                    }
                    props.onDeleteDocument?.();
                    closeMenu(true);
                  }}
                  role="menuitem"
                  title={props.canDeleteDocument === false ? "当前不可删除" : undefined}
                  type="button"
                >
                  <DocsIcon name="trash" size="small" />
                  <span>{deleteArmed ? "确认删除此文档" : "删除文档"}</span>
                </button>
              </>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}
