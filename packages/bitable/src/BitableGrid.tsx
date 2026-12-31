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
  const { client, tableId, userName, live, pageSize = 50, className, onPresenceChange } = props;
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

  useEffect(() => {
    if (!live) return;
    let conn: ReturnType<typeof connectBitableLive> | null = null;
    conn = connectBitableLive({
      wsUrl: `${live.wsUrl.replace(/\/+$/, "")}/${encodeURIComponent(tableId)}`,
      tableId,
      token: live.token,
      onStatus: (status) => {
        if (status === "open" && userName) conn?.sendPresence({ userName });
      },
      onEvent: (event) => {
        if (event.kind.startsWith("record.")) setRecords((prev) => applyLiveEvent(prev, event));
        else if (event.kind.startsWith("field.")) void loadFirstPage();
      },
      onPresence: (p) => {
        if (p.type === "presence.leave") setOnline((prev) => prev.filter((x) => x.clientId !== p.clientId));
        else if (p.type === "presence.join") {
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
  }, [live, loadFirstPage, tableId, userName]);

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
    try {
      const { record } = await client.createRecord(tableId, {}, userName);
      setRecords((prev) => (prev.some((r) => r.id === record.id) ? prev : [...prev, record]));
      if (total !== null) setTotal(total + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [client, tableId, total, userName]);

  const commitEdit = useCallback(async () => {
    const current = editingRef.current;
    setEditing(null);
    if (!current) return;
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
  }, [client, fields, loadFirstPage, records, userName]);

  const deleteRow = useCallback(
    async (id: number) => {
      try {
        await client.deleteRecord(id);
        setRecords((prev) => prev.filter((r) => r.id !== id));
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
      }
    },
    [client],
  );

  const headerFields = useMemo(() => fields, [fields]);

  if (loading && fields.length === 0) {
    return <div className={`cf-bitable cf-bitable--loading${className ? ` ${className}` : ""}`}>正在加载多维表格…</div>;
  }

  return (
    <div className={`cf-bitable${className ? ` ${className}` : ""}`}>
      <div className="cf-bitable__bar">
        <span className="cf-bitable__meta">
          {records.length} / {total ?? "…"} 行 · {fields.length} 列
        </span>
        {online.length > 0 && (
          <span className="cf-bitable__online" title="在线成员">
            {online.length} 人在线
          </span>
        )}
        <button className="cf-bitable__btn" onClick={() => void addRow()} type="button">
          ＋ 添加记录
        </button>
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
              <th className="cf-bitable__actions-col" />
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
                      onDoubleClick={() => setEditing({ recordId: rec.id, fieldId: f.id, text })}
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
