"use strict";

const express = require("express");

function normalizeMinor(value) {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0) {
    throw new Error("Amount must be a non-negative integer in minor currency units.");
  }
  return amount;
}

// Exact 80/20 allocation in integer minor units; the developer receives
// the floored 80% and the service fund receives the remainder.
function splitDeveloperRevenue(amountMinor) {
  const grossMinor = normalizeMinor(amountMinor);
  const developerMinor = Number((BigInt(grossMinor) * 80n) / 100n);
  return {
    grossMinor,
    developerMinor,
    serviceMinor: grossMinor - developerMinor
  };
}

function resolveDeveloperUserId(env = process.env) {
  const raw = String(env.IRHCF_DEVELOPER_USER_ID || "").trim();
  if (!/^[1-9][0-9]*$/.test(raw)) return null;
  const id = Number(raw);
  return Number.isSafeInteger(id) ? id : null;
}

async function ensureDeveloperWalletSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS developer_revenue_ledger (
      id BIGSERIAL PRIMARY KEY,
      developer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      purchase_id BIGINT NOT NULL UNIQUE,
      provider_transaction_id TEXT NOT NULL UNIQUE,
      currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
      gross_minor BIGINT NOT NULL CHECK (gross_minor >= 0),
      developer_minor BIGINT NOT NULL CHECK (developer_minor >= 0),
      service_minor BIGINT NOT NULL CHECK (service_minor >= 0),
      status TEXT NOT NULL DEFAULT 'available' CHECK (status IN ('available','held','reversed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (developer_minor + service_minor = gross_minor)
    );
    CREATE INDEX IF NOT EXISTS idx_developer_revenue_owner_currency
      ON developer_revenue_ledger(developer_user_id,currency,status,created_at DESC);
    CREATE TABLE IF NOT EXISTS developer_wallet_destinations (
      id BIGSERIAL PRIMARY KEY,
      developer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      provider TEXT NOT NULL,
      destination_token TEXT NOT NULL,
      currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
      verified_at TIMESTAMPTZ,
      active BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(developer_user_id,provider,destination_token)
    );
    CREATE TABLE IF NOT EXISTS developer_wallet_payouts (
      id BIGSERIAL PRIMARY KEY,
      developer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      destination_id BIGINT NOT NULL REFERENCES developer_wallet_destinations(id) ON DELETE RESTRICT,
      amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
      currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
      idempotency_key TEXT NOT NULL UNIQUE,
      provider_reference TEXT,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','submitted','paid','failed','cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
  `);
}

// Call only after the payment provider has independently verified the
// captured app-purchase amount and currency. This ledger never initiates a charge.
async function recordDeveloperRevenue(pool, {
  purchaseId, providerTransactionId, currency, grossMinor, env = process.env
} = {}) {
  const developerUserId = resolveDeveloperUserId(env);
  if (!developerUserId) {
    const error = new Error("Developer wallet is not activated: IRHCF_DEVELOPER_USER_ID is not configured.");
    error.code = "DEVELOPER_WALLET_NOT_CONFIGURED";
    throw error;
  }
  const purchase = normalizeMinor(Number(purchaseId));
  const providerRef = String(providerTransactionId || "").trim();
  const code = String(currency || "").toUpperCase();
  if (!purchase || !providerRef || !/^[A-Z]{3}$/.test(code)) {
    throw new Error("A verified purchase, provider reference and currency are required.");
  }
  const split = splitDeveloperRevenue(normalizeMinor(Number(grossMinor)));
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const owner = await client.query("SELECT id FROM users WHERE id=$1 FOR SHARE", [developerUserId]);
    if (!owner.rows.length) throw new Error("Configured developer account does not exist.");
    const inserted = await client.query(
      `INSERT INTO developer_revenue_ledger
        (developer_user_id,purchase_id,provider_transaction_id,currency,gross_minor,developer_minor,service_minor)
       VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (purchase_id) DO NOTHING
       RETURNING id,developer_user_id,purchase_id,provider_transaction_id,currency,gross_minor,developer_minor,service_minor,status`,
      [developerUserId, purchase, providerRef, code, split.grossMinor, split.developerMinor, split.serviceMinor]
    );
    let row = inserted.rows[0];
    if (!row) {
      const existing = await client.query(
        "SELECT id,developer_user_id,purchase_id,provider_transaction_id,currency,gross_minor,developer_minor,service_minor,status FROM developer_revenue_ledger WHERE purchase_id=$1",
        [purchase]
      );
      row = existing.rows[0];
      if (!row || Number(row.developer_user_id) !== developerUserId ||
          String(row.provider_transaction_id) !== providerRef ||
          String(row.currency) !== code || Number(row.gross_minor) !== split.grossMinor) {
        throw new Error("Purchase replay does not match the original revenue allocation.");
      }
    }
    await client.query("COMMIT");
    return row;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

async function getDeveloperWalletSummary(pool, developerUserId) {
  const id = Number(developerUserId);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error("A valid developer account is required.");
  const result = await pool.query(
    `SELECT currency,
       COALESCE(SUM(developer_minor) FILTER (WHERE status='available'),0)::bigint AS developer_available_minor,
       COALESCE(SUM(service_minor) FILTER (WHERE status='available'),0)::bigint AS service_fund_minor,
       COALESCE(SUM(gross_minor),0)::bigint AS lifetime_gross_minor,
       COUNT(*)::integer AS purchase_count
     FROM developer_revenue_ledger
     WHERE developer_user_id=$1
     GROUP BY currency ORDER BY currency`,
    [id]
  );
  return result.rows;
}

function createDeveloperWalletRouter({ pool, authenticateToken, env = process.env } = {}) {
  if (!pool || typeof authenticateToken !== "function") {
    throw new Error("Developer wallet router requires pool and authentication middleware.");
  }
  const router = express.Router();
  router.get("/summary", authenticateToken, async (req, res) => {
    const ownerId = resolveDeveloperUserId(env);
    if (!ownerId || Number(req.user?.id) !== ownerId) {
      return res.status(404).json({ success: false, error: "Wallet not found.", code: "DEVELOPER_WALLET_NOT_FOUND" });
    }
    try {
      const balances = await getDeveloperWalletSummary(pool, ownerId);
      return res.json({
        success: true,
        allocation: { developerPercent: 80, servicePercent: 20 },
        balances
      });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load developer wallet.", code: "DEVELOPER_WALLET_READ_FAILED" });
    }
  });
  return router;
}

module.exports = {
  splitDeveloperRevenue,
  resolveDeveloperUserId,
  ensureDeveloperWalletSchema,
  recordDeveloperRevenue,
  getDeveloperWalletSummary,
  createDeveloperWalletRouter
};
