import { useCallback, useState } from "react";

import type { CreateHost, CreateNodeKind } from "@coffer-ui/core";

export interface InlineCreateState {
  /** Node being renamed inline right after creation. */
  readonly nodeId: string | null;
  readonly title: string;
}

/**
 * Windows/Feishu-style create: create immediately with server default title,
 * then rename inline in the tree. Enter/blur commit, Escape cancels (keeps
 * the default title).
 */
export function useInlineCreate(host: CreateHost) {
  const [state, setState] = useState<InlineCreateState>({ nodeId: null, title: "" });

  const create = useCallback(
    async (kind: CreateNodeKind, parentId?: string | null) => {
      const created = await host.createNode(kind, { parentId: parentId ?? null });
      setState({ nodeId: created.id, title: created.defaultTitle });
      return created;
    },
    [host],
  );

  const beginRename = useCallback((nodeId: string, currentTitle: string) => {
    setState({ nodeId, title: currentTitle });
  }, []);

  const change = useCallback((title: string) => setState((s) => ({ ...s, title })), []);

  const commit = useCallback(async () => {
    let result: { id: string; title: string } | null = null;
    setState((s) => {
      result = s.nodeId ? { id: s.nodeId, title: s.title.trim() } : null;
      return { nodeId: null, title: "" };
    });
    const pending = result as { id: string; title: string } | null;
    if (pending && pending.title) await host.renameNode(pending.id, pending.title);
  }, [host]);

  const cancel = useCallback(() => setState({ nodeId: null, title: "" }), []);

  return { state, create, beginRename, change, commit, cancel };
}
