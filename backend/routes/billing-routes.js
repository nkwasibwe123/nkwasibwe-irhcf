"use strict";

const express = require("express");
const crypto = require("node:crypto");
const { recordDeveloperRevenue, resolveDeveloperUserId } = require("../core/developer-revenue-wallet");
const { grantCustomerUsageCredits } = require("../core/customer-usage-wallet");

const ZERO_DECIMAL = new Set(["RWF", "UGX", "XAF", "XOF", "JPY"]);

function fromProviderAmount(amount, currency) {
  const multiplier = ZERO_DECIMAL.has(String(currency).toUpperCase()) ? 1 : 100;
  const value = Number(amount) * multiplier;
  return Number.isSafeInteger(Math.round(value)) ? Math.round(value) : null;
}

function toProviderAmount(amountMinor, currency) {
  return ZERO_DECIMAL.has(String(currency).toUpperCase()) ? amountMinor : amountMinor / 100;
}

function getUsagePackages(env = process.env) {
  let raw;
  try { raw = JSON.parse(String(env.IRHCF_USAGE_PACKAGES_JSON || "[]")); }
  catch { return []; }
  if (!Array.isArray(raw)) return [];
  return raw.filter(item =>
    item && /^[a-zA-Z0-9_-]{2,40}$/.test(String(item.id || "")) &&
    Number.isSafeInteger(Number(item.amountMinor)) && Number(item.amountMinor) > 0 &&
    /^[A-Z]{3}$/.test(String(item.currency || "").toUpperCase()) &&
    Number.isSafeInteger(Number(item.units)) && Number(item.units) > 0 &&
    String(item.label || "").trim().length > 0
  ).map(item => ({
    id: String(item.id),
    label: String(item.label).trim().slice(0, 80),
    amountMinor: Number(item.amountMinor),
    currency: String(item.currency).toUpperCase(),
    units: Number(item.units)
  }));
}

async function ensureBillingPurchaseSchema(pool) {
  await pool.query(
    "CREATE TABLE IF NOT EXISTS customer_app_purchases (" +
    "id BIGSERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT, " +
    "tx_ref TEXT NOT NULL UNIQUE, package_id TEXT NOT NULL, currency TEXT NOT NULL CHECK(currency ~ '^[A-Z]{3}$'), " +
    "amount_minor BIGINT NOT NULL CHECK(amount_minor > 0), usage_units BIGINT NOT NULL CHECK(usage_units > 0), " +
    "status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','paid','failed','cancelled')), " +
    "provider TEXT NOT NULL DEFAULT 'flutterwave', provider_transaction_id TEXT UNIQUE, checkout_url TEXT, " +
    "idempotency_key TEXT NOT NULL UNIQUE, created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP, paid_at TIMESTAMPTZ); " +
    "CREATE INDEX IF NOT EXISTS idx_customer_app_purchases_user_created ON customer_app_purchases(user_id,created_at DESC);"
  );
}

function createBillingRouter({ pool, authenticateToken, env = process.env, fetchImpl = global.fetch } = {}) {
  if (!pool || typeof authenticateToken !== "function") {
    throw new Error("Billing router requires pool and authentication middleware.");
  }
  const router = express.Router();

  router.get("/packages", authenticateToken, (_req, res) => {
    const packages = getUsagePackages(env).map(({ id, label, amountMinor, currency, units }) => ({
      id, label, amountMinor, currency, units
    }));
    return res.json({ success: true, packages });
  });

  router.post("/checkout", authenticateToken, async (req, res) => {
    const packages = getUsagePackages(env);
    const selected = packages.find(item => item.id === String(req.body?.packageId || ""));
    if (!selected) return res.status(400).json({ success: false, code: "USAGE_PACKAGE_UNAVAILABLE", error: "Choose an available usage package." });
    if (!env.FLW_SECRET_KEY || !env.FLW_SECRET_HASH || !env.FLW_REDIRECT_URL || !fetchImpl ||
        !/^[^s@]+@[^s@]+.[^s@]+$/.test(String(req.user?.email || ""))) {
      return res.status(503).json({ success: false, code: "BILLING_NOT_CONFIGURED", error: "Secure hosted checkout is not yet available for this account." });
    }
    if (!resolveDeveloperUserId(env)) {
      return res.status(503).json({ success: false, code: "BILLING_OWNER_NOT_CONFIGURED", error: "Paid checkout is temporarily unavailable." });
    }
    const idempotencyKey = String(req.get("Idempotency-Key") || "").trim();
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) {
      return res.status(400).json({ success: false, code: "IDEMPOTENCY_KEY_REQUIRED", error: "A valid Idempotency-Key is required." });
    }
    const userId = Number(req.user?.id);
    if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(401).json({ success: false, error: "Authentication required." });
    let purchase;
    try {
      const prior = await pool.query(
        "SELECT id,tx_ref,status,currency,amount_minor,usage_units,checkout_url,package_id FROM customer_app_purchases WHERE user_id=$1 AND idempotency_key=$2",
        [userId, idempotencyKey]
      );
      if (prior.rows[0]) {
        const row = prior.rows[0];
        if (row.package_id !== selected.id) return res.status(409).json({ success: false, code: "IDEMPOTENCY_CONFLICT", error: "This checkout key was already used for another package." });
        if (row.checkout_url && row.status === "pending") return res.json({ success: true, purchaseId: Number(row.id), checkoutUrl: row.checkout_url, paymentStatus: "pending" });
        if (row.status === "paid") return res.json({ success: true, purchaseId: Number(row.id), paymentStatus: "paid" });
        return res.status(409).json({ success: false, code: "CHECKOUT_ALREADY_USED", error: "Create a new checkout request." });
      }
      const txRef = "irhcf-" + crypto.randomUUID();
      const inserted = await pool.query(
        "INSERT INTO customer_app_purchases(user_id,tx_ref,package_id,currency,amount_minor,usage_units,idempotency_key) " +
        "VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id,tx_ref",
        [userId, txRef, selected.id, selected.currency, selected.amountMinor, selected.units, idempotencyKey]
      );
      purchase = inserted.rows[0];
    } catch (_) {
      return res.status(500).json({ success: false, code: "PURCHASE_CREATE_FAILED", error: "Could not prepare checkout." });
    }
    try {
      const response = await fetchImpl("https://api.flutterwave.com/v3/payments", {
        method: "POST",
        headers: { Authorization: "Bearer " + env.FLW_SECRET_KEY, "Content-Type": "application/json" },
        body: JSON.stringify({
          tx_ref: purchase.tx_ref,
          amount: toProviderAmount(selected.amountMinor, selected.currency),
          currency: selected.currency,
          redirect_url: env.FLW_REDIRECT_URL,
          customer: { email: String(req.user.email).trim() },
          customizations: { title: "Nkwasibwe IRHCF", description: selected.label },
          meta: { purchase_id: String(purchase.id), user_id: String(userId), package_id: selected.id }
        })
      });
      const payload = await response.json();
      const checkoutUrl = payload?.data?.link;
      if (!response.ok || payload?.status !== "success" || typeof checkoutUrl !== "string" || !checkoutUrl.startsWith("https://")) {
        await pool.query("UPDATE customer_app_purchases SET status='failed' WHERE id=$1 AND status='pending'", [purchase.id]);
        return res.status(502).json({ success: false, code: "CHECKOUT_PROVIDER_FAILED", error: "The payment provider could not create secure checkout." });
      }
      await pool.query("UPDATE customer_app_purchases SET checkout_url=$2 WHERE id=$1 AND status='pending'", [purchase.id, checkoutUrl]);
      return res.status(201).json({
        success: true, purchaseId: Number(purchase.id), checkoutUrl,
        package: { id: selected.id, label: selected.label, amountMinor: selected.amountMinor, currency: selected.currency, units: selected.units },
        paymentStatus: "pending"
      });
    } catch (_) {
      await pool.query("UPDATE customer_app_purchases SET status='failed' WHERE id=$1 AND status='pending'", [purchase.id]).catch(() => {});
      return res.status(502).json({ success: false, code: "CHECKOUT_PROVIDER_UNAVAILABLE", error: "The payment provider could not be reached. No payment was confirmed." });
    }
  });

  router.post("/webhook/flutterwave", async (req, res) => {
    const received = Buffer.from(String(req.get("verif-hash") || ""), "utf8");
    const expected = Buffer.from(String(env.FLW_SECRET_HASH || ""), "utf8");
    if (!expected.length || received.length !== expected.length || !crypto.timingSafeEqual(received, expected)) {
      return res.status(401).json({ success: false, code: "WEBHOOK_SIGNATURE_INVALID" });
    }
    const transactionId = req.body?.data?.id;
    const txRef = String(req.body?.data?.tx_ref || "");
    if (!transactionId || !txRef || !env.FLW_SECRET_KEY || !fetchImpl) {
      return res.status(400).json({ success: false, code: "WEBHOOK_DATA_INVALID" });
    }
    try {
      const verifiedResponse = await fetchImpl("https://api.flutterwave.com/v3/transactions/" + encodeURIComponent(String(transactionId)) + "/verify", {
        headers: { Authorization: "Bearer " + env.FLW_SECRET_KEY }
      });
      const verified = await verifiedResponse.json();
      const data = verified?.data;
      if (!verifiedResponse.ok || verified?.status !== "success" || !data ||
          String(data.id) !== String(transactionId) || String(data.tx_ref) !== txRef) {
        return res.status(400).json({ success: false, code: "PAYMENT_NOT_VERIFIED" });
      }
      const result = await pool.query(
        "SELECT id,user_id,status,currency,amount_minor,usage_units FROM customer_app_purchases WHERE tx_ref=$1",
        [txRef]
      );
      const purchase = result.rows[0];
      if (!purchase) return res.status(404).json({ success: false, code: "PURCHASE_NOT_FOUND" });
      if (purchase.status === "paid") return res.json({ success: true, duplicate: true });
      if (data.status !== "successful") return res.status(400).json({ success: false, code: "PAYMENT_NOT_SUCCESSFUL" });
      const paidMinor = fromProviderAmount(data.amount, data.currency);
      if (String(data.currency).toUpperCase() !== purchase.currency || paidMinor !== Number(purchase.amount_minor)) {
        return res.status(400).json({ success: false, code: "PAYMENT_MISMATCH" });
      }
      await recordDeveloperRevenue(pool, {
        purchaseId: Number(purchase.id),
        providerTransactionId: String(transactionId),
        currency: purchase.currency,
        grossMinor: Number(purchase.amount_minor),
        env
      });
      await grantCustomerUsageCredits(pool, {
        userId: Number(purchase.user_id),
        purchaseReference: txRef,
        idempotencyKey: "usage-grant:" + String(purchase.id),
        units: Number(purchase.usage_units),
        metadata: { provider: "flutterwave", providerTransactionId: String(transactionId) }
      });
      const updated = await pool.query(
        "UPDATE customer_app_purchases SET status='paid',provider_transaction_id=$2,paid_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='pending'",
        [purchase.id, String(transactionId)]
      );
      if (!updated.rowCount && purchase.status !== "paid") {
        const check = await pool.query("SELECT status,provider_transaction_id FROM customer_app_purchases WHERE id=$1", [purchase.id]);
        if (check.rows[0]?.status !== "paid" || String(check.rows[0]?.provider_transaction_id) !== String(transactionId)) {
          return res.status(409).json({ success: false, code: "PURCHASE_STATE_CONFLICT" });
        }
      }
      return res.json({ success: true, paymentStatus: "paid" });
    } catch (_) {
      return res.status(500).json({ success: false, code: "WEBHOOK_PROCESSING_FAILED", error: "Payment is verified but credit allocation needs retry." });
    }
  });

  return router;
}

module.exports = {
  fromProviderAmount,
  toProviderAmount,
  getUsagePackages,
  ensureBillingPurchaseSchema,
  createBillingRouter
};
