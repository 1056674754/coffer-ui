import React from "react";

import { useReadOnly } from "platejs/react";

/**
 * 文件块的“上传中 / 失败”状态卡（块即文件，上传是块的状态）。
 * 三类嵌入块（image/sheet/slides）共用；图片优先显示本地预览。
 */
export function DocsUploadStateCard(props: {
  label: string; // IMG / XLS / PPT
  fileName: string;
  blobUrl?: string;
  error?: string | null;
  onRetry?: () => void;
  onRemove: () => void;
}) {
  const { label, fileName, blobUrl, error, onRetry, onRemove } = props;
  const readOnly = useReadOnly();
  if (readOnly) {
    return (
      <div className="docs-file-card" contentEditable={false}>
        <span className="docs-file-card__icon">{label}</span>
        <div className="docs-file-card__body">
          <p className="docs-file-card__name">{fileName}</p>
          <p className="docs-file-card__hint">{error ? `上传失败：${error}` : "文件尚未就绪"} · 只读</p>
        </div>
      </div>
    );
  }
  if (error) {
    return (
      <div className="docs-file-card docs-file-card--error" contentEditable={false}>
        <span className="docs-file-card__icon">{label}</span>
        <div className="docs-file-card__body">
          <p className="docs-file-card__name">{fileName}</p>
          <p className="docs-file-card__hint docs-file-card__hint--error">上传失败：{error}</p>
          <div className="docs-file-card__actions">
            {onRetry ? (
              <button className="docs-file-card__btn" onClick={onRetry} onMouseDown={(event) => event.preventDefault()} type="button">
                重试
              </button>
            ) : null}
            <button className="docs-file-card__btn docs-file-card__btn--danger" onClick={onRemove} onMouseDown={(event) => event.preventDefault()} type="button">
              移除
            </button>
          </div>
        </div>
      </div>
    );
  }
  return (
    <div className="docs-file-card" contentEditable={false}>
      {blobUrl ? (
        <>
          <img alt="" className="docs-file-card__preview" src={blobUrl} />
          <div className="docs-file-card__veil">
            <span aria-hidden="true" className="docs-file-card__spinner" />
            <span className="docs-file-card__hint">正在上传 {fileName}…</span>
          </div>
          <div className="docs-file-card__bar">
            <span className="docs-file-card__bar-fill" />
          </div>
        </>
      ) : (
        <>
          <span className="docs-file-card__icon">{label}</span>
          <div className="docs-file-card__body">
            <p className="docs-file-card__name">{fileName}</p>
            <div className="docs-file-card__bar">
              <span className="docs-file-card__bar-fill" />
            </div>
            <p className="docs-file-card__hint">正在上传…</p>
          </div>
        </>
      )}
    </div>
  );
}

/** 通用：读 element 上的 uploadId / uploadError（三类块的字段契约）。 */
export function readUploadFields(element: {
  uploadId?: unknown;
  uploadError?: unknown;
}): { uploadId: string | null; uploadError: string | null } {
  return {
    uploadId: typeof element.uploadId === "string" && element.uploadId ? element.uploadId : null,
    uploadError: typeof element.uploadError === "string" && element.uploadError ? element.uploadError : null,
  };
}
