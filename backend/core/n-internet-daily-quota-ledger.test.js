"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNInternetDailyQuotaLedger } = require("./n-internet-daily-quota-ledger");

function fakePool({ existingBatch = null, accountRow = null } = {}) {
  const poolCalls = [];
  const clientCalls = [];
  const client = {
    async query(sql, params = []) {
      clientCalls.push({ sql, params });
      if (sql.includes("SELECT quota_date,capacity_source_id")) {
        return { rows: existingBatch ? [existingBatch] : [] };
      }
      return { rows: [] };
    },
    release() {}
  };
  return {
    poolCalls,
    clientCalls,
    async query(sql, params = []) {
      poolCalls.push({ sql, params });
      if (sql.includes("SELECT quota_date,account_id,target_bytes")) {
        return { rows: accountRow ? [accountRow] : [] };
      }
      if (sql.includes("SELECT COUNT(*)::bigint")) {
        return { rows: [{
          batch_count: "1", planned_accounts: "2",
          verified_capacity_bytes: "6000000000", allocated_bytes: "6000000000",
          latest_quota_date: "2026-12-30"
        }] };
      }
      return { rows: [] };
    },
    async connect() { return client; }
  };
}

test("daily quota ledger refuses unverified provider capacity before database writes", async () => {
  const pool = fakePool();
  const ledger = createNInternetDailyQuotaLedger(pool);
  await assert.rejects(
    ledger.recordVerifiedDailyPlan({
      accountIds: ["user-1"], date: "2026-12-30",
      providerMeteringVerified: false, availableBytes: 3_000_000_000,
      capacitySourceId: "meter-001"
    }),
    error => error.code === "N_INTERNET_PROVIDER_METERING_UNVERIFIED"
  );
  assert.equal(pool.poolCalls.length, 0);
  assert.equal(pool.clientCalls.length, 0);
});

test("daily quota ledger persists verified plans transactionally and caps each account at 3 GB", async () => {
  const pool = fakePool();
  const ledger = createNInternetDailyQuotaLedger(pool);
  const result = await ledger.recordVerifiedDailyPlan({
    accountIds: ["user-1", "user-2"],
    date: "2026-12-30",
    providerMeteringVerified: true,
    availableBytes: 8_000_000_000,
    capacitySourceId: "meter-001"
  });
  assert.equal(result.created, true);
  assert.equal(result.state, "planned_full");
  assert.equal(result.allocatedBytes, 6_000_000_000);
  assert.equal(pool.clientCalls[0].sql, "BEGIN");
  assert.equal(pool.clientCalls.at(-1).sql, "COMMIT");
  assert.equal(pool.clientCalls.filter(call => call.sql.startsWith("INSERT INTO n_internet_daily_quota_allocations")).length, 2);
});

test("daily quota ledger returns the existing date batch without reallocating it", async () => {
  const pool = fakePool({
    existingBatch: {
      quota_date: "2026-12-30",
      capacity_source_id: "meter-001",
      verified_capacity_bytes: "6000000000",
      target_bytes: "3000000000",
      account_count: 2,
      allocated_bytes: "6000000000",
      state: "planned_full"
    }
  });
  const ledger = createNInternetDailyQuotaLedger(pool);
  const result = await ledger.recordVerifiedDailyPlan({
    accountIds: ["user-1", "user-2"],
    date: "2026-12-30",
    providerMeteringVerified: true,
    availableBytes: 9_000_000_000,
    capacitySourceId: "meter-002"
  });
  assert.equal(result.created, false);
  assert.equal(result.idempotent, true);
  assert.equal(result.capacitySourceId, "meter-001");
  assert.equal(pool.clientCalls.at(-1).sql, "COMMIT");
  assert.equal(pool.clientCalls.filter(call => call.sql.startsWith("INSERT INTO n_internet_daily_quota_allocations")).length, 0);
});

test("account lookup never presents a planned quota as active internet access", async () => {
  const pool = fakePool();
  const ledger = createNInternetDailyQuotaLedger(pool);
  const result = await ledger.getAccountDailyQuota("user-1", "2026-12-30");
  assert.equal(result.state, "not_planned");
  assert.equal(result.grantActive, false);
  assert.equal(result.allocatedBytes, 0);
});

test("ledger status explicitly keeps grant activation and usage metering disabled", async () => {
  const pool = fakePool();
  const ledger = createNInternetDailyQuotaLedger(pool);
  const result = await ledger.getStatus();
  assert.equal(result.grantActivationEnabled, false);
  assert.equal(result.usageMeteringEnabled, false);
  assert.match(result.note, /do not activate access/);
});
