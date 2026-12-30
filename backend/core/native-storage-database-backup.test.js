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

const rotationJob = {
  job_id: "dc2a35c7-3a7a-4c42-8a44-59b2edc8330f",
  user_id: 42,
  source_key_id: "old-v1",
  target_key_id: "new-v2",
  state: "queued",
  cursor_created_at: "2026-12-30T10:00:00.000Z",
  cursor_object_id: "ec2a35c7-3a7a-4c42-8a44-59b2edc8330f",
  scanned: 2,
  rotated: 2,
  failed: 0,
  attempts: 1,
  max_attempts: 20,
  lease_owner: null,
  lease_until: null,
  last_error_code: null,
  created_at: "2026-12-30T09:00:00.000Z",
  updated_at: "2026-12-30T10:00:00.000Z",
  completed_at: null
};

function clientFor({ rows = [row], operations = [operation], rotationJobs = [rotationJob], objectCount = 0, operationCount = objectCount, rotationJobCount = 0 } = {}) {
  const calls = [];
  let insertCount = 0;
  return {
    calls,
    async query(sql, params) {
      const normalized = String(sql).trim().replace(/\s+/g, " ");
      calls.push({ sql: normalized, params });
      if (normalized.startsWith("SELECT id,user_id")) return { rows };
      if (normalized.startsWith("SELECT operation_id")) return { rows: operations };
      if (normalized.startsWith("SELECT job_id,user_id,source_key_id")) return { rows: rotationJobs };
      if (normalized.startsWith("SELECT (SELECT COUNT")) {
        return { rows: [{ object_count: String(objectCount), operation_count: String(operationCount), rotation_job_count: String(rotationJobCount) }] };
      }
      if (normalized.startsWith("INSERT INTO")) insertCount += 1;
      return { rows: [], rowCount: 1 };
    },
    release() { calls.push({ released: true }); },
    get insertCount() { return insertCount; }
  };
}

function validSnapshot(rows = [row], operations = [operation], rotationJobs = [rotationJob]) {
  return {
    format: "NKWASIBWE_IRHCF_STORAGE_METADATA",
    version: 4,
    rowCount: rows.length,
    operationCount: operations.length,
    rotationJobCount: rotationJobs.length,
    rows,
    operations,
    rotationJobs
  };
}

test("snapshot captures metadata and durable operations in one repeatable-read transaction", async () => {
  const client = clientFor();
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  const snapshot = await backup.snapshot();
  assert.equal(snapshot.rowCount, 1);
  assert.equal(snapshot.operationCount, 1);
  assert.equal(snapshot.rotationJobCount, 1);
  assert.equal(snapshot.version, 4);
  assert.equal(snapshot.rows[0].id, row.id);
  assert.equal(snapshot.rows[0].storage_key, row.storage_key);
  assert.equal(snapshot.operations[0].operation_id, operation.operation_id);
  assert.equal(snapshot.operations[0].storage_key, operation.storage_key);
  assert.equal(snapshot.rotationJobs[0].job_id, rotationJob.job_id);
  assert.equal(snapshot.rotationJobs[0].cursor_object_id, rotationJob.cursor_object_id);
  assert.match(client.calls[0].sql, /REPEATABLE READ READ ONLY/);
  assert.equal(client.calls.filter(call => typeof call.sql === "string").at(-1).sql, "COMMIT");
});

test("restore inserts metadata and operation ledger transactionally into empty tables", async () => {
  const client = clientFor({ rows: [], operations: [], objectCount: 0, operationCount: 0 });
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  const result = await backup.restore(validSnapshot());
  assert.deepEqual(result, { restoredRows: 1, restoredOperations: 1, restoredRotationJobs: 1 });
  assert.equal(client.insertCount, 3);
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
  const legacy = { ...validSnapshot([legacyRow], [], []), version: 2 };
  delete legacy.rotationJobs;
  delete legacy.rotationJobCount;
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


test("restore resumes running key rotation jobs from their durable cursor without stale leases", async () => {
  const runningJob = { ...rotationJob, state: "running", lease_owner: "old-worker", lease_until: "2026-12-31T10:00:00.000Z" };
  const client = clientFor({ rows: [], operations: [], rotationJobs: [], objectCount: 0, operationCount: 0, rotationJobCount: 0 });
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  await backup.restore(validSnapshot([row], [operation], [runningJob]));
  const insert = client.calls.find(call => call.sql.startsWith("INSERT INTO native_storage_key_rotation_jobs"));
  assert.equal(insert.params[4], "queued");
  assert.equal(insert.params[5], runningJob.cursor_created_at);
  assert.equal(insert.params[6], runningJob.cursor_object_id);
  assert.equal(insert.params[12], null);
  assert.equal(insert.params[13], runningJob.created_at);
});

test("snapshot validation rejects invalid or duplicate key rotation jobs", () => {
  assert.throws(() => validateSnapshot(validSnapshot([row], [operation], [{ ...rotationJob, target_key_id: "old-v1" }])),
    { code: "N_STORAGE_DB_BACKUP_INVALID" });
  assert.throws(() => validateSnapshot(validSnapshot([row], [operation], [rotationJob, rotationJob])),
    { code: "N_STORAGE_DB_BACKUP_INVALID" });
});

test("restore clears stale operation leases so recovery can safely reclaim in-flight work", async () => {
  const leasedOperation = {
    ...operation,
    state: "active",
    lease_owner: "source-worker:old-token",
    lease_until: "2026-12-31T10:00:00.000Z"
  };
  const client = clientFor({ rows: [], operations: [], rotationJobs: [], objectCount: 0, operationCount: 0, rotationJobCount: 0 });
  const backup = createNativeStorageDatabaseBackup({ pool: { connect: async () => client } });
  await backup.restore(validSnapshot([row], [leasedOperation], []));
  const insert = client.calls.find(call => call.sql.startsWith("INSERT INTO native_storage_operations"));
  assert.equal(insert.params[5], "active");
  assert.equal(insert.params[8], null);
  assert.equal(insert.params[9], null);
});

test("snapshot validation rejects duplicate physical storage keys for the same user", () => {
  const second = {
    ...row,
    id: "fc2a35c7-3a7a-4c42-8a44-59b2edc8330f",
    display_name: "another.txt"
  };
  assert.throws(() => validateSnapshot(validSnapshot([row, second], [], [])), {
    code: "N_STORAGE_DB_BACKUP_INVALID"
  });
});
