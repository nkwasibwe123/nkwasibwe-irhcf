"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeStorageDatabaseBackup, validateSnapshot } = require("./native-storage-database-backup");

const operation = {\n  operation_id: "9c2a35c7-3a7a-4c42-8a44-59b2edc8330f",\n  user_id: 42,\n  object_id: "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f",\n  operation_type: "upload",\n  state: "completed",\n  attempts: 1,\n  max_attempts: 8,\n  lease_owner: null,\n  lease_until: null,\n  last_error_code: null,\n  created_at: "2026-12-30T10:00:00.000Z",\n  updated_at: "2026-12-30T10:01:00.000Z"\n};\n\nconst row = {
  id: "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f",
  user_id: 42,
  display_name: "note.txt",
  content_type: "text/plain",
  logical_bytes: "12",
  stored_bytes: "48",
  sha256: "a".repeat(64),
  encrypted: true,
  key_id: "local-v1",
  created_at: "2026-12-30T10:00:00.000Z",
  deleted_at: null
};

function clientFor({ rows = [row], operations = [operation], existing = 0, failAt = null } = {}) {
  const calls = [];
  let insertCount = 0;
  return {
    calls,
    async query(sql, params) {
      const normalized = String(sql).trim().replace(/\s+/g, " ");
      calls.push({ sql: normalized, params });
      if (failAt && normalized.startsWith(failAt)) throw new Error("injected database failure");
      if (normalized.startsWith("SELECT id,user_id")) return { rows };
      if (normalized.startsWith("SELECT COUNT")) return { rows: [{ count: String(existing) }] };
      if (normalized.startsWith("INSERT INTO")) insertCount += 1;
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push({ released: true }); },
    get insertCount() { return insertCount; }
  };
}

test("snapshot uses a repeatable-read read-only transaction", async () => {
  const client = clientFor();
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  const snapshot = await backup.snapshot();
  assert.equal(snapshot.rowCount, 1);\n  assert.equal(snapshot.operationCount, 1);\n  assert.equal(snapshot.operations[0].operation_id, operation.operation_id);
  assert.equal(snapshot.rows[0].id, row.id);
  assert.match(client.calls[0].sql, /REPEATABLE READ READ ONLY/);
  assert.equal(client.calls.at(-1).sql, "COMMIT");
});

test("restore inserts validated metadata transactionally into an empty table", async () => {
  const client = clientFor({ rows: [], operations: [], existing: 0 });
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  const result = await backup.restore({
    format: "NKWASIBWE_IRHCF_STORAGE_METADATA",
    version: 1,
    rowCount: 1,
    rows: [row]
  });
  assert.deepEqual(result, { restoredRows: 1 });
  assert.equal(client.insertCount, 1);
  assert.equal(client.calls.at(-1).sql, "COMMIT");
});

test("restore refuses a non-empty table and rolls back", async () => {
  const client = clientFor({ existing: 2 });
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  await assert.rejects(backup.restore({
    format: "NKWASIBWE_IRHCF_STORAGE_METADATA",
    version: 1,
    rowCount: 1,
    rows: [row]
  }), { code: "N_STORAGE_DB_RESTORE_TARGET_NOT_EMPTY" });
  assert.equal(client.insertCount, 0);
  assert.equal(client.calls.at(-1).sql, "ROLLBACK");
});

test("snapshot rolls back if metadata validation fails", async () => {
  const client = clientFor({ rows: [{ ...row, encrypted: false }] });
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  await assert.rejects(backup.snapshot(), { code: "N_STORAGE_DB_BACKUP_INVALID" });
  assert.equal(client.calls.at(-1).sql, "ROLLBACK");
});

test("snapshot validation rejects duplicate IDs and invalid hashes", () => {
  const base = {
    format: "NKWASIBWE_IRHCF_STORAGE_METADATA",
    version: 1,
    rowCount: 2,
    rows: [row, row]
  };
  assert.throws(() => validateSnapshot(base), { code: "N_STORAGE_DB_BACKUP_INVALID" });
  assert.throws(() => validateSnapshot({
    ...base, rowCount: 1, rows: [{ ...row, sha256: "bad" }]
  }), { code: "N_STORAGE_DB_BACKUP_INVALID" });
});


test("snapshot validation rejects malformed creation and deletion timestamps", () => {
  const base = { format: "NKWASIBWE_IRHCF_STORAGE_METADATA", version: 2, rowCount: 1, operationCount: 1, rows: [row], operations: [operation] };
  assert.throws(() => validateSnapshot({ ...base, rows: [{ ...row, created_at: "not-a-date" }] }),
    { code: "N_STORAGE_DB_BACKUP_INVALID" });
  assert.throws(() => validateSnapshot({ ...base, rows: [{ ...row, deleted_at: "not-a-date" }] }),
    { code: "N_STORAGE_DB_BACKUP_INVALID" });
});
