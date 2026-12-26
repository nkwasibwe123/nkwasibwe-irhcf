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
}

function createCreditsRouter({ pool, authenticateToken, fetchImpl = globalThis.fetch, env = process.env } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof authenticateToken !== "function") throw new Error("Credits router requires database and authentication.");
  const router = express.Router();

  router.get("/status", async (req, res) => {
    const missing = [];
    if (!String(env.FLW_SECRET_KEY || "").trim()) missing.push("FLW_SECRET_KEY");
    if (!String(env.FLW_SECRET_HASH || "").trim()) missing.push("FLW_SECRET_HASH");
    if (!/^https:\/\//i.test(String(env.FLW_REDIRECT_URL || ""))) missing.push("FLW_REDIRECT_URL");
    return res.json({
      success: true,
      creditCheckoutAvailable: missing.length === 0,
      provider: "Flutterwave hosted checkout",
      currencyOptions: Array.from(SUPPORTED_CURRENCIES),
      allocation: { userCreditsBps: 2000, developerRevenueBps: 8000 },
      subscriptionsAvailable: false,
      missingConfiguration: missing
    });
  });

  router.get("/status", (req, res) => {
    const missingConfiguration = [];
    if (String(env.IRHCF_CREDITS_CHECKOUT_ENABLED || "").toLowerCase() !== "true") missingConfiguration.push("IRHCF_CREDITS_CHECKOUT_ENABLED=true");
    if (String(env.IRHCF_CREDITS_CHECKOUT_MODE || "").toLowerCase() !== "sandbox") missingConfiguration.push("IRHCF_CREDITS_CHECKOUT_MODE=sandbox");
    if (!String(env.FLW_SECRET_KEY || "").trim()) missingConfiguration.push("FLW_SECRET_KEY");
    if (!String(env.FLW_SECRET_HASH || "").trim()) missingConfiguration.push("FLW_SECRET_HASH");
    if (!/^https:\/\//i.test(String(env.FLW_REDIRECT_URL || ""))) missingConfiguration.push("FLW_REDIRECT_URL (HTTPS)");
    const creditCheckoutAvailable = missingConfiguration.length === 0;
    return res.json({
      success: true,
      provider: "Flutterwave",
      mode: "sandbox-only",
      creditCheckoutAvailable,
      livePaymentsEnabled: false,
      missingConfiguration
    });
  });

  router.get("/status", (req, res) => {
    const enabled = String(env.IRHCF_CREDITS_CHECKOUT_ENABLED || "").toLowerCase() === "true";
    const sandbox = String(env.IRHCF_CREDITS_CHECKOUT_MODE || "").toLowerCase() === "sandbox";
    const missingConfiguration = [];
    if (!enabled) missingConfiguration.push("IRHCF_CREDITS_CHECKOUT_ENABLED");
    if (!sandbox) missingConfiguration.push("IRHCF_CREDITS_CHECKOUT_MODE=sandbox");
    if (!String(env.FLW_SECRET_KEY || "").trim()) missingConfiguration.push("FLW_SECRET_KEY");
    if (!String(env.FLW_SECRET_HASH || "").trim()) missingConfiguration.push("FLW_SECRET_HASH");
    if (!/^https:\/\//i.test(String(env.FLW_REDIRECT_URL || ""))) missingConfiguration.push("FLW_REDIRECT_URL");
    return res.json({
      success: true,
      creditCheckoutAvailable: missingConfiguration.length === 0,
      checkoutMode: sandbox ? "sandbox" : "disabled",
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

  router.get("/plans", async (req, res) => {
    return res.json({ success: true, plans: [], subscriptionsEnabled: false, message: "Subscription plans are not yet configured. Credit purchases are separate from plan upgrades." });
  });

  router.post("/checkout", authenticateToken, async (req, res) => {
    if (String(env.IRHCF_CREDITS_CHECKOUT_ENABLED || "").toLowerCase() !== "true" || String(env.IRHCF_CREDITS_CHECKOUT_MODE || "").toLowerCase() !== "sandbox") {
      return res.status(503).json({ success: false, code: "CREDIT_CHECKOUT_DISABLED", error: "Credit checkout is disabled. Enable only in a dedicated Flutterwave sandbox environment after configuration and tests." });
    }
    if (!String(env.FLW_SECRET_KEY || "").trim() || !String(env.FLW_SECRET_HASH || "").trim() ||
        !/^https:\/\//i.test(String(env.FLW_REDIRECT_URL || "")) || typeof fetchImpl !== "function") {
      return res.status(503).json({ success: false, code: "CREDIT_CHECKOUT_NOT_CONFIGURED", error: "Credit checkout is disabled until Flutterwave sandbox settings are configured." });
    }
    const amountMinor = safeMinor(req.body?.amountMinor);
    const currency = String(req.body?.currency || "").toUpperCase();
    const key = String(req.get("Idempotency-Key") || "").trim();
    if (!amountMinor || !SUPPORTED_CURRENCIES.has(currency) || !/^[A-Za-z0-9._:-]{16,128}$/.test(key)) {
      return res.status(400).json({ success: false, code: "CREDIT_CHECKOUT_INPUT_INVALID", error: "Provide a positive amountMinor, supported currency and a unique Idempotency-Key." });
    }
    try { allocatePaymentMinor(amountMinor, currency); }
    catch { return res.status(400).json({ success: false, code: "CREDIT_AMOUNT_TOO_SMALL", error: "The amount is too small to allocate a positive 20% credit share." }); }

    const client = typeof pool.connect === "function" ? await pool.connect() : null;
    if (!client) return res.status(503).json({ success: false, code: "CREDIT_DB_TRANSACTION_REQUIRED", error: "Secure checkout requires database transactions." });
    let txRef;
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))", ["credit:" + req.user.id + ":" + key]);
      const existing = await client.query("SELECT id,tx_ref,currency,amount_minor,status,checkout_url FROM irhcf_credit_checkout_intents WHERE user_id=$1 AND idempotency_key=$2 FOR UPDATE", [req.user.id,key]);
      const email = String(req.user.email || "").trim();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) { await client.query("ROLLBACK"); return res.status(400).json({ success: false, code: "VERIFIED_EMAIL_REQUIRED", error: "Add a valid email address before purchasing credits." }); }
      if (existing.rows.length) {
        const row = existing.rows[0];
        if (row.currency !== currency || Number(row.amount_minor) !== amountMinor) {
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
        await client.query("INSERT INTO irhcf_credit_checkout_intents (user_id,tx_ref,idempotency_key,currency,amount_minor) VALUES ($1,$2,$3,$4,$5)", [req.user.id,txRef,key,currency,amountMinor]);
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
          customizations: { title: "Nkwasibwe IRHCF Credits", description: "Purchase service credits" },
          meta: { user_id: String(req.user.id), purchase_type: "service_credits" }
        }),
        signal: providerTimeoutSignal(15000)
      });
      const payload = await response.json();
      const checkoutUrl = payload?.data?.link;
      if (!response.ok || payload?.status !== "success" || typeof checkoutUrl !== "string" || !checkoutUrl.startsWith("https://")) {
        return res.status(502).json({ success: false, code: "CREDIT_PROVIDER_CHECKOUT_FAILED", error: "Flutterwave did not return a valid hosted checkout URL." });
      }
      await pool.query("UPDATE irhcf_credit_checkout_intents SET checkout_url=$2,updated_at=CURRENT_TIMESTAMP WHERE tx_ref=$1 AND status='pending'", [txRef,checkoutUrl]);
      return res.status(201).json({ success: true, txRef, currency, amountMinor, allocation: allocatePaymentMinor(amountMinor,currency), checkoutUrl, paymentStatus: "pending" });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      return res.status(502).json({ success: false, code: "CREDIT_CHECKOUT_FAILED", error: "Could not create a hosted credit checkout." });
    } finally {
      try { client.release(); } catch {}
    }
  });

  router.post("/webhook/flutterwave", async (req, res) => {
    if (String(env.IRHCF_CREDITS_CHECKOUT_ENABLED || "").toLowerCase() !== "true" || String(env.IRHCF_CREDITS_CHECKOUT_MODE || "").toLowerCase() !== "sandbox") {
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
    if (!/^\\d{1,32}$/.test(providerTransactionId) || !txRef || txRef.length > 180 || !String(env.FLW_SECRET_KEY || "").trim() || typeof fetchImpl !== "function") {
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
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const intentResult = await client.query("SELECT id,user_id,tx_ref,currency,amount_minor,status,provider_transaction_id FROM irhcf_credit_checkout_intents WHERE tx_ref=$1 FOR UPDATE", [txRef]);
        const intent = intentResult.rows[0];
        if (!intent) { await client.query("ROLLBACK"); return res.status(404).json({ success: false, code: "CREDIT_INTENT_NOT_FOUND", error: "Credit purchase was not found." }); }
        if (intent.status === "paid") {
          if (String(intent.provider_transaction_id) !== providerTransactionId) { await client.query("ROLLBACK"); return res.status(409).json({ success: false, code: "CREDIT_PAYMENT_REFERENCE_CONFLICT", error: "This purchase reference was already settled by a different provider transaction." }); }
          await client.query("COMMIT");
          return res.json({ success: true, duplicate: true, paymentStatus: "paid" });
        }
        if (intent.status !== "pending" || data.status !== "successful") { await client.query("ROLLBACK"); return res.status(409).json({ success: false, code: "CREDIT_PAYMENT_NOT_PENDING", error: "This credit purchase is not awaiting a successful payment." }); }
        const verifiedMinor = fromProviderAmount(data.amount,data.currency);
        if (String(data.currency) !== intent.currency || verifiedMinor !== Number(intent.amount_minor)) {
          await client.query("ROLLBACK");
          return res.status(400).json({ success: false, code: "CREDIT_PAYMENT_MISMATCH", error: "Verified payment amount or currency does not match the purchase." });
        }
        await client.query("COMMIT");
        const settled = await applyVerifiedCreditPayment(pool, {
          userId: Number(intent.user_id), txRef, provider: "flutterwave",
          providerTransactionId, currency: intent.currency,
          amountMinor: Number(intent.amount_minor),
          audit: { providerStatus: data.status, verifiedTransactionId: String(transactionId) }
        });
        await pool.query("UPDATE irhcf_credit_checkout_intents SET status='paid',provider_transaction_id=$2,paid_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE tx_ref=$1 AND status='pending'", [txRef,providerTransactionId]);
        return res.json({ success: true, duplicate: !settled.applied, paymentStatus: "paid", creditsAddedMinor: settled.creditMinor, developerRevenueMinor: settled.developerMinor, currency: settled.currency });
      } catch (error) {
        try { await client.query("ROLLBACK"); } catch {}
        throw error;
      } finally { client.release(); }
    } catch {
      return res.status(500).json({ success: false, code: "CREDIT_WEBHOOK_PROCESSING_FAILED", error: "Could not settle this credit purchase." });
    }
  });

  return router;
}

module.exports = { ensureCreditsPurchaseSchema, createCreditsRouter, toProviderAmount, fromProviderAmount };
