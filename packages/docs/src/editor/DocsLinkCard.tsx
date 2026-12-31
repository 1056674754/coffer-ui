import React, { useEffect, useRef, useState } from "react";

import { KEYS } from "platejs";
import { PlateElement, useReadOnly, type PlateElementProps } from "platejs/react";

import { DocsBlockRemove } from "./DocsBlockRemove";
import { DocsIcon } from "./DocsIcon";

export const DOCS_LINK_CARD_TYPE = "docs-link-card";

type ViewMode = "card" | "line" | "preview";

type DocsLinkCardElement = {
  readonly url?: unknown;
  readonly viewMode?: ViewMode;
  readonly children?: ReadonlyArray<{ readonly text?: string }>;
};

type LinkVariant = "image" | "pdf" | "chip";

type LinkIconKind = "archive" | "file" | "globe";

type LinkMeta = {
  readonly href: string;
  readonly host: string;
  readonly fileName: string;
  readonly variant: LinkVariant;
  readonly icon: LinkIconKind;
  readonly extLabel: string;
};

const IMAGE_EXTS = new Set(["png", "jpg", "jpeg", "gif", "webp", "svg", "bmp", "avif"]);

function safeDecode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/**
 * 1004 owner 定稿:能预览的做嵌入预览,不可预览的给紧凑文件条;
 * 图标归属:路径末段带扩展名才算文件,无扩展名一律网页地球。
 */
export function describeUrl(raw: string): LinkMeta {
  let withScheme = raw;
  if (!/^https?:\/\//i.test(raw)) {
    const isLocal = /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(raw);
    withScheme = `${isLocal ? "http" : "https"}://${raw}`;
  }
  try {
    const parsed = new URL(withScheme);
    const segments = parsed.pathname.replace(/\/+$/, "").split("/").filter(Boolean);
    const lastSegment = segments[segments.length - 1];
    const fileName = lastSegment ? safeDecode(lastSegment) : "";
    const hasExt = /^[^./]+\.[^./]+$/.test(fileName);
    const ext = hasExt ? fileName.split(".").pop()!.toLowerCase() : "";
    if (hasExt && IMAGE_EXTS.has(ext)) {
      return { href: parsed.toString(), host: parsed.host, fileName, variant: "image", icon: "globe", extLabel: ext.toUpperCase().slice(0, 4) };
    }
    if (hasExt && ext === "pdf") {
      return { href: parsed.toString(), host: parsed.host, fileName, variant: "pdf", icon: "file", extLabel: "PDF" };
    }
    const isArchive = ["zip", "rar", "7z", "gz", "tar"].includes(ext);
    return {
      href: parsed.toString(),
      host: parsed.host,
      fileName,
      variant: "chip",
      icon: hasExt ? ((isArchive ? "archive" : "file") as LinkIconKind) : "globe",
      extLabel: hasExt ? ext.toUpperCase().slice(0, 4) : "",
    };
  } catch {
    return { href: withScheme, host: raw, fileName: raw, variant: "chip", icon: "globe", extLabel: "" };
  }
}

/** 参考飞书图:折角文件造型 + 类型色渐变 + 白色后缀字 */
const FILE_GRADIENTS: Record<"archive" | "bitable" | "file" | "pdf" | "sheet" | "slides", readonly [string, string]> = {
  archive: ["#4d8cff", "#2f5fe0"],
  bitable: ["#a174f4", "#7c3aed"],
  file: ["#92979f", "#5b6470"],
  pdf: ["#e05252", "#c43e3e"],
  sheet: ["#4ec07a", "#1f9d55"],
  slides: ["#f2905a", "#e0641c"],
};

export function FileTypeIcon({ kind, label, size }: { kind: "archive" | "bitable" | "file" | "pdf" | "sheet" | "slides"; label: string; size: number }) {
  const [from, to] = FILE_GRADIENTS[kind];
  const gradId = `docs-link-grad-${kind}-${size}`;
  return (
    <svg aria-hidden="true" height={size} viewBox="0 0 38 38" width={size}>
      <defs>
        <linearGradient id={gradId} x1="0" x2="1" y1="0" y2="1">
          <stop offset="0" stopColor={from} />
          <stop offset="1" stopColor={to} />
        </linearGradient>
      </defs>
      <path d="M8 2.5h13.5L32 13v21a2.5 2.5 0 0 1-2.5 2.5h-21A2.5 2.5 0 0 1 6 34V5a2.5 2.5 0 0 1 2-2.5Z" fill={`url(#${gradId})`} />
      <path d="M21.5 2.5V11a2 2 0 0 0 2 2H32Z" fill="rgb(255 255 255 / 40%)" />
      <text dominantBaseline="middle" fill="#ffffff" fontFamily="ui-monospace, SFMono-Regular, Menlo, monospace" fontSize="8.5" fontWeight="700" textAnchor="middle" x="19" y="26">
        {label}
      </text>
    </svg>
  );
}

function WebIcon() {
  return (
    <span className="docs-link-card__chip-icon docs-link-card__chip-icon--globe">
      <DocsIcon name="globe" size="medium" />
    </span>
  );
}

/**
 * 卡内 input 卸载后 DOM 焦点会掉到 body——必须同时把焦点还给编辑器,
 * 否则后续键盘输入全部落空(1004 实测)。
 */
function refocusEditor(editor: PlateElementProps["editor"], point?: { offset: number; path: number[] }) {
  const editable = document.querySelector('[data-slate-editor="true"]');
  if (editable instanceof HTMLElement) editable.focus({ preventScroll: true });
  if (point) editor.tf.select(point);
}

/**
 * 文件/网页链接块,三视图模式(1004 owner 对标飞书):
 * line=近一行 / card=紧凑卡片 / preview=嵌入预览(可预览类型才有)。
 * viewMode 存元素属性随 Yjs 同步;渲染时缺省按类型兜底(存量块兼容)。
 * 工具栏悬浮在内容上方(JS hover——CSS :hover 会被 iframe 吞掉);
 * PDF 的 iframe 常驻 DOM(display:none 切换),防重载闪白。
 */
export function DocsLinkCard(props: PlateElementProps) {
  const element = props.element as DocsLinkCardElement;
  const editor = props.editor;
  const readOnly = useReadOnly();
  const [readerMode, setReaderMode] = useState<ViewMode | null>(null);
  const committed = typeof element.url === "string" && element.url !== "";
  const [editing, setEditing] = useState(!committed);
  const [draft, setDraft] = useState("");
  const [imageFailed, setImageFailed] = useState(false);
  const [copied, setCopied] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const inputRef = useRef<HTMLInputElement | null>(null);
  const canvasRef = useRef<HTMLDivElement | null>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (editing) inputRef.current?.focus();
  }, [editing]);

  // 工具栏 hover 用 JS 态(CSS :hover 会被 iframe 吞掉);PlateElement 不收
  // 鼠标 props,挂原生监听。依赖 [editing]:编辑分支没有 rootRef,提交后
  // 分支切换 ref 才挂上,须重挂监听([] 会永久漏挂,1004 实测)
  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    const enter = () => setHovered(true);
    const leave = () => setHovered(false);
    el.addEventListener("mouseenter", enter);
    el.addEventListener("mouseleave", leave);
    return () => {
      el.removeEventListener("mouseenter", enter);
      el.removeEventListener("mouseleave", leave);
    };
  }, [editing]);

  const cardPath = () => editor.api.findPath(props.element);

  const commit = () => {
    const value = draft.trim();
    if (!value) return;
    const path = cardPath();
    if (!path) return;
    editor.tf.setNodes({ url: value }, { at: path });
    setEditing(false);
    setImageFailed(false);
    const currentIndex = path[path.length - 1] ?? 0;
    const nextPath = [...path.slice(0, -1), currentIndex + 1];
    if (editor.children[currentIndex + 1] === undefined) {
      editor.tf.insertNodes({ children: [{ text: "" }], type: editor.getType(KEYS.p) }, { at: nextPath });
    }
    refocusEditor(editor, editor.api.start(nextPath) ?? undefined);
  };

  const cancelEdit = () => {
    const path = cardPath();
    if (!path) return;
    if (committed) {
      setEditing(false);
      return;
    }
    // 新卡 Esc 不删节点:删了选择会悬挂。退回成空段落并把光标放进去
    editor.tf.setNodes({ type: editor.getType(KEYS.p) }, { at: path });
    editor.tf.unsetNodes("url", { at: path });
    refocusEditor(editor, editor.api.start(path) ?? undefined);
  };

  if (readOnly && !committed) {
    return <PlateElement as="div" className="docs-link-card" {...props}><span contentEditable={false}>链接尚未设置 · 只读</span>{/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>;
  }
  if (editing && !readOnly) {
    return (
      <PlateElement as="div" className="docs-link-card docs-link-card--editing" {...props}>
        <input
          className="docs-link-card__input"
          contentEditable={false}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            event.stopPropagation();
            if (event.key === "Enter") {
              event.preventDefault();
              commit();
            }
            if (event.key === "Escape") {
              event.preventDefault();
              cancelEdit();
            }
          }}
          placeholder="粘贴文件或网页链接（图片/PDF 自动预览），回车确认"
          ref={inputRef}
          spellCheck={false}
          type="text"
          value={draft}
        />
      {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
    );
  }

  const info = describeUrl(element.url as string);
  const previewable = info.variant !== "chip";
  const fallbackMode: ViewMode = previewable ? "preview" : "card";
  const mode: ViewMode = (readOnly ? readerMode : null) ?? element.viewMode ?? fallbackMode;
  const effectiveMode: ViewMode = mode === "preview" && !previewable ? "card" : mode;
  const displayName = info.fileName || info.host;

  const setViewMode = (next: ViewMode) => {
    if (editor.dom?.readOnly) { setReaderMode(next); return; }
    const path = cardPath();
    if (path) editor.tf.setNodes({ viewMode: next }, { at: path });
  };

  const toggleFullscreen = () => {
    const el = canvasRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => {});
      return;
    }
    if (el.requestFullscreen) {
      el.requestFullscreen().catch(() => setMaximized((v) => !v));
    } else {
      setMaximized((v) => !v);
    }
  };

  const copyLink = () => {
    navigator.clipboard
      ?.writeText(info.href)
      .then(() => {
        setCopied(true);
        window.setTimeout(() => setCopied(false), 1600);
      })
      .catch(() => {});
  };

  /** 悬浮工具栏:全屏(仅预览态)/下载/行/卡片/预览(仅可预览类型);任何模式都可切换 */
  const toolbar = (
    <div className="docs-link-card__toolbar" contentEditable={false} data-show={hovered ? "true" : "false"}>
      {effectiveMode === "preview" && (
        <button aria-label="全屏预览" className="docs-link-card__toolbtn" onClick={toggleFullscreen} onMouseDown={(event) => event.preventDefault()} title="全屏" type="button">
          <DocsIcon name="expand" size="small" />
        </button>
      )}
      <a aria-label="下载" className="docs-link-card__toolbtn" download={info.fileName || true} href={info.href} onClick={(event) => event.stopPropagation()} title="下载">
        <DocsIcon name="download" size="small" />
      </a>
      <button aria-label="一行模式" className={`docs-link-card__toolbtn${effectiveMode === "line" ? " is-active" : ""}`} onClick={() => setViewMode("line")} onMouseDown={(event) => event.preventDefault()} title="一行模式" type="button">
        <DocsIcon name="menu" size="small" />
      </button>
      <button aria-label="卡片模式" className={`docs-link-card__toolbtn${effectiveMode === "card" ? " is-active" : ""}`} onClick={() => setViewMode("card")} onMouseDown={(event) => event.preventDefault()} title="卡片模式" type="button">
        <DocsIcon name="list" size="small" />
      </button>
      {previewable && (
        <button aria-label="预览模式" className={`docs-link-card__toolbtn${effectiveMode === "preview" ? " is-active" : ""}`} onClick={() => setViewMode("preview")} onMouseDown={(event) => event.preventDefault()} title="预览模式" type="button">
          <DocsIcon name="eye" size="small" />
        </button>
      )}
    </div>
  );

  /** 行/卡两模式共用的紧凑条(line 无边框底色,card 640 小卡+眼睛) */
  const rowline = (visual: "line" | "card") => (
    <a className={`docs-link-card__rowline docs-link-card__rowline--${visual}`} contentEditable={false} href={info.href} onClick={(event) => event.stopPropagation()} rel="noreferrer noopener" target="_blank">
      {info.icon === "globe" ? (
        <WebIcon />
      ) : (
        <FileTypeIcon kind={info.icon === "archive" ? "archive" : "file"} label={info.extLabel || "FILE"} size={visual === "line" ? 16 : 38} />
      )}
      <span className="docs-link-card__rowline-name">{displayName}</span>
      {visual === "card" && (
        <span
          className="docs-link-card__rowline-eye"
          contentEditable={false}
          onClick={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (previewable) setViewMode("preview");
          }}
          onMouseDown={(event) => event.preventDefault()}
          role="button"
          title={previewable ? "预览" : undefined}
        >
          <DocsIcon name="eye" size="small" />
        </span>
      )}
    </a>
  );

  if (info.variant === "pdf") {
    // iframe 常驻 DOM(line/card 模式仅 display:none),切换模式不重载
    return (
      <PlateElement
        as="div"
        className={`docs-link-card docs-link-card--pdf is-mode-${effectiveMode}`}
        {...props}
        ref={rootRef}
      >
        {toolbar}
        <div className="docs-embed-shell">
          <div className={`docs-link-card__preview-canvas${maximized ? " is-maximized" : ""}`} contentEditable={false} ref={canvasRef}>
            <iframe allowFullScreen className="docs-link-card__preview-frame" src={info.href} title={info.fileName || "PDF 预览"} />
          </div>
          <a className="docs-embed-shell__footer" href={info.href} onClick={(event) => event.stopPropagation()} rel="noreferrer noopener" target="_blank">
            <span className="docs-embed-shell__footer-icon">
              <FileTypeIcon kind="pdf" label="PDF" size={16} />
            </span>
            <span className="docs-embed-shell__footer-name">{displayName}</span>
            <span className="docs-embed-shell__footer-open">
              <DocsIcon name="external" size="small" />
            </span>
          </a>
        </div>
        {rowline(effectiveMode === "line" ? "line" : "card")}
        {!readOnly && effectiveMode !== "preview" && (
          <button
            aria-label="编辑链接"
            className="docs-link-card__edit"
            contentEditable={false}
            onClick={() => {
              setDraft(element.url as string);
              setEditing(true);
            }}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          >
            <DocsIcon name="edit" size="small" />
          </button>
        )}
        <DocsBlockRemove {...props} />
        <span className="docs-link-card__rawurl">{info.href}</span>
      {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
    );
  }

  if (info.variant === "image") {
    const showImage = info.variant === "image" && !imageFailed;
    return (
      <PlateElement
        as="div"
        className={`docs-link-card docs-link-card--image is-mode-${effectiveMode}`}
        {...props}
        ref={rootRef}
      >
        {effectiveMode === "preview" && showImage ? (
          <>
            {toolbar}
            <div className="docs-embed-shell">
              <div className={`docs-link-card__preview-canvas docs-link-card__preview-canvas--image${maximized ? " is-maximized" : ""}`} contentEditable={false} ref={canvasRef}>
                <a href={info.href} rel="noreferrer noopener" target="_blank">
                  <img alt={displayName} className="docs-link-card__image" loading="lazy" onError={() => setImageFailed(true)} src={info.href} />
                </a>
              </div>
              <a className="docs-embed-shell__footer" href={info.href} onClick={(event) => event.stopPropagation()} rel="noreferrer noopener" target="_blank">
                <span className="docs-embed-shell__footer-icon">
                  <FileTypeIcon kind="file" label={info.extLabel || "IMG"} size={16} />
                </span>
                <span className="docs-embed-shell__footer-name">{displayName}</span>
                <span className="docs-embed-shell__footer-open">
                  <DocsIcon name="external" size="small" />
                </span>
              </a>
            </div>
          </>
        ) : (
          rowline(effectiveMode === "line" ? "line" : "card")
        )}
        {!readOnly && effectiveMode !== "preview" && (
          <button
            aria-label="编辑链接"
            className="docs-link-card__edit"
            contentEditable={false}
            onClick={() => {
              setDraft(element.url as string);
              setEditing(true);
            }}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          >
            <DocsIcon name="edit" size="small" />
          </button>
        )}
        <DocsBlockRemove {...props} />
        <span className="docs-link-card__rawurl">{info.href}</span>
      {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
    );
  }

  // chip(压缩包/普通文件/网页):行/卡两模式 + 迷你工具栏(下载+两模式)
  return (
    <PlateElement
      as="div"
      className={`docs-link-card docs-link-card--chip is-mode-${effectiveMode}`}
      {...props}
      ref={rootRef}
    >
      <div className="docs-link-card__toolbar docs-link-card__toolbar--mini" contentEditable={false} data-show={hovered ? "true" : "false"}>
        <a aria-label="下载" className="docs-link-card__toolbtn" download={info.fileName || true} href={info.href} onClick={(event) => event.stopPropagation()} title="下载">
          <DocsIcon name="download" size="small" />
        </a>
        <button aria-label="一行模式" className={`docs-link-card__toolbtn${effectiveMode === "line" ? " is-active" : ""}`} onClick={() => setViewMode("line")} onMouseDown={(event) => event.preventDefault()} title="一行模式" type="button">
          <DocsIcon name="menu" size="small" />
        </button>
        <button aria-label="卡片模式" className={`docs-link-card__toolbtn${effectiveMode === "card" ? " is-active" : ""}`} onClick={() => setViewMode("card")} onMouseDown={(event) => event.preventDefault()} title="卡片模式" type="button">
          <DocsIcon name="list" size="small" />
        </button>
      </div>
      {rowline(effectiveMode === "line" ? "line" : "card")}
      {!readOnly && <button
        aria-label="编辑链接"
        className="docs-link-card__edit"
        contentEditable={false}
        onClick={() => {
          setDraft(element.url as string);
          setEditing(true);
        }}
        onMouseDown={(event) => event.preventDefault()}
        type="button"
      >
        <DocsIcon name="edit" size="small" />
      </button>}
      <DocsBlockRemove {...props} />
      <span className="docs-link-card__rawurl">{info.href}</span>
    {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
  );
}
