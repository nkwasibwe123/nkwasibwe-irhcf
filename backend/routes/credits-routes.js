"use strict";

const express = require("express");
const crypto = require("node:crypto");
const { SUPPORTED_CURRENCIES, allocatePaymentMinor, applyVerifiedCreditPayment } = require("../core/credits-wallet");

const ZERO_DECIMAL = new Set(["RWF", "UGX"]);
function toProviderAmount(minor, currency) {
  return ZERO_DECIMAL.has(currency) ? Number(minor) : Number(minor) / 100;
}
function fromProviderAmount(amount, currency) {
  const raw = String(amount ?? "").trim();
  if (!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(raw)) return null;
  const zeroDecimal = ZERO_DECIMAL.has(String(currency || "").toUpperCase());
  const [whole, fraction = ""] = raw.split(".");
  if (zeroDecimal && /[1-9]/.test(fraction)) return null;
  if (!zeroDecimal && fraction.length > 2 && /[1-9]/.test(fraction.slice(2))) return null;
  const minorText = whole + (zeroDecimal ? "" : (fraction + "00").slice(0,2));
  const minor = Number(minorText);
  return Number.isSafeInteger(minor) && minor > 0 ? minor : null;
}
function safeMinor(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}
function isSandboxCheckoutEnabled(env = process.env) {
  return String(env.IRHCF_CREDITS_CHECKOUT_ENABLED || "").toLowerCase() === "true" &&
    String(env.IRHCF_CREDITS_CHECKOUT_MODE || "").toLowerCase() === "sandbox" &&
    /^FLWSECK_TEST-/i.test(String(env.FLW_SECRET_KEY || "")) &&
    Boolean(String(env.FLW_SECRET_HASH || "").trim()) &&
    /^https:\/\//i.test(String(env.FLW_REDIRECT_URL || ""));
}
function providerTimeoutSignal(ms) {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function" ? AbortSignal.timeout(ms) : undefined;
}

async function ensureCreditsPurchaseSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS irhcf_credit_checkout_intents (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      tx_ref TEXT NOT NULL UNIQUE,
      idempotency_key TEXT NOT NULL,
      currency TEXT NOT NULL CHECK (currency IN ('RWF','USD','EUR','GBP','UGX','KES','TZS','NGN','ZAR')),
      amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','cancelled','refunded')),
      checkout_url TEXT,
      provider_transaction_id TEXT UNIQUE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      paid_at TIMESTAMPTZ,
      UNIQUE(user_id,idempotency_key)
    );
    CREATE INDEX IF NOT EXISTS idx_irhcf_credit_checkout_user ON irhcf_credit_checkout_intents(user_id,created_at DESC);
  `);
  await pool.query(`
    CREATE TABLE IF NOT EXISTS irhcf_credit_plans (
      id BIGSERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE CHECK (length(code) BETWEEN 3 AND 40),
      name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 2 AND 100),
      description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 2000),
      currency TEXT NOT NULL CHECK (currency IN ('RWF','USD','EUR','GBP','UGX','KES','TZS','NGN','ZAR')),
      price_minor BIGINT NOT NULL CHECK (price_minor > 0),
      duration_days INTEGER NOT NULL CHECK (duration_days BETWEEN 1 AND 3650),
      features JSONB NOT NULL DEFAULT '[]'::jsonb,
      active BOOLEAN NOT NULL DEFAULT TRUE,
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS irhcf_credit_subscriptions (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      plan_id BIGINT NOT NULL REFERENCES irhcf_credit_plans(id) ON DELETE RESTRICT,
      payment_id BIGINT NOT NULL UNIQUE REFERENCES irhcf_credit_payments(id) ON DELETE RESTRICT,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','expired','cancelled')),
      renewal_opt_in BOOLEAN NOT NULL DEFAULT FALSE,
      starts_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      expires_at TIMESTAMPTZ NOT NULL,
      cancelled_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE irhcf_credit_checkout_intents
      ADD COLUMN IF NOT EXISTS purchase_type TEXT NOT NULL DEFAULT 'credits' CHECK (purchase_type IN ('credits','plan')),
      ADD COLUMN IF NOT EXISTS plan_id BIGINT REFERENCES irhcf_credit_plans(id) ON DELETE RESTRICT,
      ADD COLUMN IF NOT EXISTS duration_days INTEGER,
      ADD COLUMN IF NOT EXISTS renewal_opt_in BOOLEAN NOT NULL DEFAULT FALSE;
    CREATE INDEX IF NOT EXISTS idx_irhcf_credit_plans_active ON irhcf_credit_plans(active,currency,price_minor);
    CREATE INDEX IF NOT EXISTS idx_irhcf_credit_subscriptions_user ON irhcf_credit_subscriptions(user_id,status,expires_at DESC);
    CREATE TABLE IF NOT EXISTS irhcf_credit_refunds (
      id BIGSERIAL PRIMARY KEY,
      payment_id BIGINT NOT NULL UNIQUE REFERENCES irhcf_credit_payments(id) ON DELETE RESTRICT,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      currency TEXT NOT NULL,
      gross_minor BIGINT NOT NULL CHECK (gross_minor > 0),
      credit_minor BIGINT NOT NULL CHECK (credit_minor > 0),
      provider_transaction_id TEXT NOT NULL,
      provider_refund_id TEXT UNIQUE,
      provider_flw_ref TEXT,
      provider_status TEXT NOT NULL DEFAULT 'not_requested',
      status TEXT NOT NULL DEFAULT 'initiating' CHECK (status IN ('initiating','pending','processing','paid','failed','manual_review')),
      reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 5 AND 1000),
      provider_payload JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      completed_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_irhcf_credit_refunds_user ON irhcf_credit_refunds(user_id,created_at DESC);
  `);
}

async function settleVerifiedCreditTransaction(pool, input = {}) {
  const { txRef, providerTransactionId, data } = input;
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query("SELECT id,user_id,tx_ref,currency,amount_minor,status,provider_transaction_id,purchase_type,plan_id,duration_days FROM irhcf_credit_checkout_intents WHERE tx_ref=$1 FOR UPDATE", [txRef]);
    const intent = result.rows[0];
    if (!intent) throw Object.assign(new Error("Credit purchase not found."), { code: "CREDIT_INTENT_NOT_FOUND", status: 404 });
    if (intent.status === "paid") {
      if (String(intent.provider_transaction_id) !== String(providerTransactionId)) throw Object.assign(new Error("This purchase reference was already settled by a different provider transaction."), { code: "CREDIT_PAYMENT_REFERENCE_CONFLICT", status: 409 });
      await client.query("COMMIT");
      return { duplicate: true, paymentStatus: "paid", currency: intent.currency };
    }
    if (intent.status !== "pending" || data?.status !== "successful") throw Object.assign(new Error("This credit purchase is not awaiting a successful payment."), { code: "CREDIT_PAYMENT_NOT_PENDING", status: 409 });
    const verifiedMinor = fromProviderAmount(data.amount, data.currency);
    if (String(data.currency) !== intent.currency || verifiedMinor !== Number(intent.amount_minor)) throw Object.assign(new Error("Verified payment amount or currency mismatch."), { code: "CREDIT_PAYMENT_MISMATCH", status: 400 });
    await client.query("COMMIT");
    const settled = await applyVerifiedCreditPayment(pool, {
      userId: Number(intent.user_id), txRef, provider: "flutterwave", providerTransactionId: String(providerTransactionId),
      currency: intent.currency, amountMinor: Number(intent.amount_minor),
      audit: { providerStatus: data.status, verifiedTransactionId: String(providerTransactionId) }
    });
    let subscription = null;
    if (intent.purchase_type === "plan") {
      const planId = Number(intent.plan_id);
      const durationDays = Number(intent.duration_days);
      if (!Number.isSafeInteger(planId) || planId <= 0 || !Number.isSafeInteger(durationDays) || durationDays < 1 || durationDays > 3650) {
        throw Object.assign(new Error("The purchased plan snapshot is invalid."), { code: "CREDIT_PLAN_SNAPSHOT_INVALID", status: 500 });
      }
      const activated = await pool.query(
        "INSERT INTO irhcf_credit_subscriptions (user_id,plan_id,payment_id,starts_at,expires_at) VALUES ($1,$2,$3,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP + ($4 * INTERVAL '1 day')) ON CONFLICT (payment_id) DO NOTHING RETURNING id,status,starts_at,expires_at",
        [Number(intent.user_id),planId,settled.paymentId,durationDays]
      );
      if (activated.rows.length) subscription = activated.rows[0];
      else {
        const existingSubscription = await pool.query("SELECT id,user_id,plan_id,status,starts_at,expires_at FROM irhcf_credit_subscriptions WHERE payment_id=$1", [settled.paymentId]);
        const row = existingSubscription.rows[0];
        if (!row || Number(row.user_id) !== Number(intent.user_id) || Number(row.plan_id) !== planId) {
          throw Object.assign(new Error("The subscription payment reference conflicts with an existing entitlement."), { code: "CREDIT_SUBSCRIPTION_CONFLICT", status: 409 });
        }
        subscription = row;
      }
    }
    await pool.query("UPDATE irhcf_credit_checkout_intents SET status='paid',provider_transaction_id=$2,paid_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE tx_ref=$1 AND status='pending'", [txRef, String(providerTransactionId)]);
    return { duplicate: !settled.applied, paymentStatus: "paid", creditsAddedMinor: settled.applied ? settled.creditMinor : 0, developerRevenueMinor: settled.applied ? settled.developerMinor : 0, currency: settled.currency, subscription };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

async function finalizeVerifiedCreditRefund(pool, input = {}) {
  const refundId = safeMinor(input.refundId);
  if (!refundId) throw new TypeError("Refund identity is invalid.");
  const providerStatus = String(input.providerData?.status || "").toLowerCase();
  if (!["completed-bank-transfer","completed-momo","completed-mpgs","completed-offline","completed-preauth"].includes(providerStatus)) {
    throw Object.assign(new Error("Provider has not confirmed final refund disbursement."), { code: "CREDIT_REFUND_NOT_FINAL", status: 409 });
  }
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      "SELECT r.*,p.status AS payment_status FROM irhcf_credit_refunds r JOIN irhcf_credit_payments p ON p.id=r.payment_id WHERE r.id=$1 FOR UPDATE OF r,p",
      [refundId]
    );
    const refund = result.rows[0];
    if (!refund) throw Object.assign(new Error("Refund record not found."), { code: "CREDIT_REFUND_NOT_FOUND", status: 404 });
    if (refund.status === "paid") {
      await client.query("COMMIT");
      return { duplicate: true, refundId, status: "paid" };
    }
    if (refund.status === "failed") throw Object.assign(new Error("A failed refund cannot be finalized."), { code: "CREDIT_REFUND_FAILED", status: 409 });
    const wallet = await client.query("SELECT balance_minor FROM irhcf_credit_wallets WHERE user_id=$1 AND currency=$2 FOR UPDATE", [refund.user_id,refund.currency]);
    const balance = Number(wallet.rows[0]?.balance_minor ?? 0);
    const creditMinor = Number(refund.credit_minor);
    if (!Number.isSafeInteger(balance) || !Number.isSafeInteger(creditMinor) || balance < creditMinor) {
      await client.query("UPDATE irhcf_credit_refunds SET status='manual_review',provider_status=$2,updated_at=CURRENT_TIMESTAMP WHERE id=$1", [refundId,providerStatus]);
      await client.query("COMMIT");
      return { refundId, status: "manual_review", reason: "Credit balance is insufficient to reverse the original allocation." };
    }
    const updated = await client.query("UPDATE irhcf_credit_wallets SET balance_minor=balance_minor-$3,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND currency=$2 AND balance_minor >= $3 RETURNING balance_minor", [refund.user_id,refund.currency,creditMinor]);
    if (!updated.rows.length) throw new Error("Wallet changed while refund was being finalized.");
    await client.query(
      "INSERT INTO irhcf_credit_ledger (user_id,currency,entry_type,amount_minor,balance_after_minor,reference_type,reference_id,metadata) VALUES ($1,$2,'refund_debit',$3,$4,'credit_refund',$5,$6::jsonb) ON CONFLICT (reference_type,reference_id,entry_type) DO NOTHING",
      [refund.user_id,refund.currency,-creditMinor,Number(updated.rows[0].balance_minor),String(refundId),JSON.stringify({ paymentId:Number(refund.payment_id),providerRefundId:refund.provider_refund_id,providerStatus })]
    );
    await client.query("UPDATE irhcf_credit_payments SET status='refunded' WHERE id=$1 AND status IN ('verified','disputed')", [refund.payment_id]);
    await client.query("UPDATE irhcf_developer_revenue_ledger SET status='reversed' WHERE payment_id=$1 AND status IN ('accrued','disputed')", [refund.payment_id]);
    await client.query("UPDATE irhcf_credit_checkout_intents SET status='refunded',updated_at=CURRENT_TIMESTAMP WHERE provider_transaction_id=$1", [refund.provider_transaction_id]);
    await client.query("UPDATE irhcf_credit_subscriptions SET status='cancelled',cancelled_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE payment_id=$1 AND status='active'", [refund.payment_id]);
    await client.query("UPDATE irhcf_credit_refunds SET status='paid',provider_status=$2,completed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1", [refundId,providerStatus]);
    await client.query("COMMIT");
    return { refundId, status: "paid", creditsReversedMinor: creditMinor, walletBalanceMinor: Number(updated.rows[0].balance_minor), developerRevenueReversed: true };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

function createCreditsRouter({ pool, authenticateToken, fetchImpl = globalThis.fetch, env = process.env } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof authenticateToken !== "function") throw new Error("Credits router requires database and authentication.");
  const router = express.Router();

  router.get("/status", (req, res) => {
    const missingConfiguration = [];
    if (String(env.IRHCF_CREDITS_CHECKOUT_ENABLED || "").toLowerCase() !== "true") missingConfiguration.push("IRHCF_CREDITS_CHECKOUT_ENABLED=true");
    if (String(env.IRHCF_CREDITS_CHECKOUT_MODE || "").toLowerCase() !== "sandbox") missingConfiguration.push("IRHCF_CREDITS_CHECKOUT_MODE=sandbox");
    if (!/^FLWSECK_TEST-/i.test(String(env.FLW_SECRET_KEY || ""))) missingConfiguration.push("FLW_SECRET_KEY (Flutterwave test key required)");
    if (!String(env.FLW_SECRET_HASH || "").trim()) missingConfiguration.push("FLW_SECRET_HASH");
    if (!/^https:\/\//i.test(String(env.FLW_REDIRECT_URL || ""))) missingConfiguration.push("FLW_REDIRECT_URL (HTTPS)");
    return res.json({
      success: true,
      provider: "Flutterwave hosted checkout",
      mode: "sandbox-only",
      currencyOptions: Array.from(SUPPORTED_CURRENCIES),
      allocation: { userCreditsBps: 2000, developerRevenueBps: 8000 },
      subscriptionsAvailable: true,
      creditCheckoutAvailable: isSandboxCheckoutEnabled(env),
      livePaymentsEnabled: false,
      missingConfiguration
    });
  });

  router.get("/wallet", authenticateToken, async (req, res) => {
    try {
      const result = await pool.query(
        "SELECT currency,balance_minor,updated_at FROM irhcf_credit_wallets WHERE user_id=$1 ORDER BY currency",
        [req.user.id]
      );
      return res.json({ success: true, wallets: result.rows });
    } catch {
      return res.status(500).json({ success: false, code: "CREDIT_WALLET_LOAD_FAILED", error: "Could not load credit wallets." });
    }
  });

  router.get("/ledger", authenticateToken, async (req, res) => {
    try {
      const result = await pool.query(
        "SELECT id,currency,entry_type,amount_minor,balance_after_minor,reference_type,reference_id,metadata,created_at FROM irhcf_credit_ledger WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100",
        [req.user.id]
      );
      return res.json({ success: true, entries: result.rows });
    } catch {
      return res.status(500).json({ success: false, code: "CREDIT_LEDGER_LOAD_FAILED", error: "Could not load credit history." });
    }
  });

  function isCreditsAdmin(req) {
    const allowed = String(env.COMMERCE_ADMIN_USER_IDS || "").split(",").map(value => value.trim()).filter(Boolean);
    return allowed.includes(String(req.user?.id ?? ""));
  }

  router.get("/plans", async (req, res) => {
    try {
      const result = await pool.query(
        "SELECT id,code,name,description,currency,price_minor,duration_days,features FROM irhcf_credit_plans WHERE active=TRUE ORDER BY price_minor ASC,id ASC"
      );
      return res.json({ success: true, plans: result.rows, subscriptionsEnabled: true, automaticRenewalAvailable: false });
    } catch {
      return res.status(500).json({ success: false, code: "CREDIT_PLANS_LOAD_FAILED", error: "Could not load available plans." });
    }
  });

  router.post("/plans", authenticateToken, async (req, res) => {
    if (!isCreditsAdmin(req)) return res.status(403).json({ success: false, code: "CREDIT_ADMIN_REQUIRED", error: "Only configured commerce administrators can create plans." });
    const code = String(req.body?.code || "").trim().toUpperCase();
    const name = String(req.body?.name || "").trim();
    const description = String(req.body?.description || "").trim();
    const currency = String(req.body?.currency || "").toUpperCase();
    const priceMinor = safeMinor(req.body?.priceMinor);
    const durationDays = Number(req.body?.durationDays);
    const features = Array.isArray(req.body?.features) ? req.body.features : [];
    if (!/^[A-Z0-9_-]{3,40}$/.test(code) || name.length < 2 || name.length > 100 ||
        description.length > 2000 || !SUPPORTED_CURRENCIES.has(currency) || !priceMinor ||
        !Number.isSafeInteger(durationDays) || durationDays < 1 || durationDays > 3650 ||
        features.length > 20 || features.some(item => typeof item !== "string" || !item.trim() || item.length > 200)) {
      return res.status(400).json({ success: false, code: "CREDIT_PLAN_INPUT_INVALID", error: "Provide a valid plan code, name, currency, price, duration and up to 20 text features." });
    }
    try {
      const result = await pool.query(
        "INSERT INTO irhcf_credit_plans (code,name,description,currency,price_minor,duration_days,features,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8) RETURNING id,code,name,description,currency,price_minor,duration_days,features,active",
        [code,name,description,currency,priceMinor,durationDays,JSON.stringify(features),req.user.id]
      );
      return res.status(201).json({ success: true, plan: result.rows[0] });
    } catch (error) {
      if (error?.code === "23505") return res.status(409).json({ success: false, code: "CREDIT_PLAN_CODE_CONFLICT", error: "That plan code already exists." });
      return res.status(500).json({ success: false, code: "CREDIT_PLAN_CREATE_FAILED", error: "Could not create the plan." });
    }
  });

  router.patch("/plans/:planId", authenticateToken, async (req, res) => {
    if (!isCreditsAdmin(req)) return res.status(403).json({ success: false, code: "CREDIT_ADMIN_REQUIRED", error: "Only configured commerce administrators can update plans." });
    const planId = safeMinor(req.params.planId);
    if (!planId || typeof req.body?.active !== "boolean") return res.status(400).json({ success: false, code: "CREDIT_PLAN_INPUT_INVALID", error: "A plan ID and active boolean are required." });
    try {
      const result = await pool.query("UPDATE irhcf_credit_plans SET active=$2,updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING id,code,name,active", [planId,req.body.active]);
      if (!result.rows.length) return res.status(404).json({ success: false, code: "CREDIT_PLAN_NOT_FOUND", error: "Plan not found." });
      return res.json({ success: true, plan: result.rows[0] });
    } catch {
      return res.status(500).json({ success: false, code: "CREDIT_PLAN_UPDATE_FAILED", error: "Could not update the plan." });
    }
  });

  router.get("/subscriptions", authenticateToken, async (req, res) => {
    try {
      await pool.query("UPDATE irhcf_credit_subscriptions SET status='expired',updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND status='active' AND expires_at<=CURRENT_TIMESTAMP", [req.user.id]);
      const result = await pool.query(
        "SELECT s.id,s.status,s.starts_at,s.expires_at,s.renewal_opt_in,p.code AS plan_code,p.name AS plan_name,p.currency,p.price_minor,p.features FROM irhcf_credit_subscriptions s JOIN irhcf_credit_plans p ON p.id=s.plan_id WHERE s.user_id=$1 ORDER BY s.created_at DESC LIMIT 50",
        [req.user.id]
      );
      return res.json({ success: true, subscriptions: result.rows, automaticRenewalAvailable: false });
    } catch {
      return res.status(500).json({ success: false, code: "CREDIT_SUBSCRIPTIONS_LOAD_FAILED", error: "Could not load subscriptions." });
    }
  });

  router.post("/subscriptions/:subscriptionId/cancel", authenticateToken, async (req, res) => {
    const subscriptionId = safeMinor(req.params.subscriptionId);
    if (!subscriptionId) return res.status(400).json({ success: false, code: "CREDIT_SUBSCRIPTION_ID_INVALID", error: "A valid subscription ID is required." });
    try {
      const result = await pool.query(
        "UPDATE irhcf_credit_subscriptions SET status='cancelled',cancelled_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND user_id=$2 AND status='active' AND expires_at>CURRENT_TIMESTAMP RETURNING id,status,expires_at",
        [subscriptionId,req.user.id]
      );
      if (!result.rows.length) return res.status(404).json({ success: false, code: "CREDIT_SUBSCRIPTION_NOT_ACTIVE", error: "No active subscription was found to cancel." });
      return res.json({ success: true, subscription: result.rows[0] });
    } catch {
      return res.status(500).json({ success: false, code: "CREDIT_SUBSCRIPTION_CANCEL_FAILED", error: "Could not cancel the subscription." });
    }
  });

  router.post("/checkout", authenticateToken, async (req, res) => {
    if (!isSandboxCheckoutEnabled(env)) {
      return res.status(503).json({ success: false, code: "CREDIT_CHECKOUT_DISABLED", error: "Credit checkout is disabled. Enable only in a dedicated Flutterwave sandbox environment after configuration and tests." });
    }
    if (!String(env.FLW_SECRET_KEY || "").trim() || !String(env.FLW_SECRET_HASH || "").trim() ||
        !/^https:\/\//i.test(String(env.FLW_REDIRECT_URL || "")) || typeof fetchImpl !== "function") {
      return res.status(503).json({ success: false, code: "CREDIT_CHECKOUT_NOT_CONFIGURED", error: "Credit checkout is disabled until Flutterwave sandbox settings are configured." });
    }
    const purchaseType = String(req.body?.purchaseType || "credits").toLowerCase();
    const key = String(req.get("Idempotency-Key") || "").trim();
    let amountMinor = null;
    let currency = "";
    let planId = null;
    let durationDays = null;
    if (purchaseType === "credits") {
      amountMinor = safeMinor(req.body?.amountMinor);
      currency = String(req.body?.currency || "").toUpperCase();
    } else if (purchaseType === "plan") {
      planId = safeMinor(req.body?.planId);
      if (!planId) return res.status(400).json({ success: false, code: "CREDIT_PLAN_REQUIRED", error: "Choose an available upgrade plan." });
      try {
        const planResult = await pool.query("SELECT id,currency,price_minor,duration_days FROM irhcf_credit_plans WHERE id=$1 AND active=TRUE", [planId]);
        const plan = planResult.rows[0];
        if (!plan) return res.status(404).json({ success: false, code: "CREDIT_PLAN_NOT_FOUND", error: "That plan is not currently available." });
        amountMinor = safeMinor(plan.price_minor);
        currency = String(plan.currency || "").toUpperCase();
        durationDays = Number(plan.duration_days);
      } catch {
        return res.status(500).json({ success: false, code: "CREDIT_PLAN_LOOKUP_FAILED", error: "Could not verify the selected plan price." });
      }
    } else {
      return res.status(400).json({ success: false, code: "CREDIT_PURCHASE_TYPE_INVALID", error: "Choose credits or a plan purchase." });
    }
    if (!amountMinor || !SUPPORTED_CURRENCIES.has(currency) || !/^[A-Za-z0-9._:-]{16,128}$/.test(key)) {
      return res.status(400).json({ success: false, code: "CREDIT_CHECKOUT_INPUT_INVALID", error: "Provide a valid purchase, supported currency and unique Idempotency-Key." });
    }
    try { allocatePaymentMinor(amountMinor, currency); }
    catch { return res.status(400).json({ success: false, code: "CREDIT_AMOUNT_TOO_SMALL", error: "The amount is too small to allocate a positive 20% credit share." }); }

    const client = typeof pool.connect === "function" ? await pool.connect() : null;
    if (!client) return res.status(503).json({ success: false, code: "CREDIT_DB_TRANSACTION_REQUIRED", error: "Secure checkout requires database transactions." });
    let txRef;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_lock(hashtextextended($1,0))", ["credit:" + req.user.id + ":" + key]);
      const existing = await client.query("SELECT id,tx_ref,currency,amount_minor,status,checkout_url,purchase_type,plan_id,duration_days FROM irhcf_credit_checkout_intents WHERE user_id=$1 AND idempotency_key=$2 FOR UPDATE", [req.user.id,key]);
      const email = String(req.user.email || "").trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { await client.query("ROLLBACK"); return res.status(400).json({ success: false, code: "VERIFIED_EMAIL_REQUIRED", error: "Add a valid email address before purchasing credits." }); }
      if (existing.rows.length) {
        const row = existing.rows[0];
        if (row.currency !== currency || Number(row.amount_minor) !== amountMinor || row.purchase_type !== purchaseType || Number(row.plan_id || 0) !== Number(planId || 0) || Number(row.duration_days || 0) !== Number(durationDays || 0)) {
          await client.query("ROLLBACK");
          return res.status(409).json({ success: false, code: "CREDIT_IDEMPOTENCY_CONFLICT", error: "This idempotency key was already used for a different amount or currency." });
        }
        if (row.status !== "pending") {
          await client.query("COMMIT");
          return res.status(409).json({ success: false, code: "CREDIT_CHECKOUT_ALREADY_EXISTS", txRef: row.tx_ref, paymentStatus: row.status });
        }
        if (row.checkout_url) {
          await client.query("COMMIT");
          return res.status(200).json({ success: true, duplicate: true, txRef: row.tx_ref, checkoutUrl: row.checkout_url, paymentStatus: row.status });
        }
        // Reuse the same reference when a prior provider call timed out.
        txRef = row.tx_ref;
      } else {
        txRef = "IRHCF-CREDIT-" + crypto.randomUUID();
        await client.query("INSERT INTO irhcf_credit_checkout_intents (user_id,tx_ref,idempotency_key,currency,amount_minor,purchase_type,plan_id,duration_days) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)", [req.user.id,txRef,key,currency,amountMinor,purchaseType,planId,durationDays]);
      }
      await client.query("COMMIT");
      const response = await fetchImpl("https://api.flutterwave.com/v3/payments", {
        method: "POST",
        headers: { Authorization: "Bearer " + env.FLW_SECRET_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({
          tx_ref: txRef,
          amount: toProviderAmount(amountMinor,currency),
          currency,
          redirect_url: env.FLW_REDIRECT_URL,
          customer: { email },
          customizations: { title: purchaseType === "plan" ? "Nkwasibwe IRHCF Plan" : "Nkwasibwe IRHCF Credits", description: purchaseType === "plan" ? "Upgrade plan for " + durationDays + " days" : "Purchase service credits" },
          meta: { user_id: String(req.user.id), purchase_type: purchaseType === "plan" ? "plan_upgrade" : "service_credits", plan_id: planId ? String(planId) : null }
        }),
        signal: providerTimeoutSignal(15000)
      });
      const payload = await response.json();
      const checkoutUrl = payload?.data?.link;
      if (!response.ok || payload?.status !== "success" || typeof checkoutUrl !== "string" || !checkoutUrl.startsWith("https://")) {
        return res.status(502).json({ success: false, code: "CREDIT_PROVIDER_CHECKOUT_FAILED", error: "Flutterwave did not return a valid hosted checkout URL." });
      }
      await pool.query("UPDATE irhcf_credit_checkout_intents SET checkout_url=$2,updated_at=CURRENT_TIMESTAMP WHERE tx_ref=$1 AND status='pending'", [txRef,checkoutUrl]);
      return res.status(201).json({ success: true, txRef, purchaseType, planId, durationDays, currency, amountMinor, allocation: allocatePaymentMinor(amountMinor,currency), checkoutUrl, paymentStatus: "pending" });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      return res.status(502).json({ success: false, code: "CREDIT_CHECKOUT_FAILED", error: "Could not create a hosted credit checkout." });
    } finally {
      // Hold the per-user idempotency lock until the provider checkout URL is
      // persisted. Transaction-scoped locks were released before the network
      // request and allowed concurrent retries to create duplicate sessions.
      try { await client.query("SELECT pg_advisory_unlock(hashtextextended($1,0))", ["credit:" + req.user.id + ":" + key]); } catch {}
      try { client.release(); } catch {}
    }
  });

  router.get("/refunds", authenticateToken, async (req, res) => {
    try {
      const result = await pool.query(
        "SELECT id,payment_id,currency,gross_minor,credit_minor,provider_refund_id,provider_status,status,reason,created_at,updated_at,completed_at FROM irhcf_credit_refunds WHERE user_id=$1 ORDER BY created_at DESC LIMIT 100",
        [req.user.id]
      );
      return res.json({ success: true, refunds: result.rows });
    } catch {
      return res.status(500).json({ success: false, code: "CREDIT_REFUNDS_LOAD_FAILED", error: "Could not load refund history." });
    }
  });

  router.post("/refunds", authenticateToken, async (req, res) => {
    if (!isCreditsAdmin(req)) return res.status(403).json({ success: false, code: "CREDIT_ADMIN_REQUIRED", error: "Only configured commerce administrators can initiate refunds." });
    if (!isSandboxCheckoutEnabled(env)) return res.status(503).json({ success: false, code: "CREDIT_REFUNDS_DISABLED", error: "Credit refunds are restricted to the explicitly enabled Flutterwave sandbox." });
    const paymentId = safeMinor(req.body?.paymentId);
    const reason = String(req.body?.reason || "").trim();
    if (!paymentId || reason.length < 5 || reason.length > 1000) return res.status(400).json({ success: false, code: "CREDIT_REFUND_INPUT_INVALID", error: "A valid payment ID and refund reason are required." });

    const client = await pool.connect();
    let refund;
    try {
      await client.query("BEGIN");
      const paymentResult = await client.query(
        "SELECT p.id,p.user_id,p.provider_transaction_id,p.currency,p.gross_minor,p.credit_minor,p.status,w.balance_minor FROM irhcf_credit_payments p JOIN irhcf_credit_wallets w ON w.user_id=p.user_id AND w.currency=p.currency WHERE p.id=$1 FOR UPDATE OF p,w",
        [paymentId]
      );
      const payment = paymentResult.rows[0];
      if (!payment || payment.status !== "verified") {
        await client.query("ROLLBACK");
        return res.status(404).json({ success: false, code: "CREDIT_REFUND_PAYMENT_UNAVAILABLE", error: "A verified, not-yet-refunded payment with a wallet balance is required." });
      }
      const existing = await client.query("SELECT id,status,provider_refund_id,provider_status FROM irhcf_credit_refunds WHERE payment_id=$1 FOR UPDATE", [paymentId]);
      if (existing.rows.length) {
        await client.query("COMMIT");
        return res.status(409).json({ success: false, code: "CREDIT_REFUND_ALREADY_EXISTS", refund: existing.rows[0], error: "A refund attempt already exists. Reconcile its provider status; do not submit another refund." });
      }
      const creditMinor = Number(payment.credit_minor);
      const balanceMinor = Number(payment.balance_minor);
      if (!Number.isSafeInteger(creditMinor) || !Number.isSafeInteger(balanceMinor) || balanceMinor < creditMinor) {
        await client.query("ROLLBACK");
        return res.status(409).json({ success: false, code: "CREDIT_REFUND_CREDITS_ALREADY_USED", error: "The user's available credit balance is below the original credit allocation. Manual recovery is required before refunding." });
      }
      const inserted = await client.query(
        "INSERT INTO irhcf_credit_refunds (payment_id,user_id,currency,gross_minor,credit_minor,provider_transaction_id,reason,status) VALUES ($1,$2,$3,$4,$5,$6,$7,'initiating') RETURNING id,payment_id,status",
        [paymentId,Number(payment.user_id),payment.currency,Number(payment.gross_minor),creditMinor,String(payment.provider_transaction_id),reason]
      );
      refund = inserted.rows[0];
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      return res.status(500).json({ success: false, code: "CREDIT_REFUND_RESERVATION_FAILED", error: "Could not reserve the refund safely." });
    } finally {
      client.release();
    }

    try {
      const payment = await pool.query("SELECT provider_transaction_id,gross_minor,currency FROM irhcf_credit_payments WHERE id=$1", [paymentId]);
      const row = payment.rows[0];
      const providerResponse = await fetchImpl("https://api.flutterwave.com/v3/transactions/" + encodeURIComponent(String(row.provider_transaction_id)) + "/refund", {
        method: "POST",
        headers: { Authorization: "Bearer " + env.FLW_SECRET_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({ amount: toProviderAmount(Number(row.gross_minor), row.currency), comments: "IRHCF full credit refund #" + refund.id + ": " + reason }),
        signal: providerTimeoutSignal(15000)
      });
      const payload = await providerResponse.json();
      const data = payload?.data;
      if (!providerResponse.ok || payload?.status !== "success" || !data?.id || Number(data.amount_refunded) !== toProviderAmount(Number(row.gross_minor), row.currency)) {
        await pool.query("UPDATE irhcf_credit_refunds SET status='manual_review',provider_status=$2,provider_payload=$3::jsonb,updated_at=CURRENT_TIMESTAMP WHERE id=$1", [refund.id,String(data?.status || payload?.status || "unknown"),JSON.stringify(payload || {})]);
        return res.status(502).json({ success: false, code: "CREDIT_REFUND_PROVIDER_UNCERTAIN", refundId: refund.id, error: "Flutterwave did not confirm an exact full refund. The reserved credits remain held; reconcile the provider dashboard before any retry." });
      }
      const providerStatus = String(data.status || "unknown").toLowerCase();
      const mappedStatus = providerStatus === "processing" || providerStatus.startsWith("pending") || providerStatus === "completed" ? "processing" :
        ["completed-bank-transfer","completed-momo","completed-mpgs","completed-offline","completed-preauth"].includes(providerStatus) ? "paid" :
        ["failed","cancelled"].includes(providerStatus) ? "failed" : "manual_review";
      await pool.query(
        "UPDATE irhcf_credit_refunds SET provider_refund_id=$2,provider_flw_ref=$3,provider_status=$4,status=$5,provider_payload=$6::jsonb,updated_at=CURRENT_TIMESTAMP WHERE id=$1",
        [refund.id,String(data.id),String(data.flw_ref || ""),providerStatus,mappedStatus === "paid" ? "processing" : mappedStatus,JSON.stringify(payload)]
      );
      if (mappedStatus === "paid") await finalizeVerifiedCreditRefund(pool, { refundId: refund.id, providerData: data });
      if (mappedStatus === "failed") await pool.query("UPDATE irhcf_credit_refunds SET updated_at=CURRENT_TIMESTAMP WHERE id=$1", [refund.id]);
      return res.status(202).json({ success: true, refundId: refund.id, status: mappedStatus, providerStatus, note: providerStatus === "completed" ? "Refund initiated; customer disbursement is not yet confirmed." : "Refund status recorded." });
    } catch (error) {
      await pool.query("UPDATE irhcf_credit_refunds SET status='manual_review',provider_status='unknown',updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='initiating'", [refund.id]);
      return res.status(502).json({ success: false, code: "CREDIT_REFUND_PROVIDER_UNCERTAIN", refundId: refund.id, error: "Refund outcome is uncertain. Credits remain reserved; reconcile Flutterwave before retrying." });
    }
  });

  router.post("/refunds/webhook/flutterwave", async (req, res) => {
    if (!isSandboxCheckoutEnabled(env)) return res.status(503).json({ success: false, code: "CREDIT_REFUND_WEBHOOK_DISABLED" });
    const received = Buffer.from(String(req.get("verif-hash") || ""), "utf8");
    const expected = Buffer.from(String(env.FLW_SECRET_HASH || ""), "utf8");
    if (!expected.length || received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) {
      return res.status(401).json({ success: false, code: "CREDIT_REFUND_WEBHOOK_SIGNATURE_INVALID" });
    }
    const providerRefundId = String(req.body?.data?.id || "");
    if (!/^\d{1,32}$/.test(providerRefundId)) return res.status(400).json({ success: false, code: "CREDIT_REFUND_WEBHOOK_DATA_INVALID" });
    try {
      const verifyResponse = await fetchImpl("https://api.flutterwave.com/v3/refunds/" + encodeURIComponent(providerRefundId), {
        headers: { Authorization: "Bearer " + env.FLW_SECRET_KEY },
        signal: providerTimeoutSignal(15000)
      });
      const verified = await verifyResponse.json();
      const data = verified?.data;
      if (!verifyResponse.ok || verified?.status !== "success" || !data || String(data.id) !== providerRefundId) {
        return res.status(400).json({ success: false, code: "CREDIT_REFUND_NOT_VERIFIED" });
      }
      const found = await pool.query("SELECT id,payment_id,provider_transaction_id,gross_minor,currency FROM irhcf_credit_refunds WHERE provider_refund_id=$1", [providerRefundId]);
      const refundRow = found.rows[0];
      if (!refundRow) return res.status(404).json({ success: false, code: "CREDIT_REFUND_NOT_FOUND" });
      const originalTransactionId = String(data.transaction_id ?? data.TransactionId ?? data.tx_id ?? "");
      const refundMinor = fromProviderAmount(data.amount_refunded ?? data.AmountRefunded, refundRow.currency);
      if (originalTransactionId !== String(refundRow.provider_transaction_id) || refundMinor !== Number(refundRow.gross_minor)) {
        return res.status(409).json({ success: false, code: "CREDIT_REFUND_PROVIDER_MISMATCH" });
      }
      const providerStatus = String(data.status || "").toLowerCase();
      const mappedStatus = ["completed-bank-transfer","completed-momo","completed-mpgs","completed-offline","completed-preauth"].includes(providerStatus) ? "paid" :
        providerStatus === "completed" || providerStatus === "processing" || providerStatus.startsWith("pending") ? "processing" :
        ["failed","cancelled"].includes(providerStatus) ? "failed" : "manual_review";
      await pool.query("UPDATE irhcf_credit_refunds SET provider_status=$2,status=$3,provider_payload=$4::jsonb,updated_at=CURRENT_TIMESTAMP WHERE id=$1", [refundRow.id,providerStatus,mappedStatus === "paid" ? "processing" : mappedStatus,JSON.stringify(data)]);
      if (mappedStatus === "paid") {
        const finalized = await finalizeVerifiedCreditRefund(pool, { refundId: refundRow.id, providerData: data });
        return res.json({ success: true, ...finalized });
      }
      return res.json({ success: true, refundId: refundRow.id, status: mappedStatus, providerStatus });
    } catch {
      return res.status(500).json({ success: false, code: "CREDIT_REFUND_WEBHOOK_PROCESSING_FAILED" });
    }
  });

  router.post("/webhook/flutterwave", async (req, res) => {
    if (!isSandboxCheckoutEnabled(env)) {
      return res.status(503).json({ success: false, code: "CREDIT_WEBHOOK_DISABLED", error: "Credit settlement is disabled outside the explicitly enabled sandbox environment." });
    }
    const received = Buffer.from(String(req.get("verif-hash") || ""), "utf8");
    const expected = Buffer.from(String(env.FLW_SECRET_HASH || ""), "utf8");
    if (!expected.length || received.length !== expected.length || !crypto.timingSafeEqual(received,expected)) {
      return res.status(401).json({ success: false, code: "CREDIT_WEBHOOK_SIGNATURE_INVALID", error: "Invalid payment notification signature." });
    }
    const transactionId = req.body?.data?.id;
    const providerTransactionId = String(transactionId ?? "").trim();
    const txRef = String(req.body?.data?.tx_ref || "").trim();
    if (!/^\d{1,32}$/.test(providerTransactionId) || !txRef || txRef.length > 180 || !String(env.FLW_SECRET_KEY || "").trim() || typeof fetchImpl !== "function") {
      return res.status(400).json({ success: false, code: "CREDIT_WEBHOOK_DATA_INVALID", error: "Payment notification is incomplete." });
    }
    try {
      const response = await fetchImpl("https://api.flutterwave.com/v3/transactions/" + encodeURIComponent(providerTransactionId) + "/verify", {
        headers: { Authorization: "Bearer " + env.FLW_SECRET_KEY },
        signal: providerTimeoutSignal(15000)
      });
      const payload = await response.json();
      const data = payload?.data;
      if (!response.ok || payload?.status !== "success" || !data || String(data.id) !== providerTransactionId || String(data.tx_ref) !== txRef) {
        return res.status(400).json({ success: false, code: "CREDIT_PAYMENT_NOT_VERIFIED", error: "Flutterwave could not verify this payment." });
      }
      const settled = await settleVerifiedCreditTransaction(pool, { txRef, providerTransactionId, data });
      return res.json({ success: true, ...settled });
    } catch (error) {
      return res.status(Number(error?.status) || 500).json({
        success: false,
        code: error?.code || "CREDIT_WEBHOOK_PROCESSING_FAILED",
        error: error?.message || "Could not settle this credit purchase."
      });
    }
  });

  return router;
}

module.exports = { ensureCreditsPurchaseSchema, createCreditsRouter, settleVerifiedCreditTransaction, finalizeVerifiedCreditRefund, toProviderAmount, fromProviderAmount, isSandboxCheckoutEnabled };
