"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { consumeCredits, consumePricedService, creditWallet, refundUsage, calculateBatteryPercent, getEffectiveBatteryCapacity } = require("./usage-billing");

function fakePool(initial = 0, initialCurrency = "RWF") {
  const wallets = new Map([[7, initial]]);
  const currencies = new Map([[7, initialCurrency]]);
  const capacities = new Map([[7, initial]]);
  const ledger = new Map();
  const pool = {
    wallets,
    currencies,
    capacities,
    ledger,
    async connect() {
      const snapshot = new Map(wallets);
      const ledgerSnapshot = new Map(ledger);
      const capacitySnapshot = new Map(capacities);
      return {
        async query(sql, params = []) {
          const q = sql.replace(/\s+/g, " ").trim();
          if (q === "BEGIN") return { rows: [] };
          if (q === "COMMIT") return { rows: [] };
          if (q === "ROLLBACK") {
            wallets.clear(); for (const [k,v] of snapshot) wallets.set(k,v);
            ledger.clear(); for (const [k,v] of ledgerSnapshot) ledger.set(k,v);
            capacities.clear(); for (const [k,v] of capacitySnapshot) capacities.set(k,v);
            return { rows: [] };
          }
          if (q.startsWith("INSERT INTO irhcf_credit_wallets")) {
            if (!wallets.has(Number(params[0]))) { wallets.set(Number(params[0]), 0); currencies.set(Number(params[0]), params[1] || "RWF"); capacities.set(Number(params[0]), 0); }
            return { rows: [] };
          }
          if (q.startsWith("SELECT id FROM irhcf_credit_ledger WHERE user_id=$1 AND reversal_of_reference=$2")) {
            const row = [...ledger.values()].find(item => item.userId === Number(params[0]) && item.reversalOfReference === params[1]);
            return { rows: row ? [{ id: row.id }] : [] };
          }
          if (q.startsWith("SELECT entry_type,delta_units FROM irhcf_credit_ledger")) {
            const row = ledger.get(Number(params[0]) + ":" + params[1]);
            return { rows: row ? [{ entry_type: row.entryType, delta_units: row.delta }] : [] };
          }
          if (q.startsWith("SELECT id,delta_units,metadata FROM irhcf_credit_ledger")) {
            const row = ledger.get(Number(params[0]) + ":" + params[1]);
            return { rows: row ? [{ id: row.id, delta_units: row.delta, metadata: row.metadata }] : [] };
          }
          if (q.startsWith("SELECT id FROM irhcf_credit_ledger")) {
            const row = ledger.get(Number(params[0]) + ":" + params[1]);
            return { rows: row ? [{ id: row.id }] : [] };
          }
          if (q.startsWith("SELECT id,balance_after FROM irhcf_credit_ledger")) {
            const row = ledger.get(Number(params[0]) + ":" + params[1]);
            return { rows: row ? [{ id: row.id, balance_after: row.balance }] : [] };
          }
          if (q.startsWith("SELECT balance_units,currency FROM irhcf_credit_wallets")) {
            const id = Number(params[0]);
            return { rows: wallets.has(id) ? [{ balance_units: String(wallets.get(id)), currency: currencies.get(id) }] : [] };
          }
          if (q.startsWith("SELECT balance_units FROM irhcf_credit_wallets")) {
            return { rows: [{ balance_units: String(wallets.get(Number(params[0])) ?? 0) }] };
          }
          if (q.startsWith("UPDATE irhcf_credit_wallets SET balance_units=balance_units-$2")) {
            const id = Number(params[0]), amount = Number(params[1]), balance = wallets.get(id) ?? 0;
            if (balance < amount) return { rows: [] };
            wallets.set(id, balance - amount);
            return { rows: [{ balance_units: String(balance - amount) }] };
          }
          if (q.startsWith("UPDATE irhcf_credit_wallets SET balance_units=balance_units+$2,battery_capacity_units=balance_units+$2")) {
            const id = Number(params[0]), next = (wallets.get(id) ?? 0) + Number(params[1]);
            wallets.set(id, next);
            capacities.set(id, next);
            return { rows: [{ balance_units: String(next) }] };
          }
          if (q.startsWith("UPDATE irhcf_credit_wallets SET balance_units=balance_units+$2,battery_capacity_units=GREATEST")) {
            const id = Number(params[0]), next = (wallets.get(id) ?? 0) + Number(params[1]);
            wallets.set(id, next);
            capacities.set(id, Math.max(capacities.get(id) ?? 0, next));
            return { rows: [{ balance_units: String(next) }] };
          }
          if (q.startsWith("INSERT INTO irhcf_credit_ledger")) {
            const id = Number(params[0]), reference = String(params[3]);
            const key = id + ":" + reference;
            if (ledger.has(key)) throw new Error("duplicate ledger reference");
            const entryType = q.includes("'topup'") ? "topup" : q.includes("'usage'") ? "usage" : "refund";
            ledger.set(key, { id: ledger.size + 1, userId: id, balance: String(params[2]), delta: Number(params[1]), entryType, metadata: params[5] ? JSON.parse(params[5]) : {}, reversalOfReference: params[6] || null });
            return { rows: [] };
          }
          throw new Error("Unexpected SQL: " + q);
        },
        release() {}
      };
    }
  };
  return pool;
}

test("usage debit is atomic and cannot make a wallet negative", async () => {
  const pool = fakePool(100);
  const first = await consumeCredits({ pool, userId: 7, units: 35, reference: "task:123:attempt:1" });
  assert.deepEqual(first, { charged: true, duplicate: false, balance: "65" });
  const duplicate = await consumeCredits({ pool, userId: 7, units: 35, reference: "task:123:attempt:1" });
  assert.equal(duplicate.duplicate, true);
  assert.equal(pool.wallets.get(7), 65);
  const insufficient = await consumeCredits({ pool, userId: 7, units: 100, reference: "task:124:attempt:1" });
  assert.equal(insufficient.insufficient, true);
  assert.equal(pool.wallets.get(7), 65);
});

test("priced service debits exactly 5x and records the 20/80 allocation in the same ledger entry", async () => {
  const pool = fakePool(10000, "RWF");
  const result = await consumePricedService({ pool, userId: 7, providerCostMinor: 1000, currency: "RWF", reference: "service:image:attempt:1", serviceCode: "image.generate" });
  assert.equal(result.charged, true);
  assert.equal(result.quote.userPriceMinor, 5000);
  assert.equal(result.quote.allocation.serviceMinor, 1000);
  assert.equal(result.quote.allocation.developerMinor, 4000);
  assert.equal(pool.wallets.get(7), 5000);
  const entry = pool.ledger.get("7:service:image:attempt:1");
  assert.equal(entry.delta, -5000);
  assert.equal(entry.metadata.pricing.providerCostMinor, 1000);
  assert.equal(entry.metadata.pricing.userPriceMinor, 5000);
  assert.equal(entry.metadata.pricing.allocation.serviceMinor, 1000);
  assert.equal(entry.metadata.pricing.allocation.developerMinor, 4000);
  const replay = await consumePricedService({ pool, userId: 7, providerCostMinor: 1000, currency: "RWF", reference: "service:image:attempt:1", serviceCode: "image.generate" });
  assert.equal(replay.duplicate, true);
  assert.equal(pool.wallets.get(7), 5000, "retries must never debit the same reference twice");
});

test("priced service refuses insufficient balance and wallet currency mismatch", async () => {
  const low = fakePool(4999, "RWF");
  const insufficient = await consumePricedService({ pool: low, userId: 7, providerCostMinor: 1000, currency: "RWF", reference: "service:video:attempt:1", serviceCode: "video.render" });
  assert.equal(insufficient.insufficient, true);
  assert.equal(low.wallets.get(7), 4999);
  assert.equal(low.ledger.size, 0);
  const wrongCurrency = await consumePricedService({ pool: fakePool(10000, "RWF"), userId: 7, providerCostMinor: 1000, currency: "USD", reference: "service:usd:attempt:1", serviceCode: "audio.generate" });
  assert.equal(wrongCurrency.currencyMismatch, true);
});

test("reusing a priced-service reference with a changed quote is rejected", async () => {
  const pool = fakePool(20000, "RWF");
  const first = await consumePricedService({ pool, userId: 7, providerCostMinor: 1000, reference: "service:conflict:attempt:1", serviceCode: "image.generate" });
  assert.equal(first.charged, true);
  const changed = await consumePricedService({ pool, userId: 7, providerCostMinor: 1200, reference: "service:conflict:attempt:1", serviceCode: "image.generate" });
  assert.equal(changed.referenceConflict, true);
  assert.equal(changed.duplicate, false);
  assert.equal(pool.wallets.get(7), 15000, "a conflicting retry must not debit a second time");
});
test("priced service rejects free, missing-cost and unsafe quotes", async () => {
  const pool = fakePool(10000, "RWF");
  await assert.rejects(() => consumePricedService({ pool, userId: 7, providerCostMinor: 0, reference: "service:free:attempt:1", serviceCode: "local.free" }), { code: "IRHCF_ZERO_PROVIDER_COST" });
  await assert.rejects(() => consumePricedService({ pool, userId: 7, providerCostMinor: Number.MAX_SAFE_INTEGER, reference: "service:unsafe:attempt:1", serviceCode: "unsafe.cost" }), { code: "IRHCF_INVALID_MONEY_AMOUNT" });
  assert.equal(pool.wallets.get(7), 10000);
  assert.equal(pool.ledger.size, 0);
});
test("only a trusted top-up call can add credits and it is idempotent", async () => {
  const pool = fakePool(0);
  const a = await creditWallet({ pool, userId: 7, units: 500, reference: "flw:transaction:123456" });
  const b = await creditWallet({ pool, userId: 7, units: 500, reference: "flw:transaction:123456" });
  assert.equal(a.balance, "500");
  assert.equal(b.duplicate, true);
  assert.equal(pool.wallets.get(7), 500);
  assert.equal(pool.capacities.get(7), 500);
  await consumeCredits({ pool, userId: 7, units: 125, reference: "task:topup-meter:1" });
  assert.equal(pool.wallets.get(7), 375);
  assert.equal(pool.capacities.get(7), 500, "usage must reduce remaining balance without shrinking battery capacity");
});

test("failed work refunds once using a separate auditable reference", async () => {
  const pool = fakePool(80);
  await consumeCredits({ pool, userId: 7, units: 20, reference: "task:125:attempt:1" });
  const a = await refundUsage({ pool, userId: 7, units: 20, usageReference: "task:125:attempt:1", reference: "refund:task:125:attempt:1" });
  const b = await refundUsage({ pool, userId: 7, units: 20, usageReference: "task:125:attempt:1", reference: "refund:task:125:attempt:1" });
  assert.equal(a.balance, "80");
  assert.equal(b.duplicate, true);
  assert.equal(pool.wallets.get(7), 80);
});

test("rejects unsafe values and unstable references", async () => {
  const pool = fakePool(1);
  await assert.rejects(() => consumeCredits({ pool, userId: 7, units: -1, reference: "task:126:attempt:1" }));
  await assert.rejects(() => consumeCredits({ pool, userId: 7, units: 1.75, reference: "task:126:attempt:2" }));
  await assert.rejects(() => creditWallet({ pool, userId: 7, units: 10, reference: "flw:transaction:123457", currency: "BTC" }));
  await assert.rejects(() => consumeCredits({ pool, userId: 7, units: 1, reference: "x" }));
});


test("refunds cannot mint credits or refund the same usage twice under a new reference", async () => {
  const pool = fakePool(50);
  const missing = await refundUsage({ pool, userId: 7, units: 50, usageReference: "missing:usage:123", reference: "refund:missing:123" });
  assert.equal(missing.invalid, true);
  assert.equal(pool.wallets.get(7), 50);
  await consumeCredits({ pool, userId: 7, units: 15, reference: "task:127:attempt:1" });
  const tooMuch = await refundUsage({ pool, userId: 7, units: 16, usageReference: "task:127:attempt:1", reference: "refund:task:127:too-much" });
  assert.equal(tooMuch.invalid, true);
  assert.equal(pool.wallets.get(7), 35);
  const first = await refundUsage({ pool, userId: 7, units: 15, usageReference: "task:127:attempt:1", reference: "refund:task:127:first" });
  const replay = await refundUsage({ pool, userId: 7, units: 15, usageReference: "task:127:attempt:1", reference: "refund:task:127:second" });
  assert.equal(first.refunded, true);
  assert.equal(replay.duplicate, true);
  assert.equal(pool.wallets.get(7), 50);
});


test("verified top-ups cannot credit a wallet using a different currency", async () => {
  const pool = fakePool(120, "RWF");
  await assert.rejects(() => creditWallet({ pool, userId: 7, units: 500, reference: "flw:transaction:currency", currency: "USD" }), /currency does not match/);
  assert.equal(pool.wallets.get(7), 120);
  assert.equal(pool.currencies.get(7), "RWF");
  assert.equal(pool.ledger.size, 0);
});


test("a new verified top-up resets battery capacity to the current available balance", async () => {
  const pool = fakePool(100);
  await consumeCredits({ pool, userId: 7, units: 40, reference: "task:meter:spend" });
  assert.equal(pool.wallets.get(7), 60);
  assert.equal(pool.capacities.get(7), 100);
  await creditWallet({ pool, userId: 7, units: 200, reference: "flw:transaction:meter-reset" });
  assert.equal(pool.wallets.get(7), 260);
  assert.equal(pool.capacities.get(7), 260);
});


test("battery percentage reflects remaining credits without floating-point overflow", () => {
  assert.equal(calculateBatteryPercent("100", "100"), 100);
  assert.equal(calculateBatteryPercent("75", "100"), 75);
  assert.equal(calculateBatteryPercent("1", "3"), 33);
  assert.equal(calculateBatteryPercent("0", "100"), 0);
  assert.equal(calculateBatteryPercent("100", "0"), 100);
  assert.equal(calculateBatteryPercent("150", "100"), 100);
  assert.equal(calculateBatteryPercent("0", "0"), 0);
  assert.throws(() => calculateBatteryPercent("-1", "100"), /cannot be negative/);
  assert.throws(() => calculateBatteryPercent("10", "-1"), /cannot be negative/);
});


test("battery capacity falls back to current balance only when no capacity is stored", () => {
  assert.equal(getEffectiveBatteryCapacity("75", "100"), "100");
  assert.equal(getEffectiveBatteryCapacity("75", "0"), "75");
  assert.equal(getEffectiveBatteryCapacity("0", "0"), "0");
  assert.throws(() => getEffectiveBatteryCapacity("-1", "0"), /cannot be negative/);
});
