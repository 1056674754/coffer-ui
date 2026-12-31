import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { applyLiveEvent, connectBitableLive, type BitableClient } from "./client";
import type { BitableField, BitableRecord, PresenceMessage } from "./types";

export interface BitableGridProps {
  readonly client: BitableClient;
  readonly tableId: string;
  readonly userName?: string;
  /** Enables realtime updates via /ws/bitable/:tableId. */
  readonly live?: { readonly wsUrl: string; readonly token?: string };
  readonly pageSize?: number;
  /** 只读态：隐藏增删/编辑入口且不建立 live 连接（归档项目、文档只读模式等）。 */
  readonly readOnly?: boolean;
  readonly className?: string;
  /** Online presence callback: other users' names + total (including local). */
  readonly onPresenceChange?: (names: string[], total: number) => void;
}

type Editing = { recordId: number; fieldId: string; text: string };

function formatCell(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return JSON.stringify(value);
}

function parseCell(field: BitableField, text: string): unknown {
  if (text === "") return null;
  switch (field.type) {
    case "number":
    case "currency":
    case "percent":
    case "rating":
    case "progress": {
      const n = Number(text);
      return Number.isFinite(n) ? n : text;
    }
    case "checkbox":
      return text === "true" || text === "1";
    default:
      return text;
  }
}

/**
 * Minimal editable grid for a bitable table: fields + keyset-paginated records
 * + live record events + optimistic-concurrency cell edits.
 */
export function BitableGrid(props: BitableGridProps) {
  const { client, tableId, userName, live, pageSize = 50, readOnly = false, className, onPresenceChange } = props;
  const [fields, setFields] = useState<BitableField[]>([]);
  const [records, setRecords] = useState<BitableRecord[]>([]);
  const [cursor, setCursor] = useState<number | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);
  const [online, setOnline] = useState<PresenceMessage[]>([]);
  const editingRef = useRef<Editing | null>(null);
  editingRef.current = editing;

  const loadFirstPage = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const [meta, page] = await Promise.all([
        client.getTable(tableId),
        client.queryRecords(tableId, { limit: pageSize, includeTotal: true }),
      ]);
      setFields(meta.fields);
      setRecords(page.records);
      setCursor(page.next_cursor);
      setTotal(page.total);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [client, pageSize, tableId]);

  useEffect(() => {
    void loadFirstPage();
  }, [loadFirstPage]);

  const hadOpenedRef = useRef(false);
  const liveWsUrl = live?.wsUrl;
  const liveToken = live?.token;
  useEffect(() => {
    if (!liveWsUrl || readOnly) return;
    let conn: ReturnType<typeof connectBitableLive> | null = null;
    conn = connectBitableLive({
      wsUrl: `${liveWsUrl.replace(/\/+$/, "")}/${encodeURIComponent(tableId)}`,
      tableId,
      token: liveToken,
      onStatus: (status) => {
        if (status === "open") {
          // 断线重连后重新拉取一次，补齐断线期间错过的 event。
          if (hadOpenedRef.current) void loadFirstPage();
          hadOpenedRef.current = true;
          if (userName) conn?.sendPresence({ userName });
        }
      },
      onEvent: (event) => {
        if (event.kind === "presence.join") {
          // 服务端把 join/leave 也包在 event 里广播；已有成员收到新成员加入后回播 presence，
          // 后加入者才会立即拿到完整在线名单。
          if (userName) conn?.sendPresence({ userName });
          return;
        }
        if (event.kind === "presence.leave") {
          const cid = (event.payload as { clientId?: string } | undefined)?.clientId;
          if (cid) setOnline((prev) => prev.filter((x) => x.clientId !== cid));
          return;
        }
        if (event.kind.startsWith("record.")) setRecords((prev) => applyLiveEvent(prev, event));
        else if (event.kind.startsWith("field.")) void loadFirstPage();
      },
      onPresence: (p) => {
        if (p.type === "presence.leave") setOnline((prev) => prev.filter((x) => x.clientId !== p.clientId));
        else if (p.type === "presence.join") {
          // 服务端只播报 join 的 clientId，不保留历史成员；已有成员收到新成员加入后主动回播自己的 presence，
          // 让后加入者立即看到完整在线名单。
          if (userName) conn?.sendPresence({ userName });
          if (!p.userName) return;
          setOnline((prev) => {
            const rest = prev.filter((x) => x.clientId !== p.clientId);
            return [...rest, p];
          });
        } else {
          setOnline((prev) => {
            const rest = prev.filter((x) => x.clientId !== p.clientId);
            return [...rest, p];
          });
        }
      },
    });
    return () => conn?.close();
  }, [liveToken, liveWsUrl, loadFirstPage, readOnly, tableId, userName]);

  useEffect(() => {
    if (readOnly) setEditing(null);
  }, [readOnly]);

  const presenceKeyRef = useRef("");
  useEffect(() => {
    if (!onPresenceChange) return;
    const names = Array.from(new Set(online.map((x) => x.userName || "").filter((n) => n && n !== userName)));
    const key = `${online.length}|${names.join("\u0001")}`;
    if (presenceKeyRef.current === key) return;
    presenceKeyRef.current = key;
    onPresenceChange(names, Math.max(1, online.length));
  }, [online, onPresenceChange, userName]);

  const loadMore = useCallback(async () => {
    if (cursor === null) return;
    try {
      const page = await client.queryRecords(tableId, { limit: pageSize, afterId: cursor });
      setRecords((prev) => {
        const seen = new Set(prev.map((r) => r.id));
        return [...prev, ...page.records.filter((r) => !seen.has(r.id))];
      });
      setCursor(page.next_cursor);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [client, cursor, pageSize, tableId]);

  const addRow = useCallback(async () => {
    if (readOnly) return;
    try {
      const { record } = await client.createRecord(tableId, {}, userName);
      setRecords((prev) => (prev.some((r) => r.id === record.id) ? prev : [...prev, record]));
      if (total !== null) setTotal(total + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [client, readOnly, tableId, total, userName]);

  const commitEdit = useCallback(async () => {
    const current = editingRef.current;
    setEditing(null);
    if (!current || readOnly) return;
    const record = records.find((r) => r.id === current.recordId);
    const field = fields.find((f) => f.id === current.fieldId);
    if (!record || !field) return;
    const nextValues = { ...record.values, [field.id]: parseCell(field, current.text) };
    try {
      const { record: updated } = await client.updateRecord(record.id, nextValues, record.version, userName);
      setRecords((prev) => prev.map((r) => (r.id === updated.id ? updated : r)));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
      void loadFirstPage();
    }
  }, [client, fields, loadFirstPage, readOnly, records, userName]);

  const deleteRow = useCallback(
    async (id: number) => {
      if (readOnly) return;
      try {
        await client.deleteRecord(id);
        setRecords((prev) => prev.filter((r) => r.id !== id));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [client, readOnly],
  );

  const headerFields = useMemo(() => fields, [fields]);

  if (loading && fields.length === 0) {
    return <div className={`cf-bitable cf-bitable--loading${className ? ` ${className}` : ""}`}>正在加载多维表格…</div>;
  }

  return (
    <div className={`cf-bitable${className ? ` ${className}` : ""}`}>
      <div className="cf-bitable__bar">
        <span className="cf-bitable__meta">
          {records.length} / {total ?? "…"} 行 · {fields.length} 列{readOnly ? " · 只读" : ""}
        </span>
        {online.length > 0 && (
          <span className="cf-bitable__online" title="在线成员">
            {online.length} 人在线
          </span>
        )}
        {!readOnly && (
          <button className="cf-bitable__btn" onClick={() => void addRow()} type="button">
            ＋ 添加记录
          </button>
        )}
      </div>
      {error && (
        <div className="cf-bitable__error" role="alert">
          {error}
        </div>
      )}
      <div className="cf-bitable__scroll">
        <table className="cf-bitable__grid">
          <thead>
            <tr>
              {headerFields.map((f) => (
                <th key={f.id} title={f.type}>
                  <span className="cf-bitable__field-name">{f.name}</span>
                  <span className="cf-bitable__field-type">{f.type}</span>
                </th>
              ))}
              {!readOnly && <th className="cf-bitable__actions-col" />}
            </tr>
          </thead>
          <tbody>
            {records.map((rec) => (
              <tr key={rec.id} data-version={rec.version}>
                {headerFields.map((f) => {
                  const isEditing = editing?.recordId === rec.id && editing.fieldId === f.id;
                  const text = formatCell(rec.values?.[f.id]);
                  return (
                    <td
                      className="cf-bitable__cell"
                      key={f.id}
                      onDoubleClick={() => { if (!readOnly) setEditing({ recordId: rec.id, fieldId: f.id, text }); }}
                    >
                      {isEditing ? (
                        <input
                          autoFocus
                          className="cf-bitable__editor"
                          onBlur={() => void commitEdit()}
                          onChange={(e) => setEditing({ recordId: rec.id, fieldId: f.id, text: e.target.value })}
                          onKeyDown={(e) => {
                            if (e.key === "Enter") void commitEdit();
                            if (e.key === "Escape") setEditing(null);
                          }}
                          value={editing.text}
                        />
                      ) : (
                        text
                      )}
                    </td>
                  );
                })}
                {!readOnly && (
                  <td className="cf-bitable__actions-col">
                    <button
                      aria-label="删除记录"
                      className="cf-bitable__del"
                      onClick={() => void deleteRow(rec.id)}
                      title="删除记录"
                      type="button"
                    >
                      ×
                    </button>
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {cursor !== null && (
        <button className="cf-bitable__more" onClick={() => void loadMore()} type="button">
          加载更多（窗口游标 {cursor}）
        </button>
      )}
    </div>
  );
}
