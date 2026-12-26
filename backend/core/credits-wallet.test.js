"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { allocatePaymentMinor, debitCredits } = require("./credits-wallet");

test("allocates exactly 20 percent to user credits and remainder to developer", () => {
  assert.deepEqual(allocatePaymentMinor(1000000, "RWF"), {
    currency: "RWF", grossMinor: 1000000, creditMinor: 200000,
    developerMinor: 800000, creditShareBps: 2000, developerShareBps: 8000
  });
});
test("uses integer-safe flooring and preserves the full paid amount", () => {
  const result = allocatePaymentMinor(101, "USD");
  assert.equal(result.creditMinor, 20);
  assert.equal(result.developerMinor, 81);
  assert.equal(result.creditMinor + result.developerMinor, 101);
});
test("normalizes supported currency and rejects invalid payment inputs", () => {
  assert.equal(allocatePaymentMinor(500, "rwf").currency, "RWF");
  for (const amount of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "NaN"]) {
    assert.throws(() => allocatePaymentMinor(amount, "RWF"));
  }
  assert.throws(() => allocatePaymentMinor(1000, "BTC"));
  assert.throws(() => allocatePaymentMinor(1, "RWF"));
});

function fakeWalletPool(initialBalance) {
  const state = { balance: initialBalance, held: 0, entries: [], committed: false, rolledBack: false };
  const client = {
    async query(sql, params = []) {
      if (sql === "BEGIN") return { rows: [] };
      if (sql.includes("pg_advisory_xact_lock")) return { rows: [] };
      if (sql === "COMMIT") { state.committed = true; return { rows: [] }; }
      if (sql === "ROLLBACK") { state.rolledBack = true; return { rows: [] }; }
      if (sql.includes("SELECT user_id,currency,amount_minor,balance_after_minor FROM irhcf_credit_ledger")) {
        const row = state.entries.find(entry => entry.referenceId === params[0]);
        return { rows: row ? [row] : [] };
      }
      if (sql.startsWith("SELECT balance_minor FROM irhcf_credit_wallets") && sql.includes("FOR UPDATE")) return { rows: [{ balance_minor: state.balance }] };
      if (sql.includes("SELECT COALESCE(SUM(credit_minor),0)::text AS held_minor FROM irhcf_credit_refunds")) return { rows: [{ held_minor: String(state.held) }] };
      if (sql.startsWith("UPDATE irhcf_credit_wallets")) {
        if (state.balance < params[2]) return { rows: [] };
        state.balance -= params[2];
        return { rows: [{ balance_minor: state.balance }] };
      }
      if (sql.startsWith("SELECT balance_minor FROM irhcf_credit_wallets")) return { rows: [{ balance_minor: state.balance }] };
      if (sql.startsWith("INSERT INTO irhcf_credit_ledger")) {
        state.entries.push({ user_id: params[0], currency: params[1], amount_minor: params[2], balance_after_minor: params[3], referenceId: params[4] });
        return { rows: [] };
      }
      throw new Error("Unexpected SQL in fake wallet: " + sql);
    },
    release() {}
  };
  return { state, async connect() { return client; } };
}

test("debits wallet atomically and returns remaining balance", async () => {
  const pool = fakeWalletPool(5000);
  const result = await debitCredits(pool, { userId: 7, currency: "RWF", amountMinor: 1200, referenceId: "media-job-1" });
  assert.equal(result.applied, true);
  assert.equal(result.balanceAfterMinor, 3800);
  assert.equal(pool.state.balance, 3800);
  assert.equal(pool.state.entries.length, 1);
  assert.equal(pool.state.entries[0].amount_minor, -1200);
  assert.equal(pool.state.committed, true);
});

test("rejects insufficient credits and rolls back without changing balance", async () => {
  const pool = fakeWalletPool(100);
  await assert.rejects(
    debitCredits(pool, { userId: 7, currency: "RWF", amountMinor: 200, referenceId: "media-job-2" }),
    error => error.code === "INSUFFICIENT_CREDITS" && error.availableMinor === 100
  );
  assert.equal(pool.state.balance, 100);
  assert.equal(pool.state.rolledBack, true);
  assert.equal(pool.state.entries.length, 0);
});

test("refund-reserved credits are excluded from spendable wallet balance", async () => {
  const pool = fakeWalletPool(1000);
  pool.state.held = 700;
  const allowed = await debitCredits(pool, { userId: 7, currency: "RWF", amountMinor: 300, referenceId: "spend-available-credits" });
  assert.equal(allowed.balanceAfterMinor, 700);
  await assert.rejects(
    debitCredits(pool, { userId: 7, currency: "RWF", amountMinor: 1, referenceId: "spend-held-refund-credits" }),
    error => error.code === "INSUFFICIENT_CREDITS" && error.availableMinor === 0
  );
  assert.equal(pool.state.balance, 700);
});

test("debit references are idempotent and conflicting replays are rejected", async () => {
  const pool = fakeWalletPool(1000);
  await debitCredits(pool, { userId: 7, currency: "RWF", amountMinor: 200, referenceId: "job-stable" });
  const duplicate = await debitCredits(pool, { userId: 7, currency: "RWF", amountMinor: 200, referenceId: "job-stable" });
  assert.equal(duplicate.duplicate, true);
  assert.equal(pool.state.balance, 800);
  await assert.rejects(
    debitCredits(pool, { userId: 7, currency: "RWF", amountMinor: 300, referenceId: "job-stable" }),
    error => error.code === "CREDIT_DEBIT_CONFLICT"
  );
  assert.equal(pool.state.balance, 800);
});

test("debit requires a stable valid reference and positive integer amount", async () => {
  const pool = fakeWalletPool(1000);
  await assert.rejects(debitCredits(pool, { userId: 7, currency: "RWF", amountMinor: 0, referenceId: "x" }));
  await assert.rejects(debitCredits(pool, { userId: 7, currency: "RWF", amountMinor: 10, referenceId: "" }));
});
