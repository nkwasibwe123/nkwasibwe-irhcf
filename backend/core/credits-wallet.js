"use strict";

const SUPPORTED_CURRENCIES = new Set(["RWF", "USD", "EUR", "GBP", "UGX", "KES", "TZS", "NGN", "ZAR"]);
const CREDIT_SHARE_BPS = 2000;
const DEVELOPER_SHARE_BPS = 8000;

function allocatePaymentMinor(amountMinor, currency) {
  const amount = Number(amountMinor);
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new TypeError("Payment amount must be a positive safe integer in minor currency units.");
  if (!SUPPORTED_CURRENCIES.has(String(currency || "").toUpperCase())) throw new TypeError("Unsupported payment currency.");
  const creditMinor = Number((BigInt(amount) * BigInt(CREDIT_SHARE_BPS)) / 10000n);
  const developerMinor = amount - creditMinor;
  if (creditMinor <= 0 || developerMinor < 0 || !Number.isSafeInteger(creditMinor) || !Number.isSafeInteger(developerMinor)) {
    throw new RangeError("Payment is too small to allocate safely.");
  }
  return { currency: String(currency).toUpperCase(), grossMinor: amount, creditMinor, developerMinor, creditShareBps: CREDIT_SHARE_BPS, developerShareBps: DEVELOPER_SHARE_BPS };
}

async function ensureCreditsSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS irhcf_credit_wallets (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      currency TEXT NOT NULL CHECK (currency IN ('RWF','USD','EUR','GBP','UGX','KES','TZS','NGN','ZAR')),
      balance_minor BIGINT NOT NULL DEFAULT 0 CHECK (balance_minor >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, currency)
    );
    CREATE TABLE IF NOT EXISTS irhcf_credit_payments (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      provider TEXT NOT NULL,
      provider_transaction_id TEXT NOT NULL,
      tx_ref TEXT NOT NULL UNIQUE,
      currency TEXT NOT NULL CHECK (currency IN ('RWF','USD','EUR','GBP','UGX','KES','TZS','NGN','ZAR')),
      gross_minor BIGINT NOT NULL CHECK (gross_minor > 0),
      credit_minor BIGINT NOT NULL CHECK (credit_minor > 0),
      developer_minor BIGINT NOT NULL CHECK (developer_minor >= 0),
      status TEXT NOT NULL DEFAULT 'verified' CHECK (status IN ('verified','refunded','disputed')),
      verified_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(provider, provider_transaction_id)
    );
    CREATE TABLE IF NOT EXISTS irhcf_credit_ledger (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      currency TEXT NOT NULL CHECK (currency IN ('RWF','USD','EUR','GBP','UGX','KES','TZS','NGN','ZAR')),
      entry_type TEXT NOT NULL CHECK (entry_type IN ('purchase_credit','usage_debit','refund_debit','adjustment')),
      amount_minor BIGINT NOT NULL CHECK (amount_minor <> 0),
      balance_after_minor BIGINT NOT NULL CHECK (balance_after_minor >= 0),
      reference_type TEXT NOT NULL,
      reference_id TEXT NOT NULL,
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(reference_type, reference_id, entry_type)
    );
    CREATE TABLE IF NOT EXISTS irhcf_developer_revenue_ledger (
      id BIGSERIAL PRIMARY KEY,
      payment_id BIGINT NOT NULL UNIQUE REFERENCES irhcf_credit_payments(id) ON DELETE RESTRICT,
      currency TEXT NOT NULL,
      gross_minor BIGINT NOT NULL CHECK (gross_minor > 0),
      developer_minor BIGINT NOT NULL CHECK (developer_minor >= 0),
      credit_minor BIGINT NOT NULL CHECK (credit_minor > 0),
      status TEXT NOT NULL DEFAULT 'accrued' CHECK (status IN ('accrued','paid','reversed')),
      payout_reference TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_irhcf_credit_ledger_user ON irhcf_credit_ledger(user_id,currency,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_irhcf_credit_payments_user ON irhcf_credit_payments(user_id,created_at DESC);
  `);
}

/**
 * Call ONLY after the provider's server-to-server verification has succeeded and
 * exact transaction reference, user/order, amount and currency have been compared.
 * The unique provider transaction/reference constraints make webhook retries safe.
 */
async function applyVerifiedCreditPayment(pool, verified) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A transactional PostgreSQL pool is required.");
  const userId = Number(verified?.userId);
  const txRef = String(verified?.txRef || "").trim();
  const provider = String(verified?.provider || "flutterwave").trim().toLowerCase();
  const providerTransactionId = String(verified?.providerTransactionId || "").trim();
  const allocation = allocatePaymentMinor(verified?.amountMinor, verified?.currency);
  if (!Number.isSafeInteger(userId) || userId <= 0 || !txRef || !providerTransactionId || txRef.length > 180 || providerTransactionId.length > 180) {
    throw new TypeError("Verified payment identity is incomplete.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const inserted = await client.query(
      "INSERT INTO irhcf_credit_payments (user_id,provider,provider_transaction_id,tx_ref,currency,gross_minor,credit_minor,developer_minor,verified_payload) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb) ON CONFLICT DO NOTHING RETURNING id",
      [userId,provider,providerTransactionId,txRef,allocation.currency,allocation.grossMinor,allocation.creditMinor,allocation.developerMinor,JSON.stringify(verified.audit || {})]
    );
    if (!inserted.rows.length) {
      const existing = await client.query("SELECT id,user_id,provider_transaction_id,tx_ref,currency,gross_minor,credit_minor,developer_minor FROM irhcf_credit_payments WHERE tx_ref=$1 OR (provider=$2 AND provider_transaction_id=$3) LIMIT 1", [txRef,provider,providerTransactionId]);
      const row = existing.rows[0];
      if (!row || Number(row.user_id) !== userId || row.provider_transaction_id !== providerTransactionId || row.tx_ref !== txRef || row.currency !== allocation.currency || Number(row.gross_minor) !== allocation.grossMinor) {
        throw Object.assign(new Error("Payment identity conflicts with an existing transaction."), { code: "CREDIT_PAYMENT_CONFLICT" });
      }
      await client.query("COMMIT");
      return { applied: false, duplicate: true, paymentId: Number(row.id), ...allocation };
    }
    const paymentId = Number(inserted.rows[0].id);
    const wallet = await client.query(
      "INSERT INTO irhcf_credit_wallets (user_id,currency,balance_minor) VALUES ($1,$2,$3) ON CONFLICT (user_id,currency) DO UPDATE SET balance_minor=irhcf_credit_wallets.balance_minor+EXCLUDED.balance_minor,updated_at=CURRENT_TIMESTAMP RETURNING balance_minor",
      [userId,allocation.currency,allocation.creditMinor]
    );
    const balanceAfter = Number(wallet.rows[0].balance_minor);
    if (!Number.isSafeInteger(balanceAfter) || balanceAfter < allocation.creditMinor) throw new Error("Wallet balance returned an invalid value.");
    await client.query(
      "INSERT INTO irhcf_credit_ledger (user_id,currency,entry_type,amount_minor,balance_after_minor,reference_type,reference_id,metadata) VALUES ($1,$2,'purchase_credit',$3,$4,'credit_payment',$5,$6::jsonb)",
      [userId,allocation.currency,allocation.creditMinor,balanceAfter,String(paymentId),JSON.stringify({ txRef, provider })]
    );
    await client.query(
      "INSERT INTO irhcf_developer_revenue_ledger (payment_id,currency,gross_minor,developer_minor,credit_minor) VALUES ($1,$2,$3,$4,$5)",
      [paymentId,allocation.currency,allocation.grossMinor,allocation.developerMinor,allocation.creditMinor]
    );
    await client.query("COMMIT");
    return { applied: true, duplicate: false, paymentId, balanceAfterMinor: balanceAfter, ...allocation };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}


/**
 * Atomically debit credits for a billable service after its price has been
 * calculated server-side. Never accept a client-supplied price as authority.
 * The caller must pass a stable, unique service usage reference for retries.
 */
async function debitCredits(pool, input) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A transactional PostgreSQL pool is required.");
  const userId = Number(input?.userId);
  const currency = String(input?.currency || "").toUpperCase();
  const amountMinor = Number(input?.amountMinor);
  const referenceId = String(input?.referenceId || "").trim();
  if (!Number.isSafeInteger(userId) || userId <= 0 || !SUPPORTED_CURRENCIES.has(currency) ||
      !Number.isSafeInteger(amountMinor) || amountMinor <= 0 || !referenceId || referenceId.length > 180) {
    throw new TypeError("Credit debit identity, currency, amount or reference is invalid.");
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["credit-debit:" + userId + ":" + referenceId]);
    const prior = await client.query(
      "SELECT user_id,currency,amount_minor,balance_after_minor FROM irhcf_credit_ledger WHERE reference_type='service_usage' AND reference_id=$1 AND entry_type='usage_debit' FOR UPDATE",
      [referenceId]
    );
    if (prior.rows.length) {
      const row = prior.rows[0];
      if (Number(row.user_id) !== userId || row.currency !== currency || Math.abs(Number(row.amount_minor)) !== amountMinor) {
        throw Object.assign(new Error("Credit debit reference conflicts with a previous usage."), { code: "CREDIT_DEBIT_CONFLICT" });
      }
      await client.query("COMMIT");
      return { applied: false, duplicate: true, currency, amountMinor, balanceAfterMinor: Number(row.balance_after_minor) };
    }
    const walletLock = await client.query(
      "SELECT balance_minor FROM irhcf_credit_wallets WHERE user_id=$1 AND currency=$2 FOR UPDATE",
      [userId,currency]
    );
    const heldResult = await client.query(
      "SELECT COALESCE(SUM(credit_minor),0)::text AS held_minor FROM irhcf_credit_refunds WHERE user_id=$1 AND currency=$2 AND status IN ('initiating','pending','processing','manual_review')",
      [userId,currency]
    );
    const heldMinor = Number(heldResult.rows[0]?.held_minor || 0);
    const availableMinor = Number(walletLock.rows[0]?.balance_minor || 0) - heldMinor;
    if (!Number.isSafeInteger(heldMinor) || !Number.isSafeInteger(availableMinor) || availableMinor < amountMinor) {
      throw Object.assign(new Error("Insufficient available service credits; some credits may be reserved for a refund."), {
        code: "INSUFFICIENT_CREDITS",
        availableMinor: Math.max(0,Number.isSafeInteger(availableMinor) ? availableMinor : 0),
        requiredMinor: amountMinor,
        currency
      });
    }
    const updated = await client.query(
      "UPDATE irhcf_credit_wallets SET balance_minor=balance_minor-$3,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND currency=$2 AND balance_minor >= $3 RETURNING balance_minor",
      [userId,currency,amountMinor]
    );
    if (!updated.rows.length) {
      const available = await client.query("SELECT balance_minor FROM irhcf_credit_wallets WHERE user_id=$1 AND currency=$2", [userId,currency]);
      throw Object.assign(new Error("Insufficient service credits."), {
        code: "INSUFFICIENT_CREDITS",
        availableMinor: Number(available.rows[0]?.balance_minor || 0),
        requiredMinor: amountMinor,
        currency
      });
    }
    const balanceAfterMinor = Number(updated.rows[0].balance_minor);
    if (!Number.isSafeInteger(balanceAfterMinor) || balanceAfterMinor < 0) throw new Error("Wallet balance returned an invalid value.");
    await client.query(
      "INSERT INTO irhcf_credit_ledger (user_id,currency,entry_type,amount_minor,balance_after_minor,reference_type,reference_id,metadata) VALUES ($1,$2,'usage_debit',$3,$4,'service_usage',$5,$6::jsonb)",
      [userId,currency,-amountMinor,balanceAfterMinor,referenceId,JSON.stringify(input.metadata || {})]
    );
    await client.query("COMMIT");
    return { applied: true, duplicate: false, currency, amountMinor, balanceAfterMinor };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

module.exports = { SUPPORTED_CURRENCIES, CREDIT_SHARE_BPS, DEVELOPER_SHARE_BPS, allocatePaymentMinor, ensureCreditsSchema, applyVerifiedCreditPayment, debitCredits };
