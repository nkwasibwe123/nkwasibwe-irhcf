"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetProviderMeterReplayStore } = require("./n-internet-provider-meter-replay-store");

function fakePool(returnRows = [{ provider_id: "example-uplink" }]) {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("INSERT INTO n_internet_provider_meter_claims")) {
        return { rows: returnRows };
      }
      return { rows: [] };
    }
  };
}

test("provider meter replay store creates a durable unique claim table and atomically claims a snapshot", async () => {
  const pool = fakePool();
  const store = createNInternetProviderMeterReplayStore(pool);
  const input = {
    providerId: "example-uplink",
    sourceId: "account-001",
    sequence: 19,
    capturedAt: "2026-12-30T19:59:00.000Z"
  };
  assert.equal(await store.claimSnapshot(input), true);
  assert.equal(pool.calls.length, 2);
  assert.match(pool.calls[0].sql, /PRIMARY KEY \(provider_id, source_id, sequence\)/);
  assert.match(pool.calls[1].sql, /ON CONFLICT \(provider_id, source_id, sequence\) DO NOTHING/);
  assert.deepEqual(pool.calls[1].params, [
    "example-uplink", "account-001", 19, "2026-12-30T19:59:00.000Z"
  ]);
});

test("duplicate provider meter snapshots are rejected by the unique-key claim", async () => {
  const pool = fakePool([]);
  const store = createNInternetProviderMeterReplayStore(pool);
  assert.equal(await store.claimSnapshot({
    providerId: "example-uplink",
    sourceId: "account-001",
    sequence: 19,
    capturedAt: "2026-12-30T19:59:00.000Z"
  }), false);
});

test("provider meter replay store rejects malformed claims before database access", async () => {
  const pool = fakePool();
  const store = createNInternetProviderMeterReplayStore(pool);
  await assert.rejects(store.claimSnapshot({
    providerId: "bad provider", sourceId: "account-001",
    sequence: 0, capturedAt: "not-a-date"
  }), /claim is invalid/);
  assert.equal(pool.calls.length, 0);
});

test("provider meter replay store requires PostgreSQL query support", () => {
  assert.throws(() => createNInternetProviderMeterReplayStore({}), /PostgreSQL-compatible pool/);
});
