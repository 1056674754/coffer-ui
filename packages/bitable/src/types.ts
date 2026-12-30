/** 28 bitable field types — mirrors crates/bitable/src/model.rs FIELD_TYPES. */
export const FIELD_TYPES = [
  "text", "long_text", "number", "currency", "percent", "single_select", "multi_select",
  "date", "datetime", "checkbox", "user", "phone", "email", "url", "attachment", "link",
  "lookup", "formula", "rollup", "created_time", "updated_time", "created_by", "updated_by",
  "auto_number", "rating", "progress", "location", "json",
] as const;

export type FieldType = (typeof FIELD_TYPES)[number];

export interface BitableTable {
  id: string;
  name: string;
  created_at: number;
  updated_at: number;
}

export interface BitableField {
  id: string;
  table_id: string;
  name: string;
  type: string;
  options: Record<string, unknown>;
  order_index: number;
}

export interface BitableRecord {
  id: number;
  table_id: string;
  values: Record<string, unknown>;
  version: number;
  created_by?: string | null;
  updated_by?: string | null;
  created_at: number;
  updated_at: number;
}

export interface BitableView {
  id: string;
  table_id: string;
  name: string;
  type: "grid" | "kanban" | "calendar" | "gantt" | "form" | string;
  config: Record<string, unknown>;
  order_index: number;
}

export interface QueryResult {
  records: BitableRecord[];
  next_cursor: number | null;
  total: number | null;
}

export interface QuerySpec {
  viewId?: string;
  filter?: {
    conjunction?: "and" | "or";
    conditions: { fieldId: string; op: string; value?: unknown }[];
  };
  sort?: { fieldId: string; direction?: "asc" | "desc" }[];
  limit?: number;
  afterId?: number;
  offset?: number;
  projection?: string[];
  includeTotal?: boolean;
}

export interface LiveEvent {
  type: "event";
  tableId: string;
  kind: string;
  payload: Record<string, unknown>;
  ts: number;
}

export interface PresenceMessage {
  type: "presence" | "presence.join" | "presence.leave";
  tableId: string;
  clientId: string;
  row?: number;
  col?: number;
  userName?: string;
}
