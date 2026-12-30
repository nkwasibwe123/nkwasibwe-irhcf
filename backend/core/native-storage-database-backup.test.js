"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeStorageDatabaseBackup, validateSnapshot } = require("./native-storage-database-backup");

const row = {
  id: "8c2a35c7-3a7a-4c42-8a44-59b2edc8330f",
  user_id: 42,
  display_name: "note.txt",
  content_type: "text/plain",
  logical_bytes: "12",
  stored_bytes: "48",
  sha256: "a".repeat(64),
  encrypted: true,
  key_id: "local-v1",
  storage_key: "ac2a35c7-3a7a-4c42-8a44-59b2edc8330f",
  created_at: "2026-12-30T10:00:00.000Z",
  deleted_at: null
};
const operation = {
  operation_id: "9c2a35c7-3a7a-4c42-8a44-59b2edc8330f",
  user_id: 42,
  object_id: row.id,
  storage_key: "bc2a35c7-3a7a-4c42-8a44-59b2edc8330f",
  operation_type: "upload",
  state: "completed",
  attempts: 1,
  max_attempts: 8,
  lease_owner: null,
  lease_until: null,
  last_error_code: null,
  created_at: "2026-12-30T10:00:00.000Z",
  updated_at: "2026-12-30T10:01:00.000Z"
};

function clientFor({ rows = [row], operations = [operation], objectCount = 0, operationCount = objectCount } = {}) {
  const calls = [];
  let insertCount = 0;
  return {
    calls,
    async query(sql, params) {
      const normalized = String(sql).trim().replace(/\s+/g, " ");
      calls.push({ sql: normalized, params });
      if (normalized.startsWith("SELECT id,user_id")) return { rows };
      if (normalized.startsWith("SELECT operation_id")) return { rows: operations };
      if (normalized.startsWith("SELECT (SELECT COUNT")) {
        return { rows: [{ object_count: String(objectCount), operation_count: String(operationCount) }] };
      }
      if (normalized.startsWith("INSERT INTO")) insertCount += 1;
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push({ released: true }); },
    get insertCount() { return insertCount; }
  };
}

function validSnapshot(rows = [row], operations = [operation]) {
  return {
    format: "NKWASIBWE_IRHCF_STORAGE_METADATA",
    version: 3,
    rowCount: rows.length,
    operationCount: operations.length,
    rows,
    operations
  };
}

test("snapshot captures metadata and durable operations in one repeatable-read transaction", async () => {
  const client = clientFor();
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  const snapshot = await backup.snapshot();
  assert.equal(snapshot.rowCount, 1);
  assert.equal(snapshot.operationCount, 1);
  assert.equal(snapshot.version, 3);
  assert.equal(snapshot.rows[0].id, row.id);
  assert.equal(snapshot.rows[0].storage_key, row.storage_key);
  assert.equal(snapshot.operations[0].operation_id, operation.operation_id);
  assert.equal(snapshot.operations[0].storage_key, operation.storage_key);
  assert.match(client.calls[0].sql, /REPEATABLE READ READ ONLY/);
  assert.equal(client.calls.filter(call => typeof call.sql === "string").at(-1).sql, "COMMIT");
});

test("restore inserts metadata and operation ledger transactionally into empty tables", async () => {
  const client = clientFor({ rows: [], operations: [], objectCount: 0, operationCount: 0 });
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  const result = await backup.restore(validSnapshot());
  assert.deepEqual(result, { restoredRows: 1, restoredOperations: 1 });
  assert.equal(client.insertCount, 2);
  assert.equal(client.calls.filter(call => typeof call.sql === "string").at(-1).sql, "COMMIT");
});

test("restore refuses non-empty metadata or operation tables and rolls back", async () => {
  const client = clientFor({ objectCount: 2, operationCount: 0 });
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  await assert.rejects(backup.restore(validSnapshot()), { code: "N_STORAGE_DB_RESTORE_TARGET_NOT_EMPTY" });
  assert.equal(client.insertCount, 0);
  assert.equal(client.calls.filter(call => typeof call.sql === "string").at(-1).sql, "ROLLBACK");
});

test("restore refuses a non-empty operation ledger even when metadata is empty", async () => {
  const client = clientFor({ objectCount: 0, operationCount: 1 });
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  await assert.rejects(backup.restore(validSnapshot()), { code: "N_STORAGE_DB_RESTORE_TARGET_NOT_EMPTY" });
  assert.equal(client.insertCount, 0);
  assert.equal(client.calls.filter(call => typeof call.sql === "string").at(-1).sql, "ROLLBACK");
});

test("snapshot rolls back if metadata validation fails", async () => {
  const client = clientFor({ rows: [{ ...row, encrypted: false }] });
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  await assert.rejects(backup.snapshot(), { code: "N_STORAGE_DB_BACKUP_INVALID" });
  assert.equal(client.calls.filter(call => typeof call.sql === "string").at(-1).sql, "ROLLBACK");
});


test("legacy version 2 snapshots restore with the logical ID as their physical key", async () => {
  const legacyRow = { ...row };
  delete legacyRow.storage_key;
  const legacy = { ...validSnapshot([legacyRow], []), version: 2 };
  assert.equal(validateSnapshot(legacy), legacy);
  const client = clientFor({ rows: [], operations: [], objectCount: 0, operationCount: 0 });
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  await backup.restore(legacy);
  const insert = client.calls.find(call => call.sql.startsWith("INSERT INTO native_storage_objects"));
  assert.equal(insert.params[8], row.id);
});

test("snapshot validation rejects duplicate object IDs and invalid hashes", () => {
  assert.throws(() => validateSnapshot(validSnapshot([row, row], [])), { code: "N_STORAGE_DB_BACKUP_INVALID" });
  assert.throws(() => validateSnapshot(validSnapshot([{ ...row, sha256: "bad" }], [])),
    { code: "N_STORAGE_DB_BACKUP_INVALID" });
});

test("snapshot validation rejects malformed operation states, IDs, and duplicate operation keys", () => {
  assert.throws(() => validateSnapshot(validSnapshot([row], [{ ...operation, state: "unknown" }])),
    { code: "N_STORAGE_DB_BACKUP_INVALID" });
  assert.throws(() => validateSnapshot(validSnapshot([row], [operation, { ...operation, operation_id: "ac2a35c7-3a7a-4c42-8a44-59b2edc8330f" }])),
    { code: "N_STORAGE_DB_BACKUP_INVALID" });
});

test("snapshot validation rejects malformed creation and deletion timestamps", () => {
  assert.throws(() => validateSnapshot(validSnapshot([{ ...row, created_at: "not-a-date" }])),
    { code: "N_STORAGE_DB_BACKUP_INVALID" });
  assert.throws(() => validateSnapshot(validSnapshot([{ ...row, deleted_at: "not-a-date" }])),
    { code: "N_STORAGE_DB_BACKUP_INVALID" });
});
