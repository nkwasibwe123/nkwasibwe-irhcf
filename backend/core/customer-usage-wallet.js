"use strict";

const express = require("express");

function positiveInteger(value, field) {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number <= 0) {
    throw new Error(field + " must be a positive safe integer.");
  }
  return number;
}

async function ensureCustomerUsageSchema(pool) {
  await pool.query(
    "CREATE TABLE IF NOT EXISTS customer_usage_wallets (" +
    "user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, " +
    "total_units BIGINT NOT NULL DEFAULT 0 CHECK (total_units >= 0), " +
    "remaining_units BIGINT NOT NULL DEFAULT 0 CHECK (remaining_units >= 0 AND remaining_units <= total_units), " +
    "updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP); " +
    "CREATE TABLE IF NOT EXISTS customer_usage_ledger (" +
    "id BIGSERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, " +
    "idempotency_key TEXT NOT NULL UNIQUE, purchase_reference TEXT, " +
    "entry_type TEXT NOT NULL CHECK (entry_type IN ('grant','consume','reversal')), " +
    "units BIGINT NOT NULL CHECK (units > 0), balance_after BIGINT NOT NULL CHECK (balance_after >= 0), " +
    "metadata JSONB NOT NULL DEFAULT '{}'::jsonb, created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP); " +
    "CREATE INDEX IF NOT EXISTS idx_customer_usage_ledger_user_created ON customer_usage_ledger(user_id,created_at DESC);"
  );
}

async function grantCustomerUsageCredits(pool, {
  userId, purchaseReference, idempotencyKey, units, metadata = {}
} = {}) {
  const owner = positiveInteger(userId, "userId");
  const quantity = positiveInteger(units, "units");
  const purchase = String(purchaseReference || "").trim();
  const key = String(idempotencyKey || "").trim();
  if (!purchase || !key) throw new Error("A verified purchase reference and idempotency key are required.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const prior = await client.query(
      "SELECT user_id,entry_type,units,purchase_reference,balance_after FROM customer_usage_ledger WHERE idempotency_key=$1 FOR UPDATE",
      [key]
    );
    if (prior.rows[0]) {
      const row = prior.rows[0];
      if (Number(row.user_id) !== owner || row.entry_type !== "grant" ||
          Number(row.units) !== quantity || String(row.purchase_reference) !== purchase) {
        throw new Error("Usage-credit grant replay does not match the original purchase.");
      }
      await client.query("COMMIT");
      return { granted: false, replayed: true, balance: Number(row.balance_after) };
    }
    await client.query(
      "INSERT INTO customer_usage_wallets(user_id,total_units,remaining_units) VALUES($1,0,0) ON CONFLICT(user_id) DO NOTHING",
      [owner]
    );
    const updated = await client.query(
      "UPDATE customer_usage_wallets SET total_units=total_units+$2, remaining_units=remaining_units+$2, updated_at=CURRENT_TIMESTAMP " +
      "WHERE user_id=$1 RETURNING total_units,remaining_units",
      [owner, quantity]
    );
    const balance = Number(updated.rows[0].remaining_units);
    await client.query(
      "INSERT INTO customer_usage_ledger(user_id,idempotency_key,purchase_reference,entry_type,units,balance_after,metadata) " +
      "VALUES($1,$2,$3,'grant',$4,$5,$6::jsonb)",
      [owner, key, purchase, quantity, balance, JSON.stringify(metadata && typeof metadata === "object" ? metadata : {})]
    );
    await client.query("COMMIT");
    return { granted: true, replayed: false, balance };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function consumeCustomerUsageCredits(pool, {
  userId, idempotencyKey, units, metadata = {}
} = {}) {
  const owner = positiveInteger(userId, "userId");
  const quantity = positiveInteger(units, "units");
  const key = String(idempotencyKey || "").trim();
  if (!key) throw new Error("An idempotency key is required.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const prior = await client.query(
      "SELECT user_id,entry_type,units,balance_after FROM customer_usage_ledger WHERE idempotency_key=$1 FOR UPDATE",
      [key]
    );
    if (prior.rows[0]) {
      const row = prior.rows[0];
      if (Number(row.user_id) !== owner || row.entry_type !== "consume" || Number(row.units) !== quantity) {
        throw new Error("Usage debit replay does not match the original operation.");
      }
      await client.query("COMMIT");
      return { consumed: false, replayed: true, balance: Number(row.balance_after) };
    }
    const updated = await client.query(
      "UPDATE customer_usage_wallets SET remaining_units=remaining_units-$2, updated_at=CURRENT_TIMESTAMP " +
      "WHERE user_id=$1 AND remaining_units >= $2 RETURNING remaining_units",
      [owner, quantity]
    );
    if (!updated.rows.length) {
      const error = new Error("Paid usage allowance is exhausted.");
      error.code = "CUSTOMER_USAGE_EXHAUSTED";
      throw error;
    }
    const balance = Number(updated.rows[0].remaining_units);
    await client.query(
      "INSERT INTO customer_usage_ledger(user_id,idempotency_key,entry_type,units,balance_after,metadata) " +
      "VALUES($1,$2,'consume',$3,$4,$5::jsonb)",
      [owner, key, quantity, balance, JSON.stringify(metadata && typeof metadata === "object" ? metadata : {})]
    );
    await client.query("COMMIT");
    return { consumed: true, replayed: false, balance };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function getCustomerUsageSummary(pool, userId) {
  const owner = positiveInteger(userId, "userId");
  const result = await pool.query(
    "SELECT total_units,remaining_units FROM customer_usage_wallets WHERE user_id=$1",
    [owner]
  );
  if (!result.rows.length) return { active: false, totalUnits: 0, remainingUnits: 0, remainingPercent: 0 };
  const total = Number(result.rows[0].total_units);
  const remaining = Number(result.rows[0].remaining_units);
  if (!Number.isSafeInteger(total) || !Number.isSafeInteger(remaining) || total < 0 || remaining < 0 || remaining > total) {
    throw new Error("Customer usage balance is outside safe accounting precision.");
  }
  return {
    active: total > 0,
    totalUnits: total,
    remainingUnits: remaining,
    remainingPercent: total === 0 ? 0 : Number((BigInt(remaining) * 100n) / BigInt(total))
  };
}

function createCustomerUsageRouter({ pool, authenticateToken } = {}) {
  if (!pool || typeof authenticateToken !== "function") {
    throw new Error("Customer usage router requires pool and authentication middleware.");
  }
  const router = express.Router();
  router.get("/usage", authenticateToken, async (req, res) => {
    try {
      const userId = Number(req.user?.id);
      if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(401).json({ success: false, error: "Authentication required." });
      }
      const usage = await getCustomerUsageSummary(pool, userId);
      return res.json({ success: true, usage });
    } catch (_) {
      return res.status(500).json({ success: false, error: "Could not load paid usage balance." });
    }
  });
  return router;
}

module.exports = {
  ensureCustomerUsageSchema,
  grantCustomerUsageCredits,
  consumeCustomerUsageCredits,
  getCustomerUsageSummary,
  createCustomerUsageRouter
};
