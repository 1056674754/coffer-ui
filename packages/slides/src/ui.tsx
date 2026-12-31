import React, { useCallback, useEffect, useRef, useState } from "react";

/* ── Tooltip（原生 title + 统一包裹，不改原按钮布局） ────────── */
export function Tooltip({
  title,
  children,
}: {
  title?: React.ReactNode;
  children: React.ReactNode;
  placement?: string;
  arrow?: boolean;
}) {
  return (
    <span className="cf-sl-tip" title={typeof title === "string" ? title : undefined}>
      {children}
    </span>
  );
}

/* ── Dropdown（点击弹层：支持分组/嵌套/选中态/禁用/分隔线） ── */
export interface MenuItem {
  key?: string;
  label?: React.ReactNode;
  type?: "divider";
  children?: MenuItem[];
  disabled?: boolean;
  danger?: boolean;
  icon?: React.ReactNode;
  onClick?: () => void;
}

export interface DropdownMenuConfig {
  items?: MenuItem[];
  onClick?: (info: { key: string; domEvent: React.MouseEvent | React.KeyboardEvent }) => void;
  selectable?: boolean;
  selectedKeys?: string[];
}

function MenuItems({
  items,
  selectedKeys,
  onPick,
}: {
  items: MenuItem[];
  selectedKeys: string[];
  onPick: (item: MenuItem, e: React.MouseEvent) => void;
}) {
  return (
    <>
      {items.map((item, idx) => {
        if (item.type === "divider") return <div key={`div-${idx}`} className="cf-sl-menu-divider" role="separator" />;
        const selected = item.key !== undefined && selectedKeys.includes(item.key);
        if (item.children?.length) {
          return (
            <div key={item.key ?? idx} className={`cf-sl-menu-item cf-sl-menu-item--sub${item.disabled ? " is-disabled" : ""}`} role="menuitem" aria-disabled={item.disabled || undefined}>
              {item.icon ? <span className="cf-sl-menu-icon">{item.icon}</span> : null}
              <span className="cf-sl-menu-label">{item.label}</span>
              <span className="cf-sl-menu-arrow">›</span>
              <div className="cf-sl-submenu" role="menu">
                <MenuItems items={item.children} selectedKeys={selectedKeys} onPick={onPick} />
              </div>
            </div>
          );
        }
        return (
          <button
            key={item.key ?? idx}
            type="button"
            className={`cf-sl-menu-item${selected ? " is-selected" : ""}${item.danger ? " is-danger" : ""}`}
            role="menuitem"
            disabled={item.disabled}
            onClick={(e) => {
              if (item.disabled) return;
              onPick(item, e);
            }}
          >
            {item.icon ? <span className="cf-sl-menu-icon">{item.icon}</span> : null}
            <span className="cf-sl-menu-label">{item.label}</span>
            {selected ? <span className="cf-sl-menu-check">✓</span> : null}
          </button>
        );
      })}
    </>
  );
}

export function Dropdown({
  menu,
  children,
}: {
  menu?: DropdownMenuConfig;
  children: React.ReactNode;
  trigger?: string[];
  placement?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number; minWidth: number }>({ left: 0, top: 0, minWidth: 160 });
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  const reposition = useCallback(() => {
    const el = wrapRef.current;
    if (!el) return;
    const r = el.getBoundingClientRect();
    const minWidth = Math.max(140, Math.round(r.width));
    const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - minWidth - 8));
    let top = r.bottom + 6;
    if (window.innerHeight - top < 220) {
      const menuH = menuRef.current?.offsetHeight ?? 240;
      top = Math.max(8, r.top - menuH - 6);
    }
    setPos({ left, top, minWidth });
  }, []);

  useEffect(() => {
    if (!open) return;
    reposition();
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (wrapRef.current?.contains(t) || menuRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    const onResize = () => setOpen(false);
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    window.addEventListener("scroll", onResize, true);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
      window.removeEventListener("scroll", onResize, true);
    };
  }, [open, reposition]);

  const items = menu?.items ?? [];
  const selectedKeys = menu?.selectedKeys ?? [];

  return (
    <span
      ref={wrapRef}
      className="cf-sl-dropdown-trigger"
      onClick={(e) => {
        e.stopPropagation();
        setOpen((v) => !v);
      }}
    >
      {children}
      {open ? (
        <div
          ref={menuRef}
          className="cf-sl-menu"
          role="menu"
          style={{ left: pos.left, top: pos.top, minWidth: pos.minWidth }}
          onClick={(e) => e.stopPropagation()}
        >
          <MenuItems
            items={items}
            selectedKeys={selectedKeys}
            onPick={(item, ev) => {
              if (item.onClick) item.onClick();
              if (item.key !== undefined) menu?.onClick?.({ key: item.key, domEvent: ev });
              setOpen(false);
            }}
          />
        </div>
      ) : null}
    </span>
  );
}

/* ── Popover（受控点击弹层；背景颜色填充用） ───────────────── */
export function Popover({
  content,
  open,
  onOpenChange,
  trigger,
  children,
}: {
  content: React.ReactNode;
  trigger?: string;
  open?: boolean;
  onOpenChange?: (v: boolean) => void;
  placement?: string;
  arrow?: boolean;
  children: React.ReactNode;
}) {
  const [innerOpen, setInnerOpen] = useState(false);
  const isOpen = open ?? innerOpen;
  const setOpen = (v: boolean) => {
    if (open === undefined) setInnerOpen(v);
    onOpenChange?.(v);
  };
  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const popRef = useRef<HTMLDivElement | null>(null);
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 0, top: 0 });

  useEffect(() => {
    if (!isOpen) return;
    const r = wrapRef.current?.getBoundingClientRect();
    if (r) {
      const width = 300;
      const left = Math.min(Math.max(8, r.left), Math.max(8, window.innerWidth - width - 8));
      let top = r.bottom + 8;
      if (window.innerHeight - top < 360) top = Math.max(8, r.top - 420);
      setPos({ left, top });
    }
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node | null;
      if (!t) return;
      if (wrapRef.current?.contains(t) || popRef.current?.contains(t)) return;
      setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onDown, true);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      document.removeEventListener("keydown", onKey);
    };
  }, [isOpen]);

  return (
    <span
      ref={wrapRef}
      className="cf-sl-popover-trigger"
      onClick={(e) => {
        if ((trigger || "click").includes("click")) {
          e.stopPropagation();
          setOpen(!isOpen);
        }
      }}
    >
      {children}
      {isOpen ? (
        <div
          ref={popRef}
          className="cf-sl-popover"
          style={{ left: pos.left, top: pos.top }}
          onClick={(e) => e.stopPropagation()}
        >
          {content}
        </div>
      ) : null}
    </span>
  );
}

/* ── 基础控件（原生实现，样式对齐 --pptx-* 主题变量） ───────── */
export function Button({
  children,
  onClick,
  loading,
  disabled,
  style,
  size,
}: {
  children?: React.ReactNode;
  onClick?: () => void;
  loading?: boolean;
  disabled?: boolean;
  style?: React.CSSProperties;
  size?: string;
}) {
  return (
    <button
      type="button"
      className={`cf-sl-btn${size === "small" ? " cf-sl-btn--small" : ""}`}
      style={style}
      disabled={disabled || loading}
      onClick={onClick}
    >
      {loading ? <span className="cf-sl-spinner" aria-hidden /> : null}
      {children}
    </button>
  );
}

export function Input({
  value,
  onChange,
  onPressEnter,
  placeholder,
  style,
  size,
}: {
  value?: string;
  onChange?: (e: React.ChangeEvent<HTMLInputElement>) => void;
  onPressEnter?: () => void;
  placeholder?: string;
  style?: React.CSSProperties;
  size?: string;
}) {
  return (
    <input
      className={`cf-sl-input${size === "small" ? " cf-sl-input--small" : ""}`}
      style={style}
      value={value}
      placeholder={placeholder}
      onChange={onChange}
      onKeyDown={(e) => {
        if (e.key === "Enter") onPressEnter?.();
      }}
    />
  );
}

export function InputNumber({
  value,
  onChange,
  min,
  max,
  style,
  prefix,
}: {
  value?: number | null;
  onChange?: (v: number | null) => void;
  min?: number;
  max?: number;
  style?: React.CSSProperties;
  prefix?: React.ReactNode;
  size?: string;
  variant?: string;
  controls?: boolean;
}) {
  return (
    <span className="cf-sl-input-number" style={style}>
      {prefix ? <span className="cf-sl-input-number-prefix">{prefix}</span> : null}
      <input
        type="number"
        value={typeof value === "number" ? value : ""}
        min={min}
        max={max}
        onChange={(e) => {
          const raw = e.target.value;
          if (raw === "") {
            onChange?.(null);
            return;
          }
          const n = Number(raw);
          if (Number.isFinite(n)) onChange?.(n);
        }}
      />
    </span>
  );
}

export function Select({
  value,
  onChange,
  options,
  style,
}: {
  value?: string;
  onChange?: (v: string) => void;
  options: Array<{ value: string; label?: React.ReactNode }>;
  style?: React.CSSProperties;
  size?: string;
  variant?: string;
  popupMatchSelectWidth?: boolean;
}) {
  return (
    <select
      className="cf-sl-select"
      style={style}
      value={value}
      onChange={(e) => onChange?.(e.target.value)}
    >
      {options.map((opt) => (
        <option key={opt.value} value={opt.value}>
          {typeof opt.label === "string" ? opt.label : opt.value}
        </option>
      ))}
    </select>
  );
}

/* ── message：轻量 toast ─────────────────────────────────────── */
function toast(kind: "info" | "success" | "warning" | "error", text: string) {
  if (typeof document === "undefined") return;
  let root = document.getElementById("cf-sl-toasts");
  if (!root) {
    root = document.createElement("div");
    root.id = "cf-sl-toasts";
    root.className = "cf-sl-toasts";
    document.body.appendChild(root);
  }
  const el = document.createElement("div");
  el.className = `cf-sl-toast cf-sl-toast--${kind}`;
  el.textContent = text;
  root.appendChild(el);
  window.setTimeout(() => {
    el.classList.add("is-leaving");
    window.setTimeout(() => el.remove(), 220);
  }, 2600);
}

export const message = {
  info: (text: string) => toast("info", text),
  success: (text: string) => toast("success", text),
  warning: (text: string) => toast("warning", text),
  error: (text: string) => toast("error", text),
};
