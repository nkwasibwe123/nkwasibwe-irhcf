"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { Pool } = require("pg");
const { createNInternetPostgresQueue } = require("./n-internet-postgres-queue");

const connectionString = process.env.N_INTERNET_TEST_DATABASE_URL;

test("real PostgreSQL queue enforces idempotency, concurrent claims, and lease fencing", {
  skip: !connectionString ? "N_INTERNET_TEST_DATABASE_URL is not configured" : false
}, async () => {
  const pool = new Pool({ connectionString, max: 8, connectionTimeoutMillis: 5000 });
  const ownerId = "integration-" + require("node:crypto").randomUUID();
  const queueA = createNInternetPostgresQueue(pool, { ownerId, leaseMs: 5000, maxAttempts: 3 });
  const queueB = createNInternetPostgresQueue(pool, { ownerId, leaseMs: 5000, maxAttempts: 3 });

  try {
    await queueA.initialize();

    const first = await queueA.enqueue({
      idempotencyKey: "integration:first:0001",
      type: "sync.push",
      payload: { sequence: 1 }
    });
    const duplicate = await queueB.enqueue({
      idempotencyKey: "integration:first:0001",
      type: "sync.push",
      payload: { sequence: 1 }
    });
    assert.equal(duplicate.id, first.id);
    assert.equal(duplicate.duplicate, true);

    await assert.rejects(
      () => queueB.enqueue({
        idempotencyKey: "integration:first:0001",
        type: "sync.push",
        payload: { sequence: 2 }
      }),
      { code: "N_INTERNET_IDEMPOTENCY_CONFLICT" }
    );

    const second = await queueA.enqueue({
      idempotencyKey: "integration:second:0002",
      type: "sync.push",
      payload: { sequence: 2 }
    });

    const concurrentClaims = await Promise.all([queueA.claim(1), queueB.claim(1)]);
    const claimed = concurrentClaims.flat();
    assert.equal(claimed.length, 2);
    assert.deepEqual(new Set(claimed.map(item => item.id)), new Set([first.id, second.id]));

    const firstLease = claimed.find(item => item.id === first.id);
    assert.ok(firstLease);
    assert.equal(await queueA.acknowledge(first.id, "invalid-fencing-token"), false);
    assert.equal(await queueA.acknowledge(first.id, firstLease.leaseToken), true);

    const secondLease = claimed.find(item => item.id === second.id);
    assert.ok(secondLease);
    await pool.query(
      "UPDATE n_internet_sync_queue SET lease_until=NOW()-INTERVAL '1 second' WHERE item_id=$1 AND owner_id=$2",
      [second.id, ownerId]
    );
    assert.equal(await queueB.acknowledge(second.id, secondLease.leaseToken), false);

    const reclaimed = (await queueA.claim(1))[0];
    assert.ok(reclaimed);
    assert.equal(reclaimed.id, second.id);
    assert.notEqual(reclaimed.leaseToken, secondLease.leaseToken);
    assert.equal(await queueA.acknowledge(second.id, secondLease.leaseToken), false);
    assert.equal(await queueB.acknowledge(second.id, reclaimed.leaseToken), true);

    const status = await queueA.status();
    assert.equal(status.counts.done, 2);
    assert.equal(status.persistent, "postgresql");
    assert.equal(status.multiProcessSafe, true);
  } finally {
    await pool.query("DELETE FROM n_internet_sync_queue WHERE owner_id=$1", [ownerId]).catch(() => {});
    await pool.end();
  }
});
