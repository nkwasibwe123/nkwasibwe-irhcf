"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const {
  ensureNativeStorageOperationsSchema,
  createNativeStorageOperationsRepository
} = require("./native-storage-operations");
const {
  ensureNativeStorageMetadataSchema,
  createNativeStorageMetadataRepository
} = require("./native-storage-metadata");

const connectionString = process.env.N_STORAGE_TEST_DATABASE_URL || "";

async function withDatabase(t, run) {
  const admin = new Pool({ connectionString, max: 2 });
  const schema = "n_storage_test_" + crypto.randomBytes(8).toString("hex");
  await admin.query(`CREATE SCHEMA "${schema}"`);
  const pool = new Pool({
    connectionString,
    max: 6,
    options: `-c search_path=${schema}`
  });
  t.after(async () => {
    await pool.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  });
  await pool.query("CREATE TABLE users (id SERIAL PRIMARY KEY)");
  const user = await pool.query("INSERT INTO users DEFAULT VALUES RETURNING id");
  await ensureNativeStorageOperationsSchema(pool);
  await ensureNativeStorageMetadataSchema(pool);
  await run({ pool, userId: user.rows[0].id });
}

test("PostgreSQL integration: concurrent workers claim each operation exactly once and stale leases are fenced",
  { skip: !connectionString }, async t => {
    await withDatabase(t, async ({ pool, userId }) => {
      const repo = createNativeStorageOperationsRepository(pool);
      const operationId = crypto.randomUUID();
      const objectId = crypto.randomUUID();
      await repo.create({ operationId, objectId, userId, operationType: "upload" });

      const [first, second] = await Promise.all([
        repo.claim({ workerId: "worker-a", limit: 1, leaseMs: 60000 }),
        repo.claim({ workerId: "worker-b", limit: 1, leaseMs: 60000 })
      ]);
      assert.equal(first.length + second.length, 1);
      const owner = first[0]?.lease_owner || second[0]?.lease_owner;
      const staleOwner = owner === "worker-a" ? "worker-b" : "worker-a";

      await pool.query(
        "UPDATE native_storage_operations SET lease_until=NOW()-INTERVAL '1 second' WHERE operation_id=$1",
        [operationId]
      );
      assert.equal(await repo.transition(operationId, ["pending"], "active", owner), null);

      const reclaimed = await repo.claim({ workerId: staleOwner, limit: 1, leaseMs: 60000 });
      assert.equal(reclaimed.length, 1);
      assert.equal(reclaimed[0].lease_owner, staleOwner);
      assert.equal(await repo.transition(operationId, ["pending"], "active", owner), null);
      const completed = await repo.transition(operationId, ["pending"], "active", staleOwner);
      assert.equal(completed.state, "active");
    });
  });

test("PostgreSQL integration: per-account advisory lock prevents concurrent quota oversubscription",
  { skip: !connectionString }, async t => {
    await withDatabase(t, async ({ pool, userId }) => {
      const metadata = createNativeStorageMetadataRepository(pool, {
        userQuotaBytes: 100,
        maxFilesPerUser: 10
      });
      const input = () => ({
        userId,
        id: crypto.randomUUID(),
        name: "quota-test.bin",
        logicalBytes: 60,
        storedBytes: 60,
        sha256: crypto.createHash("sha256").update(crypto.randomUUID()).digest("hex"),
        keyId: "test-v1"
      });
      const results = await Promise.allSettled([metadata.create(input()), metadata.create(input())]);
      assert.equal(results.filter(item => item.status === "fulfilled").length, 1);
      assert.equal(results.filter(item => item.status === "rejected" &&
        item.reason.code === "N_STORAGE_QUOTA_EXCEEDED").length, 1);
      const usage = await metadata.usage(userId);
      assert.equal(usage.fileCount, 1);
      assert.equal(usage.storedBytes, 60);
    });
  });
