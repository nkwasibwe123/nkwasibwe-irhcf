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
    CREATE TABLE IF NOT EXISTS service_fund_expenses (
      id BIGSERIAL PRIMARY KEY,
      developer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      idempotency_key TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL,
      description TEXT NOT NULL,
      currency TEXT NOT NULL CHECK (currency ~ '^[A-Z]{3}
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


/**
 * Return the spendable 20% operations balance for one currency.
 * Only verified/available purchases fund this balance; posted expenses reduce it.
 */
async function getServiceFundStatus(pool, currency, env = process.env) {
  const developerUserId = resolveDeveloperUserId(env);
  const code = String(currency || "").toUpperCase();
  if (!developerUserId || !/^[A-Z]{3}$/.test(code)) {
    throw new Error("Configured developer account and ISO currency are required.");
  }
  const result = await pool.query(
    `SELECT $2::text AS currency,
       COALESCE((SELECT SUM(service_minor) FROM developer_revenue_ledger
         WHERE developer_user_id=$1 AND currency=$2 AND status='available'),0)::bigint
       - COALESCE((SELECT SUM(amount_minor) FROM service_fund_expenses
         WHERE developer_user_id=$1 AND currency=$2 AND status='posted'),0)::bigint
         AS available_minor,
       COALESCE((SELECT SUM(amount_minor) FROM service_fund_expenses
         WHERE developer_user_id=$1 AND currency=$2 AND status='posted'),0)::bigint
         AS spent_minor`,
    [developerUserId, code]
  );
  const row = result.rows[0] || {};
  const availableMinor = Math.max(0, Number(row.available_minor || 0));
  return { currency: code, availableMinor, spentMinor: Number(row.spent_minor || 0) };
}

/**
 * Atomically post an actual service operating expense against the 20% fund.
 * Caller must provide a stable idempotency key and only record a real, evidenced cost.
 * Advisory transaction lock serializes spending per owner/currency to prevent overspend.
 */
async function recordServiceFundExpense(pool, {
  idempotencyKey, category, description, currency, amountMinor, env = process.env
} = {}) {
  const developerUserId = resolveDeveloperUserId(env);
  const code = String(currency || "").toUpperCase();
  const amount = normalizeMinor(Number(amountMinor));
  const key = String(idempotencyKey || "").trim();
  const kind = String(category || "").trim();
  const note = String(description || "").trim();
  if (!developerUserId || !/^[A-Z]{3}$/.test(code) || !key || !kind || !note || amount <= 0) {
    throw new Error("Owner, currency, idempotency key, expense category, description and positive amount are required.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [developerUserId + ":" + code]);
    const prior = await client.query(
      "SELECT id,amount_minor,currency,category,description,status FROM service_fund_expenses WHERE idempotency_key=$1",
      [key]
    );
    if (prior.rows[0]) {
      const row = prior.rows[0];
      if (Number(row.amount_minor) !== amount || String(row.currency) !== code || String(row.category) !== kind || String(row.description) !== note) {
        throw new Error("Expense idempotency key was already used with different details.");
      }
      await client.query("COMMIT");
      return { ...row, replayed: true };
    }
    const balance = await client.query(
      `SELECT COALESCE((SELECT SUM(service_minor) FROM developer_revenue_ledger
          WHERE developer_user_id=$1 AND currency=$2 AND status='available'),0)
        - COALESCE((SELECT SUM(amount_minor) FROM service_fund_expenses
          WHERE developer_user_id=$1 AND currency=$2 AND status='posted'),0) AS available_minor`,
      [developerUserId, code]
    );
    const availableMinor = Number(balance.rows[0]?.available_minor || 0);
    if (!Number.isSafeInteger(availableMinor) || availableMinor < amount) {
      const error = new Error("Service operations fund is insufficient; request a new verified app purchase before starting more paid usage.");
      error.code = "SERVICE_FUND_EXHAUSTED";
      error.availableMinor = Math.max(0, availableMinor);
      error.requiredMinor = amount;
      throw error;
    }
    const inserted = await client.query(
      `INSERT INTO service_fund_expenses
        (developer_user_id,idempotency_key,category,description,currency,amount_minor)
       VALUES ($1,$2,$3,$4,$5,$6)
       RETURNING id,amount_minor,currency,status`,
      [developerUserId, key, kind, note, code, amount]
    );
    await client.query("COMMIT");
    return { ...inserted.rows[0], replayed: false };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Preflight a paid operation. It never charges the user; it returns a paywall
 * decision when the operations reserve cannot cover the estimated cost.
 */
async function authorizePaidServiceUsage(pool, { currency, estimatedCostMinor, env = process.env } = {}) {
  const requiredMinor = normalizeMinor(Number(estimatedCostMinor));
  if (requiredMinor <= 0) throw new Error("A positive estimated service cost is required.");
  const balance = await getServiceFundStatus(pool, currency, env);
  const allowed = balance.availableMinor >= requiredMinor;
  return {
    allowed,
    paymentRequired: !allowed,
    reason: allowed ? null : "SERVICE_FUND_EXHAUSTED",
    currency: balance.currency,
    availableMinor: balance.availableMinor,
    requiredMinor,
    shortfallMinor: Math.max(0, requiredMinor - balance.availableMinor)
  };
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
),
      amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
      status TEXT NOT NULL DEFAULT 'posted' CHECK (status IN ('posted','reversed')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_service_fund_expenses_owner_currency
      ON service_fund_expenses(developer_user_id,currency,status,created_at DESC);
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
