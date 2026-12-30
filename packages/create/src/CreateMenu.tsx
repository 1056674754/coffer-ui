import React, { useCallback, useEffect, useRef, useState } from "react";

import type { CreateHost, CreateMenuItem } from "@coffer-ui/core";

import { buildCreateMenuSections } from "./menu";

export interface CreateMenuProps {
  readonly host: CreateHost;
  readonly parentId?: string | null;
  /** Called after a node was created through the menu (host already knows the id). */
  readonly onCreated?: (item: CreateMenuItem) => void | Promise<void>;
  readonly label?: string;
  readonly className?: string;
}

/**
 * Feishu-style 「新建 ▾」 dropdown. No antd; styling lives in styles.css scoped
 * under `.cf-create` and reads `--cf-*` design tokens.
 */
export function CreateMenu(props: CreateMenuProps) {
  const { host, parentId, onCreated, label = "新建", className } = props;
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const fileRef = useRef<HTMLInputElement | null>(null);

  const sections = buildCreateMenuSections(host, parentId);

  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("mousedown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const select = useCallback(
    async (item: CreateMenuItem) => {
      if (item.status !== "ready" || item.disabled || busy) return;
      if (item.id === "upload") {
        fileRef.current?.click();
        return;
      }
      if (item.id === "link") {
        const url = window.prompt("输入链接地址");
        if (!url) return;
        setBusy(true);
        try {
          await host.addLink?.(url, parentId ?? null);
          await onCreated?.(item);
        } finally {
          setBusy(false);
          setOpen(false);
        }
        return;
      }
      setBusy(true);
      try {
        await item.onSelect?.();
        await onCreated?.(item);
      } finally {
        setBusy(false);
        setOpen(false);
      }
    },
    [busy, host, onCreated, parentId],
  );

  const onFilePicked = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file || !host.uploadFile) return;
      setBusy(true);
      try {
        await host.uploadFile(file, parentId ?? null);
      } finally {
        setBusy(false);
        setOpen(false);
      }
    },
    [host, parentId],
  );

  return (
    <div className={`cf-create${className ? ` ${className}` : ""}`} ref={rootRef}>
      <button
        aria-expanded={open}
        aria-haspopup="menu"
        className="cf-create__trigger"
        disabled={busy}
        onClick={() => setOpen((v) => !v)}
        type="button"
      >
        <span className="cf-create__plus" aria-hidden="true">＋</span>
        <span>{label}</span>
        <span className="cf-create__caret" aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="cf-create__panel" role="menu">
          {sections.map((section) => (
            <div className="cf-create__section" key={section.id}>
              {section.items.map((item) => (
                <button
                  className={`cf-create__item${item.status === "soon" ? " is-soon" : ""}`}
                  disabled={item.status !== "ready" || item.disabled}
                  key={item.id}
                  role="menuitem"
                  title={item.status === "soon" ? item.soonHint ?? "即将上线" : undefined}
                  onClick={() => void select(item)}
                  type="button"
                >
                  <span className={`cf-create__icon cf-create__icon--${item.icon ?? "dot"}`} aria-hidden="true" />
                  <span className="cf-create__label">{item.label}</span>
                  {item.status === "soon" && <span className="cf-create__soon">{item.soonHint ?? "即将上线"}</span>}
                </button>
              ))}
            </div>
          ))}
        </div>
      )}
      <input
        accept=".doc,.docx,.xlsx,.pptx,.pdf,.md,.txt,.png,.jpg,.jpeg"
        className="cf-create__file"
        onChange={(e) => void onFilePicked(e)}
        ref={fileRef}
        style={{ display: "none" }}
        type="file"
      />
    </div>
  );
}
