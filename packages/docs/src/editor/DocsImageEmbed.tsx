import React, { useEffect, useRef, useState } from "react";

import { KEYS } from "platejs";
import { PlateElement, useReadOnly, type PlateElementProps } from "platejs/react";

import { DocsBlockRemove } from "./DocsBlockRemove";
import { DocsUploadStateCard, readUploadFields } from "./DocsFileCard";
import { pendingUploads, removeFailedBlock, retryUpload } from "./DocsFileUpload";
import { refocusDocsEditor, useDocsEditorRoot, useDocsHost } from "./DocsHost";
import { DocsIcon } from "./DocsIcon";

export const DOCS_IMAGE_EMBED_TYPE = "docs-image-embed";

type DocsImageElement = {
  readonly url?: unknown;
  readonly fileName?: unknown;
  readonly uploadId?: unknown;
  readonly uploadError?: unknown;
  readonly children?: ReadonlyArray<{ readonly text?: string }>;
};

const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|svg|bmp|avif)$/i;
const MAX_IMAGE_BYTES = 25 * 1024 * 1024;

function isImageFile(file: File): boolean {
  return file.type.startsWith("image/") || IMAGE_EXT_RE.test(file.name);
}

/**
 * 图片块：块内选择 / 拖拽上传；渲染 = `<img src={url}>` + 点击放大。
 * 块上只存 url + fileName；url 由宿主 `uploadDocAsset` 返回（Coffer 后端项目级存储）。
 */
export function DocsImageEmbed(props: PlateElementProps) {
  const element = props.element as DocsImageElement;
  const editor = props.editor as any;
  const readOnly = useReadOnly();
  const rootRef = useDocsEditorRoot();
  const host = useDocsHost();
  const url = typeof element.url === "string" && element.url ? element.url : null;
  const fileName = typeof element.fileName === "string" && element.fileName ? element.fileName : "图片";
  const committed = url !== null;
  const [editing, setEditing] = useState(!committed);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  const [zoom, setZoom] = useState(false);
  const fileRef = useRef<HTMLInputElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (committed && editing) setEditing(false);
  }, [committed, editing]);

  useEffect(() => {
    if (editing && !readOnly) panelRef.current?.focus();
  }, [editing, readOnly]);

  const embedPath = () => editor.api.findPath(props.element);

  const commitUrl = (nextUrl: string, name: string) => {
    if (editor.dom?.readOnly) return;
    const path = embedPath();
    if (!path) return;
    editor.tf.setNodes({ url: nextUrl, fileName: name }, { at: path });
    setEditing(false);
    const nextPath = [...path.slice(0, -1), path[path.length - 1] + 1];
    if (editor.children[nextPath[nextPath.length - 1]] === undefined) {
      editor.tf.insertNodes({ children: [{ text: "" }], type: editor.getType(KEYS.p) }, { at: nextPath });
    }
    refocusDocsEditor(rootRef, editor, editor.api.start(nextPath) ?? undefined);
  };

  const cancelEdit = () => {
    if (editor.dom?.readOnly) return;
    if (committed) {
      setEditing(false);
      return;
    }
    const path = embedPath();
    if (!path) return;
    editor.tf.setNodes({ type: editor.getType(KEYS.p) }, { at: path });
    editor.tf.unsetNodes("url", { at: path });
    editor.tf.unsetNodes("fileName", { at: path });
    refocusDocsEditor(rootRef, editor, editor.api.start(path) ?? undefined);
  };

  const handleFile = async (file: File) => {
    if (editor.dom?.readOnly) return;
    if (!isImageFile(file)) {
      setLoadError("只支持 PNG / JPG / GIF / WebP / SVG / BMP 图片");
      return;
    }
    if (file.size > MAX_IMAGE_BYTES) {
      setLoadError("图片不能超过 25MB");
      return;
    }
    if (!host.uploadDocAsset) {
      setLoadError("当前宿主未接入图片上传");
      return;
    }
    setBusy(true);
    setLoadError("");
    try {
      const uploaded = await host.uploadDocAsset(file);
      commitUrl(uploaded.url, file.name);
    } catch (err) {
      setLoadError(err instanceof Error ? err.message : "上传失败");
    } finally {
      setBusy(false);
    }
  };

  // 上传中 / 失败状态（块即文件：拖入即建终态块，完成原地流转）
  {
    const { uploadId, uploadError } = readUploadFields(element);
    if (uploadId || uploadError) {
      const pending = uploadId ? pendingUploads.get(uploadId) : undefined;
      return (
        <PlateElement as="div" className="docs-image" {...props}>
          <DocsUploadStateCard
            blobUrl={pending?.blobUrl}
            error={uploadError}
            fileName={fileName}
            label="IMG"
            onRemove={() => removeFailedBlock(editor, props.element as never, rootRef)}
            onRetry={uploadId && uploadError ? () => retryUpload(editor, uploadId, "image") : undefined}
          />
        {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
      );
    }
  }
  if (readOnly && !committed) {
    return (
      <PlateElement as="div" className="docs-image" {...props}>
        <div contentEditable={false}>{fileName} · 只读，图片尚未就绪</div>
      {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
    );
  }
  if ((editing || !committed) && !readOnly) {
    return (
      <PlateElement as="div" className="docs-image docs-image--editing" {...props}>
        <div
          className="docs-image__picker"
          contentEditable={false}
          onDragOver={(event) => event.preventDefault()}
          onDrop={(event) => {
            event.preventDefault();
            event.stopPropagation();
            const file = event.dataTransfer.files?.[0];
            if (file) void handleFile(file);
          }}
          onKeyDown={(event) => {
            if (event.key === "Escape") {
              event.preventDefault();
              event.stopPropagation();
              cancelEdit();
            }
          }}
          ref={panelRef}
          tabIndex={-1}
        >
          <button
            className="docs-sheet__picker"
            disabled={busy}
            onClick={() => fileRef.current?.click()}
            onMouseDown={(event) => event.preventDefault()}
            type="button"
          >
            <span className="docs-sheet__picker-icon docs-image__icon">IMG</span>
            <span className="docs-sheet__picker-text">
              <strong>{busy ? "正在上传图片…" : "选择图片"}</strong>
              <small>点击选择图片（Esc 取消）；也可直接把图片拖进文档或粘贴截图</small>
            </span>
          </button>
          {loadError ? <p className="docs-sheet__hint docs-sheet__hint--error">{loadError}</p> : null}
          <input
            accept="image/*"
            contentEditable={false}
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) void handleFile(file);
              event.target.value = "";
            }}
            ref={fileRef}
            type="file"
          />
        </div>
      {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
    );
  }

  return (
    <PlateElement as="div" className="docs-image" {...props}>
      <div className="docs-embed-shell docs-image__shell" contentEditable={false}>
        <button className="docs-image__canvas" onClick={() => setZoom(true)} type="button">
          {loadError ? (
            <p className="docs-sheet__hint docs-sheet__hint--error">{loadError}</p>
          ) : url ? (
            <img
              alt={fileName}
              className="docs-image__img"
              onError={() => setLoadError("图片加载失败")}
              src={url}
            />
          ) : (
            <p className="docs-sheet__hint">正在加载图片…</p>
          )}
        </button>
        <div className="docs-embed-shell__footer">
          <span className="docs-image__footer-label">IMG</span>
          <span className="docs-embed-shell__footer-name">{fileName}</span>
        </div>
      </div>
      <DocsBlockRemove {...props} />
      {zoom && url ? (
        <div className="docs-image__zoom" contentEditable={false} onClick={() => setZoom(false)} role="presentation">
          <img alt={fileName} className="docs-image__zoom-img" src={url} />
          <button
            aria-label="关闭预览"
            className="docs-image__zoom-close"
            onClick={(event) => {
              event.stopPropagation();
              setZoom(false);
            }}
            type="button"
          >
            <DocsIcon name="close" />
          </button>
        </div>
      ) : null}
    {/* Slate void 节点必须渲染 children 占位，否则 Slate 校验会报错 */}
      <span className="docs-void-children">{props.children}</span>
    </PlateElement>
  );
}
