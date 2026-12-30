"use strict";

const crypto = require("node:crypto");
const express = require("express");
const { quotePremiumTask } = require("../core/premium-pricing");
const {
  getTestConfig,
  createTestCheckout,
  verifyWebhookSignature,
  verifyTestTransaction
} = require("../integrations/flutterwave-test-provider");

async function ensureFlutterwaveSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS premium_task_quotes (
      id TEXT PRIMARY KEY,
      user_id INTEGER NOT NULL,
      task_id INTEGER,
      currency TEXT NOT NULL,
      service_cost_minor BIGINT NOT NULL,
      total_price_minor BIGINT NOT NULL,
      developer_share_minor BIGINT NOT NULL,
      service_fund_share_minor BIGINT NOT NULL,
      status TEXT NOT NULL DEFAULT 'quoted',
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      accepted_at TIMESTAMPTZ
    );
    ALTER TABLE premium_task_quotes ADD COLUMN IF NOT EXISTS accepted_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS idx_premium_task_quotes_user_created
      ON premium_task_quotes(user_id, created_at DESC);
  `);
}

/**
 * Internal-only quote creation. Call this from the trusted task-cost metering
 * path; never accept serviceCostMinor directly from an untrusted browser.
 */
async function createPremiumQuote(pool, {
  userId,
  taskId = null,
  serviceCostMinor,
  currency = "RWF",
  ttlMinutes = 30
} = {}) {
  if (!pool || !userId) throw new Error("Database pool and authenticated user are required.");
  const quoteId = crypto.randomUUID();
  const quote = quotePremiumTask({
    serviceCostMinor,
    currency,
    quoteId,
    pricingVersion: 1
  });
  const ttl = Math.min(120, Math.max(5, Math.trunc(Number(ttlMinutes) || 30)));
  const result = await pool.query(
    `INSERT INTO premium_task_quotes
      (id,user_id,task_id,currency,service_cost_minor,total_price_minor,
       developer_share_minor,service_fund_share_minor,status,expires_at)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'quoted',CURRENT_TIMESTAMP + ($9 * INTERVAL '1 minute'))
     RETURNING *`,
    [
      quoteId, userId, taskId, quote.currency, quote.serviceCostMinor,
      quote.totalPriceMinor, quote.developerShareMinor,
      quote.serviceFundShareMinor, ttl
    ]
  );
  return result.rows[0];
}

function createFlutterwaveRouter({ pool, authenticateToken, env = process.env, fetchImpl = fetch } = {}) {
  if (!pool || typeof authenticateToken !== "function") {
    throw new Error("Flutterwave router requires a database pool and authentication middleware.");
  }
  const router = express.Router();

  router.post("/checkout", authenticateToken, async (req, res) => {
    try {
      // Test-only configuration check happens before any provider request.
      const config = getTestConfig(env);
      const quoteId = String(req.body?.quoteId || "").trim();
      const idempotencyKey = String(req.get("Idempotency-Key") || "").trim();
      if (!quoteId || !/^[A-Za-z0-9._:-]{16,200}$/.test(idempotencyKey)) {
        return res.status(400).json({ success: false, code: "QUOTE_OR_IDEMPOTENCY_REQUIRED" });
      }
      const customerEmail = String(req.user.email || "").trim();
      const redirectUrl = String(env.FLW_TEST_REDIRECT_URL || "").trim();
      if (!customerEmail) return res.status(400).json({ success: false, code: "CUSTOMER_EMAIL_REQUIRED" });
      if (!redirectUrl.startsWith("https://")) {
        return res.status(503).json({ success: false, code: "FLW_TEST_REDIRECT_URL_REQUIRED" });
      }
      const found = await pool.query(
        `SELECT * FROM premium_task_quotes
         WHERE id=$1 AND user_id=$2 AND status='quoted' AND expires_at > CURRENT_TIMESTAMP
         LIMIT 1`,
        [quoteId, req.user.id]
      );
      if (!found.rows.length) {
        return res.status(404).json({ success: false, code: "PREMIUM_QUOTE_NOT_FOUND_OR_EXPIRED" });
      }
      const quote = found.rows[0];
      if (req.body?.confirmQuote !== true || Number(req.body?.confirmedAmount) !== Number(quote.total_price_minor)) {
        return res.status(409).json({
          success: false,
          code: "EXPLICIT_QUOTE_CONFIRMATION_REQUIRED",
          amount: Number(quote.total_price_minor),
          currency: quote.currency
        });
      }
      const existing = await pool.query(
        "SELECT * FROM financial_transactions WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1",
        [req.user.id, idempotencyKey]
      );
      if (existing.rows.length) {
        const prior = existing.rows[0];
        // An idempotency key may only replay the checkout for the same quote.
        if (String(prior.metadata?.quoteId || "") !== String(quote.id)) {
          return res.status(409).json({ success: false, code: "IDEMPOTENCY_KEY_ALREADY_USED" });
        }
        const checkoutUrl = prior.metadata?.checkoutUrl;
        if (checkoutUrl) return res.json({ success: true, transactionId: prior.id, checkoutUrl, mode: "test", reused: true });
        return res.status(409).json({ success: false, code: "CHECKOUT_ALREADY_PROCESSING" });
      }

      const accepted = await pool.query(
        `UPDATE premium_task_quotes
         SET status='checkout_pending',accepted_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP
         WHERE id=$1 AND user_id=$2 AND status='quoted' AND expires_at > CURRENT_TIMESTAMP
         RETURNING id`,
        [quote.id, req.user.id]
      );
      if (!accepted.rows.length) return res.status(409).json({ success: false, code: "QUOTE_ALREADY_ACCEPTED_OR_EXPIRED" });

      const txRef = "IRHCF-" + crypto.randomUUID();
      const inserted = await pool.query(
        `INSERT INTO financial_transactions
          (user_id,direction,action,provider,amount,currency,status,idempotency_key,metadata)
         VALUES ($1,'inbound','request_payment','flutterwave_test',$2,$3,'pending',$4,$5::jsonb)
         ON CONFLICT (user_id,idempotency_key) DO NOTHING
         RETURNING *`,
        [
          req.user.id,
          Number(quote.total_price_minor),
          quote.currency,
          idempotencyKey,
          JSON.stringify({
            quoteId: quote.id,
            txRef,
            serviceCostMinor: Number(quote.service_cost_minor),
            developerShareMinor: Number(quote.developer_share_minor),
            serviceFundShareMinor: Number(quote.service_fund_share_minor),
            allocation: { developerPercent: 80, serviceFundPercent: 20 },
            mode: "test"
          })
        ]
      );
      if (!inserted.rows.length) {
        await pool.query(
          "UPDATE premium_task_quotes SET status='quoted',accepted_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND user_id=$2 AND status='checkout_pending'",
          [quote.id, req.user.id]
        );
        return res.status(409).json({ success: false, code: "CHECKOUT_ALREADY_PROCESSING" });
      }

      let checkout;
      try {
        checkout = await createTestCheckout({
          amount: Number(quote.total_price_minor),
          currency: quote.currency,
          txRef,
          redirectUrl,
          customer: { email: customerEmail, name: req.user.name },
          quoteId: quote.id,
          fetchImpl,
          env: { ...env, FLW_TEST_SECRET_KEY: config.secretKey }
        });
      } catch (providerError) {
        await pool.query(
          "UPDATE financial_transactions SET status='failed',error=$2,updated_at=CURRENT_TIMESTAMP WHERE id=$1",
          [inserted.rows[0].id, String(providerError?.message || providerError).slice(0, 1000)]
        );
        await pool.query(
          "UPDATE premium_task_quotes SET status='quoted',accepted_at=NULL,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='checkout_pending'",
          [quote.id]
        );
        throw providerError;
      }
      await pool.query(
        "UPDATE financial_transactions SET status='submitted',metadata=metadata || $2::jsonb,updated_at=CURRENT_TIMESTAMP WHERE id=$1",
        [inserted.rows[0].id, JSON.stringify({ checkoutUrl: checkout.checkoutUrl })]
      );
      return res.status(201).json({
        success: true,
        transactionId: inserted.rows[0].id,
        checkoutUrl: checkout.checkoutUrl,
        amount: Number(quote.total_price_minor),
        currency: quote.currency,
        allocation: {
          developerShare: Number(quote.developer_share_minor),
          serviceFundShare: Number(quote.service_fund_share_minor)
        },
        mode: "test"
      });
    } catch (error) {
      console.error("[FLUTTERWAVE_TEST] Checkout failed:", String(error?.message || error).slice(0, 300));
      return res.status(error?.code === "FLUTTERWAVE_LIVE_KEY_BLOCKED" ? 403 : 503).json({
        success: false,
        code: error?.code || "FLUTTERWAVE_TEST_CHECKOUT_FAILED",
        error: "Test checkout could not be created."
      });
    }
  });

  async function verifyAndSettle({ transactionId, txRef }) {
    const found = await pool.query(
      `SELECT * FROM financial_transactions
       WHERE provider='flutterwave_test' AND metadata->>'txRef'=$1 LIMIT 1`,
      [txRef]
    );
    if (!found.rows.length) throw Object.assign(new Error("Payment reference not found."), { code: "PAYMENT_REFERENCE_NOT_FOUND" });
    const tx = found.rows[0];
    const verified = await verifyTestTransaction({
      transactionId,
      expectedTxRef: txRef,
      expectedAmount: Number(tx.amount),
      expectedCurrency: tx.currency,
      fetchImpl,
      env
    });
    await pool.query(
      `UPDATE financial_transactions
       SET status='succeeded',provider_reference=$2,updated_at=CURRENT_TIMESTAMP,
           metadata=metadata || $3::jsonb
       WHERE id=$1 AND status IN ('pending','submitted')`,
      [tx.id, String(transactionId), JSON.stringify({ verified: true, verifiedAt: new Date().toISOString() })]
    );
    await pool.query(
      "UPDATE premium_task_quotes SET status='paid',updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND user_id=$2",
      [tx.metadata.quoteId, tx.user_id]
    );
    return verified;
  }

  router.post("/webhook", async (req, res) => {
    if (!verifyWebhookSignature(req.get("verif-hash"), env)) {
      return res.status(401).json({ success: false, code: "FLUTTERWAVE_WEBHOOK_SIGNATURE_INVALID" });
    }
    try {
      const data = req.body?.data || {};
      const txRef = String(data.tx_ref || "").trim();
      const transactionId = String(data.id || "").trim();
      if (!txRef || !/^\d+$/.test(transactionId)) {
        return res.status(400).json({ success: false, code: "FLUTTERWAVE_WEBHOOK_PAYLOAD_INVALID" });
      }
      await verifyAndSettle({ transactionId, txRef });
      return res.status(200).json({ success: true });
    } catch (error) {
      console.error("[FLUTTERWAVE_TEST] Webhook verification failed:", String(error?.message || error).slice(0, 300));
      return res.status(400).json({ success: false, code: error?.code || "FLUTTERWAVE_WEBHOOK_VERIFICATION_FAILED" });
    }
  });

  router.get("/verify", authenticateToken, async (req, res) => {
    try {
      const txRef = String(req.query.tx_ref || "").trim();
      const transactionId = String(req.query.transaction_id || "").trim();
      if (!txRef || !/^\d+$/.test(transactionId)) {
        return res.status(400).json({ success: false, code: "FLUTTERWAVE_RETURN_PARAMS_INVALID" });
      }
      const owned = await pool.query(
        "SELECT id FROM financial_transactions WHERE user_id=$1 AND provider='flutterwave_test' AND metadata->>'txRef'=$2 LIMIT 1",
        [req.user.id, txRef]
      );
      if (!owned.rows.length) return res.status(404).json({ success: false, code: "PAYMENT_REFERENCE_NOT_FOUND" });
      const result = await verifyAndSettle({ transactionId, txRef });
      return res.json({ success: true, payment: result, mode: "test" });
    } catch (error) {
      return res.status(400).json({ success: false, code: error?.code || "FLUTTERWAVE_RETURN_VERIFICATION_FAILED" });
    }
  });

  return router;
}

module.exports = { ensureFlutterwaveSchema, createPremiumQuote, createFlutterwaveRouter };
