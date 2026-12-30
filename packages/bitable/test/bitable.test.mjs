import assert from "node:assert/strict";
import { test } from "node:test";

import { BitableApiError, BitableClient, applyLiveEvent } from "../dist/client.js";
import { FIELD_TYPES } from "../dist/types.js";

test("field types parity: 28 types", () => {
  assert.equal(FIELD_TYPES.length, 28);
});

test("client builds REST calls and surfaces 409 version conflict detail", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url, method: init.method, body: init.body ? JSON.parse(init.body) : undefined });
    if (url.endsWith("/records/7")) {
      return new Response(JSON.stringify({ error: "version mismatch", code: "version_conflict", detail: { current: { id: 7, version: 2 } } }), { status: 409, headers: { "content-type": "application/json" } });
    }
    return new Response(JSON.stringify({ record: { id: 7, version: 2 } }), { status: 200, headers: { "content-type": "application/json" } });
  };
  const client = new BitableClient({ baseUrl: "http://localhost:8080/", token: "tok", fetchImpl });
  await client.createRecord("tbl_1", { fld_1: "hi" }, "宋");
  assert.equal(calls[0].url, "http://localhost:8080/api/bitable/tables/tbl_1/records");
  assert.equal(calls[0].body.author, "宋");

  await assert.rejects(
    () => client.updateRecord(7, { fld_1: "x" }, 1, "宋"),
    (err) => err instanceof BitableApiError && err.status === 409 && err.code === "version_conflict" && err.detail.current.version === 2,
  );
  assert.equal(calls[1].method, "PATCH");
  assert.equal(calls[1].body.version, 1);
});

test("applyLiveEvent upserts created/updated and removes deleted records", () => {
  const base = [{ id: 1, value: "a" }];
  const created = applyLiveEvent(base, { kind: "record.created", payload: { record: { id: 2, value: "b" } } });
  assert.deepEqual(created.map((r) => r.id), [1, 2]);
  const updated = applyLiveEvent(created, { kind: "record.updated", payload: { record: { id: 1, value: "a2" } } });
  assert.equal(updated[0].value, "a2");
  const deleted = applyLiveEvent(updated, { kind: "record.deleted", payload: { recordId: 2 } });
  assert.deepEqual(deleted.map((r) => r.id), [1]);
});
