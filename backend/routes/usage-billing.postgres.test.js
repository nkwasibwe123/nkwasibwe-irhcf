"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { Pool } = require("pg");
const { ensureUsageBillingSchema, creditWallet, consumeCredits, refundUsage } = require("./usage-billing");

const databaseUrl = process.env.IRHCF_TEST_DATABASE_URL;

test("usage billing preserves wallet and ledger invariants in real PostgreSQL", { skip: !databaseUrl }, async t => {
  const schema = "irhcf_billing_test_" + crypto.randomBytes(6).toString("hex");
  const admin = new Pool({ connectionString: databaseUrl, max: 2 });
  let pool;
  try {
    await admin.query('CREATE SCHEMA "' + schema + '"');
    pool = new Pool({
      connectionString: databaseUrl,
      max: 12,
      options: "-c search_path=" + schema
    });
    await pool.query("CREATE TABLE users (id SERIAL PRIMARY KEY)");
    await pool.query("INSERT INTO users(id) VALUES (101), (202)");
    await ensureUsageBillingSchema(pool);

    await t.test("accounts are isolated and top-ups are idempotent", async () => {
      const first = await creditWallet({
        pool, userId: 101, units: 1000,
        reference: "flw:integration:account101",
        currency: "RWF"
      });
      const replay = await creditWallet({
        pool, userId: 101, units: 1000,
        reference: "flw:integration:account101",
        currency: "RWF"
      });
      assert.equal(first.balance, "1000");
      assert.equal(replay.duplicate, true);
      const second = await pool.query("SELECT balance_units FROM irhcf_credit_wallets WHERE user_id=$1", [202]);
      assert.equal(second.rows.length, 0, "a different account has no wallet until its first verified top-up");
      await assert.rejects(
        () => creditWallet({ pool, userId: 101, units: 500, reference: "flw:integration:wrongcurrency", currency: "USD" }),
        /currency does not match/
      );
    });

    await t.test("concurrent duplicate debits charge exactly once", async () => {
      const results = await Promise.all(Array.from({ length: 8 }, () => consumeCredits({
        pool, userId: 101, units: 100,
        reference: "task:integration:duplicate",
        description: "PostgreSQL idempotency test"
      })));
      assert.equal(results.filter(x => x.charged).length, 1);
      assert.equal(results.filter(x => x.duplicate).length, 7);
      const wallet = await pool.query("SELECT balance_units FROM irhcf_credit_wallets WHERE user_id=$1", [101]);
      assert.equal(wallet.rows[0].balance_units, "900");
    });

    await t.test("concurrent spending never makes the balance negative", async () => {
      const results = await Promise.all(Array.from({ length: 12 }, (_, i) => consumeCredits({
        pool, userId: 101, units: 100,
        reference: "task:integration:parallel:" + i
      })));
      assert.equal(results.filter(x => x.charged).length, 9);
      assert.equal(results.filter(x => x.insufficient).length, 3);
      const wallet = await pool.query("SELECT balance_units FROM irhcf_credit_wallets WHERE user_id=$1", [101]);
      assert.equal(wallet.rows[0].balance_units, "0");
      const invalid = await consumeCredits({
        pool, userId: 101, units: 1,
        reference: "task:integration:after-zero"
      });
      assert.equal(invalid.insufficient, true);
      assert.equal(invalid.balance, "0");
    });

    await t.test("refunds must match one original usage debit and are replay-safe", async () => {
      await creditWallet({
        pool, userId: 202, units: 300,
        reference: "flw:integration:account202"
      });
      await consumeCredits({
        pool, userId: 202, units: 75,
        reference: "task:integration:refund-target"
      });
      const mismatch = await refundUsage({
        pool, userId: 202, units: 76,
        usageReference: "task:integration:refund-target",
        reference: "refund:integration:mismatch"
      });
      assert.equal(mismatch.invalid, true);
      const refunded = await refundUsage({
        pool, userId: 202, units: 75,
        usageReference: "task:integration:refund-target",
        reference: "refund:integration:valid"
      });
      const replay = await refundUsage({
        pool, userId: 202, units: 75,
        usageReference: "task:integration:refund-target",
        reference: "refund:integration:second-reference"
      });
      assert.equal(refunded.refunded, true);
      assert.equal(replay.duplicate, true);
      const wallet = await pool.query("SELECT balance_units,battery_capacity_units FROM irhcf_credit_wallets WHERE user_id=$1", [202]);
      assert.equal(wallet.rows[0].balance_units, "300");
      assert.equal(wallet.rows[0].battery_capacity_units, "300");
      const ledger = await pool.query("SELECT entry_type,delta_units FROM irhcf_credit_ledger WHERE user_id=$1 ORDER BY id", [202]);
      assert.deepEqual(ledger.rows.map(x => x.entry_type), ["topup", "usage", "refund"]);
    });

    await t.test("database constraints reject negative balances and duplicate refunds", async () => {
      await assert.rejects(
        () => pool.query("UPDATE irhcf_credit_wallets SET balance_units=-1 WHERE user_id=101"),
        /check constraint/i
      );
      await assert.rejects(
        () => pool.query(
          "INSERT INTO irhcf_credit_ledger(user_id,entry_type,delta_units,balance_after,reference,reversal_of_reference) VALUES($1,'refund',75,300,$2,$3)",
          [202, "refund:integration:manual-duplicate", "task:integration:refund-target"]
        ),
        /duplicate key|unique constraint/i
      );
    });
  } finally {
    if (pool) await pool.end().catch(() => {});
    await admin.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE').catch(() => {});
    await admin.end();
  }
});
