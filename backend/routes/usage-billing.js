"use strict";

const express = require("express");

const MAX_LEDGER_PAGE = 100;
const BILLING_CURRENCIES = new Set(["RWF", "USD", "EUR", "GBP", "UGX", "KES", "TZS", "NGN", "ZAR"]);

async function ensureUsageBillingSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS irhcf_credit_wallets (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      currency TEXT NOT NULL DEFAULT 'RWF' CHECK (currency IN ('RWF','USD','EUR','GBP','UGX','KES','TZS','NGN','ZAR')),
      balance_units BIGINT NOT NULL DEFAULT 0 CHECK (balance_units >= 0),
      battery_capacity_units BIGINT NOT NULL DEFAULT 0 CHECK (battery_capacity_units >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS irhcf_credit_ledger (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      entry_type TEXT NOT NULL CHECK (entry_type IN ('topup','usage','refund','adjustment','expiry')),
      delta_units BIGINT NOT NULL CHECK (delta_units <> 0),
      balance_after BIGINT NOT NULL CHECK (balance_after >= 0),
      reference TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      reversal_of_reference TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, reference)
    );
    ALTER TABLE irhcf_credit_wallets ADD COLUMN IF NOT EXISTS battery_capacity_units BIGINT NOT NULL DEFAULT 0 CHECK (battery_capacity_units >= 0);
    UPDATE irhcf_credit_wallets SET battery_capacity_units=balance_units WHERE battery_capacity_units=0 AND balance_units>0;
    ALTER TABLE irhcf_credit_ledger ADD COLUMN IF NOT EXISTS reversal_of_reference TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_irhcf_credit_ledger_one_refund_per_usage
      ON irhcf_credit_ledger(user_id, reversal_of_reference) WHERE reversal_of_reference IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_irhcf_credit_ledger_user_created
      ON irhcf_credit_ledger(user_id, created_at DESC, id DESC);
  `);
}

/**
 * Record a credit only after a trusted payment verifier has confirmed the
 * provider transaction, amount, currency, account and idempotency reference.
 * This function deliberately has no public HTTP route.
 */
async function creditWallet({ pool, userId, units, reference, description = "Verified top-up", metadata = {}, currency = "RWF" }) {
  const amount = Number(units);
  const ref = String(reference || "").trim();
  if (!pool?.connect || !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) throw new Error("Valid wallet owner and database pool are required.");
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Credit units must be a positive safe integer.");
  if (!BILLING_CURRENCIES.has(String(currency))) throw new Error("Wallet currency is not supported.");
  if (!/^[A-Za-z0-9._:-]{8,180}$/.test(ref)) throw new Error("A stable provider transaction reference is required.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO irhcf_credit_wallets(user_id,currency) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING",
      [Number(userId), currency]
    );
    const lockedWallet = await client.query("SELECT balance_units,currency FROM irhcf_credit_wallets WHERE user_id=$1 FOR UPDATE", [Number(userId)]);
    if (!lockedWallet.rows?.length || lockedWallet.rows[0].currency !== String(currency)) {
      await client.query("ROLLBACK");
      throw new Error("Payment currency does not match the user's wallet currency.");
    }
    const existing = await client.query(
      "SELECT id,balance_after FROM irhcf_credit_ledger WHERE user_id=$1 AND reference=$2",
      [Number(userId), ref]
    );
    if (existing.rows?.length) {
      const wallet = await client.query("SELECT balance_units FROM irhcf_credit_wallets WHERE user_id=$1", [Number(userId)]);
      await client.query("COMMIT");
      return { duplicate: true, balance: String(wallet.rows[0].balance_units) };
    }
    const updated = await client.query(
      "use strict";

const express = require("express");

const MAX_LEDGER_PAGE = 100;
const BILLING_CURRENCIES = new Set(["RWF", "USD", "EUR", "GBP", "UGX", "KES", "TZS", "NGN", "ZAR"]);

async function ensureUsageBillingSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS irhcf_credit_wallets (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      currency TEXT NOT NULL DEFAULT 'RWF' CHECK (currency IN ('RWF','USD','EUR','GBP','UGX','KES','TZS','NGN','ZAR')),
      balance_units BIGINT NOT NULL DEFAULT 0 CHECK (balance_units >= 0),
      battery_capacity_units BIGINT NOT NULL DEFAULT 0 CHECK (battery_capacity_units >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS irhcf_credit_ledger (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      entry_type TEXT NOT NULL CHECK (entry_type IN ('topup','usage','refund','adjustment','expiry')),
      delta_units BIGINT NOT NULL CHECK (delta_units <> 0),
      balance_after BIGINT NOT NULL CHECK (balance_after >= 0),
      reference TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      reversal_of_reference TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, reference)
    );
    ALTER TABLE irhcf_credit_wallets ADD COLUMN IF NOT EXISTS battery_capacity_units BIGINT NOT NULL DEFAULT 0 CHECK (battery_capacity_units >= 0);
    UPDATE irhcf_credit_wallets SET battery_capacity_units=balance_units WHERE battery_capacity_units=0 AND balance_units>0;
    ALTER TABLE irhcf_credit_ledger ADD COLUMN IF NOT EXISTS reversal_of_reference TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS idx_irhcf_credit_ledger_one_refund_per_usage
      ON irhcf_credit_ledger(user_id, reversal_of_reference) WHERE reversal_of_reference IS NOT NULL;
    CREATE INDEX IF NOT EXISTS idx_irhcf_credit_ledger_user_created
      ON irhcf_credit_ledger(user_id, created_at DESC, id DESC);
  `);
}

/**
 * Record a credit only after a trusted payment verifier has confirmed the
 * provider transaction, amount, currency, account and idempotency reference.
 * This function deliberately has no public HTTP route.
 */
async function creditWallet({ pool, userId, units, reference, description = "Verified top-up", metadata = {}, currency = "RWF" }) {
  const amount = Number(units);
  const ref = String(reference || "").trim();
  if (!pool?.connect || !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) throw new Error("Valid wallet owner and database pool are required.");
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Credit units must be a positive safe integer.");
  if (!BILLING_CURRENCIES.has(String(currency))) throw new Error("Wallet currency is not supported.");
  if (!/^[A-Za-z0-9._:-]{8,180}$/.test(ref)) throw new Error("A stable provider transaction reference is required.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      "INSERT INTO irhcf_credit_wallets(user_id,currency) VALUES($1,$2) ON CONFLICT(user_id) DO NOTHING",
      [Number(userId), currency]
    );
    const lockedWallet = await client.query("SELECT balance_units,currency FROM irhcf_credit_wallets WHERE user_id=$1 FOR UPDATE", [Number(userId)]);
    if (!lockedWallet.rows?.length || lockedWallet.rows[0].currency !== String(currency)) {
      await client.query("ROLLBACK");
      throw new Error("Payment currency does not match the user's wallet currency.");
    }
    const existing = await client.query(
      "SELECT id,balance_after FROM irhcf_credit_ledger WHERE user_id=$1 AND reference=$2",
      [Number(userId), ref]
    );
    if (existing.rows?.length) {
      const wallet = await client.query("SELECT balance_units FROM irhcf_credit_wallets WHERE user_id=$1", [Number(userId)]);
      await client.query("COMMIT");
      return { duplicate: true, balance: String(wallet.rows[0].balance_units) };
    }
    const updated = await client.query(
      ,
      [Number(userId), amount]
    );
    const balance = String(updated.rows[0].balance_units);
    await client.query(
      "INSERT INTO irhcf_credit_ledger(user_id,entry_type,delta_units,balance_after,reference,description,metadata) VALUES($1,'topup',$2,$3,$4,$5,$6::jsonb)",
      [Number(userId), amount, balance, ref, String(description).slice(0,240), JSON.stringify(metadata || {})]
    );
    await client.query("COMMIT");
    return { duplicate: false, balance };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Atomic, account-scoped debit. Call only from trusted server-side provider
 * execution code after calculating the cost server-side. A repeated reference
 * never charges twice. Failed work must call refundUsage with a new reference.
 */
async function consumeCredits({ pool, userId, units, reference, description = "IRHCF usage", metadata = {} }) {
  const amount = Number(units);
  const ref = String(reference || "").trim();
  if (!pool?.connect || !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) throw new Error("Valid wallet owner and database pool are required.");
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Usage units must be a positive safe integer.");
  if (!/^[A-Za-z0-9._:-]{8,180}$/.test(ref)) throw new Error("A stable usage reference is required.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO irhcf_credit_wallets(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING", [Number(userId)]);
    await client.query("SELECT balance_units FROM irhcf_credit_wallets WHERE user_id=$1 FOR UPDATE", [Number(userId)]);
    const prior = await client.query("SELECT id FROM irhcf_credit_ledger WHERE user_id=$1 AND reference=$2", [Number(userId), ref]);
    if (prior.rows?.length) {
      const current = await client.query("SELECT balance_units FROM irhcf_credit_wallets WHERE user_id=$1", [Number(userId)]);
      await client.query("COMMIT");
      return { charged: false, duplicate: true, balance: String(current.rows[0].balance_units) };
    }
    const updated = await client.query(
      "UPDATE irhcf_credit_wallets SET balance_units=balance_units-$2,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND balance_units >= $2 RETURNING balance_units",
      [Number(userId), amount]
    );
    if (!updated.rows?.length) {
      const current = await client.query("SELECT balance_units FROM irhcf_credit_wallets WHERE user_id=$1", [Number(userId)]);
      await client.query("ROLLBACK");
      return { charged: false, insufficient: true, balance: String(current.rows[0]?.balance_units ?? "0") };
    }
    const balance = String(updated.rows[0].balance_units);
    await client.query(
      "INSERT INTO irhcf_credit_ledger(user_id,entry_type,delta_units,balance_after,reference,description,metadata) VALUES($1,'usage',$2,$3,$4,$5,$6::jsonb)",
      [Number(userId), -amount, balance, ref, String(description).slice(0,240), JSON.stringify(metadata || {})]
    );
    await client.query("COMMIT");
    return { charged: true, duplicate: false, balance };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function refundUsage({ pool, userId, units, reference, usageReference, description = "Refund for failed IRHCF work", metadata = {} }) {
  const amount = Number(units);
  const ref = String(reference || "").trim();
  if (!pool?.connect || !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) throw new Error("Valid wallet owner and database pool are required.");
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error("Refund units must be a positive safe integer.");
  const originalRef = String(usageReference || "").trim();
  if (!/^[A-Za-z0-9._:-]{8,180}$/.test(ref)) throw new Error("A stable refund reference is required.");
  if (!/^[A-Za-z0-9._:-]{8,180}$/.test(originalRef)) throw new Error("The original usage reference is required.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("INSERT INTO irhcf_credit_wallets(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING", [Number(userId)]);
    await client.query("SELECT balance_units FROM irhcf_credit_wallets WHERE user_id=$1 FOR UPDATE", [Number(userId)]);
    const prior = await client.query("SELECT id FROM irhcf_credit_ledger WHERE user_id=$1 AND reference=$2", [Number(userId), ref]);
    if (prior.rows?.length) {
      const current = await client.query("SELECT balance_units FROM irhcf_credit_wallets WHERE user_id=$1", [Number(userId)]);
      await client.query("COMMIT");
      return { refunded: false, duplicate: true, balance: String(current.rows[0].balance_units) };
    }
    const original = await client.query(
      "SELECT entry_type,delta_units FROM irhcf_credit_ledger WHERE user_id=$1 AND reference=$2 FOR UPDATE",
      [Number(userId), originalRef]
    );
    const debit = original.rows?.[0];
    if (!debit || debit.entry_type !== "usage" || !Number.isSafeInteger(Number(debit.delta_units)) || Number(debit.delta_units) >= 0 || Math.abs(Number(debit.delta_units)) !== amount) {
      await client.query("ROLLBACK");
      return { refunded: false, invalid: true, reason: "REFUND_MUST_MATCH_ORIGINAL_USAGE" };
    }
    const priorRefund = await client.query(
      "SELECT id FROM irhcf_credit_ledger WHERE user_id=$1 AND reversal_of_reference=$2",
      [Number(userId), originalRef]
    );
    if (priorRefund.rows?.length) {
      const current = await client.query("SELECT balance_units FROM irhcf_credit_wallets WHERE user_id=$1", [Number(userId)]);
      await client.query("COMMIT");
      return { refunded: false, duplicate: true, balance: String(current.rows[0].balance_units) };
    }
    const updated = await client.query(
      "UPDATE irhcf_credit_wallets SET balance_units=balance_units+$2,battery_capacity_units=GREATEST(battery_capacity_units,balance_units+$2),updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 RETURNING balance_units",
      [Number(userId), amount]
    );
    const balance = String(updated.rows[0].balance_units);
    await client.query(
      "INSERT INTO irhcf_credit_ledger(user_id,entry_type,delta_units,balance_after,reference,description,metadata,reversal_of_reference) VALUES($1,'refund',$2,$3,$4,$5,$6::jsonb,$7)",
      [Number(userId), amount, balance, ref, String(description).slice(0,240), JSON.stringify(metadata || {}), originalRef]
    );
    await client.query("COMMIT");
    return { refunded: true, duplicate: false, balance };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

function createUsageBillingRouter({ pool, authenticateToken } = {}) {
  if (!pool?.query || typeof authenticateToken !== "function") throw new Error("Usage billing requires a database pool and authentication.");
  const router = express.Router();
  router.use(authenticateToken);
  router.get("/balance", async (req, res) => {
    try {
      const userId = Number(req.user?.id);
      if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
      await pool.query("INSERT INTO irhcf_credit_wallets(user_id) VALUES($1) ON CONFLICT(user_id) DO NOTHING", [userId]);
      const result = await pool.query("SELECT currency,balance_units,battery_capacity_units,updated_at FROM irhcf_credit_wallets WHERE user_id=$1", [userId]);
      const wallet = result.rows[0];
      const balance = BigInt(String(wallet.balance_units));
      const capacity = BigInt(String(wallet.battery_capacity_units || "0"));
      const effectiveCapacity = capacity > 0n ? capacity : balance;
      const rawPercent = effectiveCapacity > 0n ? (balance * 100n) / effectiveCapacity : 0n;
      const batteryPercent = Number(rawPercent > 100n ? 100n : rawPercent);
      return res.json({ success: true, wallet: { currency: wallet.currency, balanceUnits: String(wallet.balance_units), capacityUnits: String(effectiveCapacity), batteryPercent, updatedAt: wallet.updated_at }, paymentTopupsEnabled: false, message: "Top-ups remain disabled until the payment provider sandbox and signed webhook are verified." });
    } catch {
      return res.status(500).json({ success: false, code: "BILLING_BALANCE_UNAVAILABLE" });
    }
  });
  router.get("/ledger", async (req, res) => {
    try {
      const userId = Number(req.user?.id);
      if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
      const rawLimit = Number(req.query.limit) || 25;
      const limit = Math.min(MAX_LEDGER_PAGE, Math.max(1, Math.trunc(rawLimit)));
      const result = await pool.query(
        "SELECT id,entry_type,delta_units,balance_after,reference,description,created_at FROM irhcf_credit_ledger WHERE user_id=$1 ORDER BY id DESC LIMIT $2",
        [userId, limit]
      );
      return res.json({ success: true, entries: result.rows });
    } catch {
      return res.status(500).json({ success: false, code: "BILLING_LEDGER_UNAVAILABLE" });
    }
  });
  return router;
}

module.exports = { ensureUsageBillingSchema, createUsageBillingRouter, creditWallet, consumeCredits, refundUsage, BILLING_CURRENCIES };
