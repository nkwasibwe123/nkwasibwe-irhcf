"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  grantCustomerUsageCredits,
  consumeCustomerUsageCredits,
  getCustomerUsageSummary
} = require("./customer-usage-wallet");

function fakeClient({ grantBalance = 120, consumeBalance = 80, existing = [], exhausted = false } = {}) {
  const calls = [];
  return {
    calls,
    async query(sql, args) {
      calls.push({ sql, args });
      if (sql.includes("SELECT user_id,entry_type,units,purchase_reference,balance_after")) return { rows: existing };
      if (sql.includes("SELECT user_id,entry_type,units,balance_after")) return { rows: existing };
      if (sql.includes("UPDATE customer_usage_wallets SET total_units")) return { rows: [{ total_units: 120, remaining_units: grantBalance }] };
      if (sql.includes("UPDATE customer_usage_wallets SET remaining_units")) {
        return exhausted ? { rows: [] } : { rows: [{ remaining_units: consumeBalance }] };
      }
      return { rows: [] };
    },
    release() { calls.push({ released: true }); }
  };
}

test("verified purchase grants customer usage credits idempotently", async () => {
  const client = fakeClient();
  const result = await grantCustomerUsageCredits({ async connect() { return client; } }, {
    userId: 7, purchaseReference: "verified-payment-77",
    idempotencyKey: "grant-payment-77", units: 120
  });
  assert.deepEqual(result, { granted: true, replayed: false, balance: 120 });
  assert.ok(client.calls.some(call => call.sql === "BEGIN"));
  assert.ok(client.calls.some(call => call.sql === "COMMIT"));
  assert.ok(client.calls.some(call => call.sql.includes("INSERT INTO customer_usage_ledger")));
  assert.equal(client.calls.at(-1).released, true);
});

test("customer usage debit is idempotent and never allows overdraft", async () => {
  const client = fakeClient({ consumeBalance: 80 });
  const result = await consumeCustomerUsageCredits({ async connect() { return client; } }, {
    userId: 7, idempotencyKey: "operation-1", units: 40
  });
  assert.deepEqual(result, { consumed: true, replayed: false, balance: 80 });
  assert.ok(client.calls.some(call => call.sql.includes("remaining_units >= $2")));

  const empty = fakeClient({ exhausted: true });
  await assert.rejects(
    () => consumeCustomerUsageCredits({ async connect() { return empty; } }, {
      userId: 7, idempotencyKey: "operation-2", units: 1
    }),
    error => error.code === "CUSTOMER_USAGE_EXHAUSTED"
  );
});

test("customer usage summary is isolated to the requested account", async () => {
  const pool = { async query(sql, args) {
    assert.deepEqual(args, [7]);
    return { rows: [{ total_units: "200", remaining_units: "30" }] };
  } };
  assert.deepEqual(await getCustomerUsageSummary(pool, 7), {
    active: true, totalUnits: 200, remainingUnits: 30, remainingPercent: 15
  });
});

test("customer usage summary returns inactive for an account with no purchases", async () => {
  const pool = { async query() { return { rows: [] }; } };
  assert.deepEqual(await getCustomerUsageSummary(pool, 7), {
    active: false, totalUnits: 0, remainingUnits: 0, remainingPercent: 0
  });
});
