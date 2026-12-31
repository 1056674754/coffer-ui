import React, { useEffect, useMemo, useRef, useState } from "react";

import type { CollabRole, SlidesHost } from "@coffer-ui/core";
import { PowerPointViewer } from "pptx-react-viewer";

import { buildSlidesCollaboration, type SlidesViewerCollaboration } from "./collab";

export interface SlidesEditorProps {
  readonly host: SlidesHost;
  /** Asset id of the .pptx bytes. */
  readonly assetId: string;
  readonly userName: string;
  readonly userColor?: string;
  readonly role?: CollabRole;
  readonly writeBackDebounceMs?: number;
  /** 只读本地模式：不连协同 WS、不写回（只读成员 / 归档项目） */
  readonly localOnly?: boolean;
  readonly className?: string;
  readonly onSaved?: (bytes: Uint8Array) => void;
  readonly onError?: (message: string) => void;
  /** Extra props forwarded to pptx-react-viewer (fonts, autosave, …). */
  readonly viewerProps?: Record<string, unknown>;
}

type ViewerCollabProp = React.ComponentProps<typeof PowerPointViewer>["collaboration"];

/**
 * <SlidesEditor> — loads pptx bytes through the SlidesHost adapter, renders the
 * vendored pptx-react-viewer fork, and wires its built-in Yjs collaboration
 * (y-websocket transport, presence, follow mode, owner write-back).
 */
export function SlidesEditor(props: SlidesEditorProps) {
  const { host, assetId, userName, userColor, role, writeBackDebounceMs, className, onSaved, onError, viewerProps, localOnly = false } = props;
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [collab, setCollab] = useState<SlidesViewerCollaboration | null | undefined>(undefined);
  const [error, setError] = useState<string | null>(null);
  const viewerRef = useRef<any>(null);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const editable = role !== "viewer";

  const runViewerOp = (op: "add" | "duplicate" | "delete") => {
    const h = viewerRef.current;
    if (!h || !editable) return;
    try {
      const index = typeof h.getActiveSlideIndex === "function" ? h.getActiveSlideIndex() : 0;
      if (op === "add") h.addSlide?.(index);
      else if (op === "duplicate") h.duplicateSlides?.([index]);
      else if (op === "delete") {
        const count = typeof h.getSlideCount === "function" ? h.getSlideCount() : 2;
        if (count > 1) h.deleteSlides?.([index]);
      }
    } catch (err) {
      onError?.(err instanceof Error ? err.message : String(err));
    }
  };

  const openImagePicker = () => {
    if (!editable) return;
    const input = rootRef.current?.querySelector('input[name="image-upload"]') as HTMLInputElement | null;
    if (input) {
      input.click();
    } else {
      onError?.("当前幻灯片视图未提供插入图片入口");
    }
  };

  useEffect(() => {
    let cancelled = false;
    setBytes(null);
    setCollab(null);
    setError(null);
    (async () => {
      try {
        const loaded = await host.loadBytes(assetId);
        if (cancelled) return;
        setBytes(loaded);
        if (localOnly) {
          setCollab(null);
          return;
        }
        const config = await host.collab(assetId);
        if (cancelled) return;
        setCollab(
          buildSlidesCollaboration(config, {
            userName,
            userColor,
            role,
            writeBackDebounceMs,
            onWriteBack: async (next) => {
              await host.saveBytes(assetId, next);
              onSaved?.(next);
            },
          }),
        );
      } catch (err) {
        if (cancelled) return;
        const message = err instanceof Error ? err.message : String(err);
        setError(message);
        onError?.(message);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [assetId, host, localOnly, onError, onSaved, role, userColor, userName, writeBackDebounceMs]);

  const viewerCollab = useMemo(() => (collab ? (collab as unknown as ViewerCollabProp) : undefined), [collab]);

  if (error) {
    return (
      <div className={`cf-slides cf-slides--error${className ? ` ${className}` : ""}`} role="alert">
        幻灯片加载失败：{error}
      </div>
    );
  }
  if (!bytes || collab === undefined) {
    return <div className={`cf-slides cf-slides--loading${className ? ` ${className}` : ""}`}>正在加载幻灯片…</div>;
  }

  return (
    <div className={`cf-slides${className ? ` ${className}` : ""}`} ref={rootRef}>
      {editable ? (
        <div className="cf-slides__toolbar" role="toolbar" aria-label="幻灯片编辑">
          <button className="cf-slides__tool" type="button" onClick={() => runViewerOp("add")} title="在当前页后新增空白页">新增页</button>
          <button className="cf-slides__tool" type="button" onClick={() => runViewerOp("duplicate")} title="复制当前页">复制页</button>
          <button className="cf-slides__tool" type="button" onClick={() => runViewerOp("delete")} title="删除当前页（至少保留一页）">删除页</button>
          <button className="cf-slides__tool" type="button" onClick={openImagePicker} title="在当前页插入图片">插入图片</button>
        </div>
      ) : null}
      <div className="cf-slides__stage">
        <PowerPointViewer
          ref={viewerRef}
          canEdit={editable}
          collaboration={viewerCollab}
          content={bytes}
          fileName={`${assetId}.pptx`}
          {...viewerProps}
        />
      </div>
    </div>
  );
}
