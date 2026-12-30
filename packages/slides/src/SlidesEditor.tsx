import React, { useEffect, useMemo, useState } from "react";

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
  const { host, assetId, userName, userColor, role, writeBackDebounceMs, className, onSaved, onError, viewerProps } = props;
  const [bytes, setBytes] = useState<Uint8Array | null>(null);
  const [collab, setCollab] = useState<SlidesViewerCollaboration | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    setBytes(null);
    setCollab(null);
    setError(null);
    (async () => {
      try {
        const [loaded, config] = await Promise.all([host.loadBytes(assetId), host.collab(assetId)]);
        if (cancelled) return;
        setBytes(loaded);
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
  }, [assetId, host, onError, onSaved, role, userColor, userName, writeBackDebounceMs]);

  const viewerCollab = useMemo(() => collab as unknown as ViewerCollabProp, [collab]);

  if (error) {
    return (
      <div className={`cf-slides cf-slides--error${className ? ` ${className}` : ""}`} role="alert">
        幻灯片加载失败：{error}
      </div>
    );
  }
  if (!bytes || !collab) {
    return <div className={`cf-slides cf-slides--loading${className ? ` ${className}` : ""}`}>正在加载幻灯片…</div>;
  }

  return (
    <div className={`cf-slides${className ? ` ${className}` : ""}`}>
      <PowerPointViewer
        canEdit={role !== "viewer"}
        collaboration={viewerCollab}
        content={bytes}
        fileName={`${assetId}.pptx`}
        {...viewerProps}
      />
    </div>
  );
}
