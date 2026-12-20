"use strict";

const express = require("express");

const RFQ_CURRENCIES = new Set(["RWF","USD","EUR","GBP","KES","UGX","TZS","NGN","ZAR"]);
const MAX_RFQ_QUANTITY = 10000000;

function cleanText(value, max) {
  return String(value ?? "").trim().slice(0, max);
}

function ensureMarketplaceExpansionSchema(pool) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL pool is required.");
  return pool.query(`
    CREATE TABLE IF NOT EXISTS marketplace_rfqs (
      id BIGSERIAL PRIMARY KEY,
      buyer_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      title TEXT NOT NULL CHECK (length(trim(title)) BETWEEN 5 AND 160),
      description TEXT NOT NULL CHECK (length(trim(description)) BETWEEN 20 AND 5000),
      category TEXT NOT NULL CHECK (length(trim(category)) BETWEEN 2 AND 80),
      quantity BIGINT NOT NULL CHECK (quantity BETWEEN 1 AND 10000000),
      currency TEXT NOT NULL CHECK (currency IN ('RWF','USD','EUR','GBP','KES','UGX','TZS','NGN','ZAR')),
      target_unit_price_minor BIGINT CHECK (target_unit_price_minor IS NULL OR target_unit_price_minor > 0),
      destination_country TEXT NOT NULL CHECK (length(trim(destination_country)) BETWEEN 2 AND 100),
      needed_by DATE,
      status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','closed','cancelled')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_rfqs_open ON marketplace_rfqs(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_marketplace_rfqs_buyer ON marketplace_rfqs(buyer_user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS marketplace_rfq_quotes (
      id BIGSERIAL PRIMARY KEY,
      rfq_id BIGINT NOT NULL REFERENCES marketplace_rfqs(id) ON DELETE CASCADE,
      seller_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor > 0),
      currency TEXT NOT NULL CHECK (currency IN ('RWF','USD','EUR','GBP','KES','UGX','TZS','NGN','ZAR')),
      minimum_quantity BIGINT NOT NULL CHECK (minimum_quantity BETWEEN 1 AND 10000000),
      lead_time_days INTEGER NOT NULL CHECK (lead_time_days BETWEEN 0 AND 3650),
      delivery_terms TEXT NOT NULL DEFAULT '' CHECK (length(delivery_terms) <= 1000),
      notes TEXT NOT NULL DEFAULT '' CHECK (length(notes) <= 2000),
      expires_at TIMESTAMPTZ,
      status TEXT NOT NULL DEFAULT 'submitted' CHECK (status IN ('submitted','withdrawn','accepted','rejected','expired')),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (rfq_id, seller_user_id)
    );
    CREATE INDEX IF NOT EXISTS idx_marketplace_rfq_quotes_seller ON marketplace_rfq_quotes(seller_user_id, status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_marketplace_rfq_quotes_rfq ON marketplace_rfq_quotes(rfq_id, status, created_at DESC);
  `);
}

function createMarketplaceExpansionRouter({ pool, authenticateToken, now = () => new Date() } = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL pool is required.");
  if (typeof authenticateToken !== "function") throw new TypeError("Authentication middleware is required.");
  const router = express.Router();
  router.use(authenticateToken);

  router.post("/rfqs", async (req, res) => {
    const title = cleanText(req.body?.title, 160);
    const description = cleanText(req.body?.description, 5000);
    const category = cleanText(req.body?.category, 80);
    const destinationCountry = cleanText(req.body?.destinationCountry, 100);
    const quantity = Number(req.body?.quantity);
    const currency = cleanText(req.body?.currency, 3).toUpperCase();
    const targetPrice = req.body?.targetUnitPriceMinor == null || req.body?.targetUnitPriceMinor === ""
      ? null : Number(req.body.targetUnitPriceMinor);
    const neededBy = req.body?.neededBy ? cleanText(req.body.neededBy, 10) : null;
    const neededByDate = neededBy ? new Date(neededBy + "T00:00:00.000Z") : null;
    if (title.length < 5 || description.length < 20 || category.length < 2 ||
        destinationCountry.length < 2 || !Number.isSafeInteger(quantity) ||
        quantity < 1 || quantity > MAX_RFQ_QUANTITY || !RFQ_CURRENCIES.has(currency) ||
        (targetPrice !== null && (!Number.isSafeInteger(targetPrice) || targetPrice < 1)) ||
        (neededBy && (!/^\d{4}-\d{2}-\d{2}$/.test(neededBy) || !Number.isFinite(neededByDate.getTime()) || neededByDate.toISOString().slice(0,10) !== neededBy))) {
      return res.status(400).json({ success: false, code: "RFQ_INPUT_INVALID", error: "Enter a valid request title, specification, category, quantity, currency and destination." });
    }
    try {
      const result = await pool.query(
        "INSERT INTO marketplace_rfqs (buyer_user_id,title,description,category,quantity,currency,target_unit_price_minor,destination_country,needed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,buyer_user_id,title,description,category,quantity,currency,target_unit_price_minor,destination_country,needed_by,status,created_at",
        [req.user.id,title,description,category,quantity,currency,targetPrice,destinationCountry,neededBy]
      );
      return res.status(201).json({ success: true, rfq: result.rows[0] });
    } catch {
      return res.status(500).json({ success: false, code: "RFQ_CREATE_FAILED", error: "Could not save the sourcing request." });
    }
  });

  router.get("/rfqs", async (req, res) => {
    try {
      const result = await pool.query(
        "SELECT id,title,description,category,quantity,currency,target_unit_price_minor,destination_country,needed_by,created_at FROM marketplace_rfqs WHERE status='open' AND buyer_user_id<>$1 ORDER BY created_at DESC LIMIT 50",
        [req.user.id]
      );
      return res.json({ success: true, rfqs: result.rows });
    } catch {
      return res.status(500).json({ success: false, code: "RFQ_LIST_FAILED", error: "Could not load open sourcing requests." });
    }
  });

  router.get("/my/rfqs", async (req, res) => {
    try {
      const result = await pool.query(
        "SELECT id,title,description,category,quantity,currency,target_unit_price_minor,destination_country,needed_by,status,created_at FROM marketplace_rfqs WHERE buyer_user_id=$1 ORDER BY created_at DESC LIMIT 100",
        [req.user.id]
      );
      return res.json({ success: true, rfqs: result.rows });
    } catch {
      return res.status(500).json({ success: false, code: "RFQ_OWN_LIST_FAILED", error: "Could not load your sourcing requests." });
    }
  });

  router.post("/rfqs/:rfqId/quotes", async (req, res) => {
    const rfqId = Number(req.params.rfqId);
    const unitPrice = Number(req.body?.unitPriceMinor);
    const minimumQuantity = Number(req.body?.minimumQuantity);
    const leadTimeDays = Number(req.body?.leadTimeDays);
    const currency = cleanText(req.body?.currency, 3).toUpperCase();
    const deliveryTerms = cleanText(req.body?.deliveryTerms, 1000);
    const notes = cleanText(req.body?.notes, 2000);
    const expiresAt = req.body?.expiresAt ? new Date(req.body.expiresAt) : null;
    if (!Number.isSafeInteger(rfqId) || rfqId < 1 || !Number.isSafeInteger(unitPrice) || unitPrice < 1 ||
        !Number.isSafeInteger(minimumQuantity) || minimumQuantity < 1 || minimumQuantity > MAX_RFQ_QUANTITY ||
        !Number.isInteger(leadTimeDays) || leadTimeDays < 0 || leadTimeDays > 3650 ||
        !RFQ_CURRENCIES.has(currency) || (expiresAt && (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= now().getTime()))) {
      return res.status(400).json({ success: false, code: "RFQ_QUOTE_INPUT_INVALID", error: "Enter a valid quote price, currency, minimum quantity and lead time." });
    }
    try {
      const seller = await pool.query("SELECT status FROM commerce_sellers WHERE user_id=$1 LIMIT 1", [req.user.id]);
      if (seller.rows[0]?.status !== "approved") return res.status(403).json({ success: false, code: "APPROVED_SELLER_REQUIRED", error: "Only approved sellers can submit supplier quotations." });
      const rfqResult = await pool.query("SELECT id,buyer_user_id,status,currency,quantity FROM marketplace_rfqs WHERE id=$1 LIMIT 1", [rfqId]);
      const rfq = rfqResult.rows[0];
      if (!rfq || rfq.status !== "open") return res.status(404).json({ success: false, code: "RFQ_NOT_OPEN", error: "This sourcing request is unavailable or closed." });
      if (String(rfq.buyer_user_id) === String(req.user.id)) return res.status(403).json({ success: false, code: "RFQ_SELF_QUOTE_FORBIDDEN", error: "You cannot quote your own sourcing request." });
      if (minimumQuantity > Number(rfq.quantity)) return res.status(400).json({ success: false, code: "RFQ_MINIMUM_EXCEEDS_REQUEST", error: "Minimum order quantity cannot exceed the requested quantity." });
      if (currency !== rfq.currency) return res.status(400).json({ success: false, code: "RFQ_CURRENCY_MISMATCH", error: "Quote currency must match the buyer's requested currency." });
      const result = await pool.query(
        "INSERT INTO marketplace_rfq_quotes (rfq_id,seller_user_id,unit_price_minor,currency,minimum_quantity,lead_time_days,delivery_terms,notes,expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (rfq_id,seller_user_id) DO NOTHING RETURNING id,rfq_id,seller_user_id,unit_price_minor,currency,minimum_quantity,lead_time_days,delivery_terms,notes,expires_at,status,created_at",
        [rfqId,req.user.id,unitPrice,currency,minimumQuantity,leadTimeDays,deliveryTerms,notes,expiresAt]
      );
      if (!result.rows.length) return res.status(409).json({ success: false, code: "RFQ_QUOTE_ALREADY_EXISTS", error: "Your account has already submitted a quotation for this request." });
      return res.status(201).json({ success: true, quote: result.rows[0] });
    } catch {
      return res.status(500).json({ success: false, code: "RFQ_QUOTE_CREATE_FAILED", error: "Could not submit the supplier quotation." });
    }
  });

  router.get("/rfqs/:rfqId/quotes", async (req, res) => {
    const rfqId = Number(req.params.rfqId);
    if (!Number.isSafeInteger(rfqId) || rfqId < 1) return res.status(400).json({ success: false, code: "RFQ_ID_INVALID", error: "Invalid sourcing request." });
    try {
      const owner = await pool.query("SELECT buyer_user_id FROM marketplace_rfqs WHERE id=$1 LIMIT 1", [rfqId]);
      if (!owner.rows.length) return res.status(404).json({ success: false, code: "RFQ_NOT_FOUND", error: "Sourcing request not found." });
      if (String(owner.rows[0].buyer_user_id) === String(req.user.id)) {
        const result = await pool.query("SELECT id,seller_user_id,unit_price_minor,currency,minimum_quantity,lead_time_days,delivery_terms,notes,expires_at,status,created_at FROM marketplace_rfq_quotes WHERE rfq_id=$1 ORDER BY unit_price_minor ASC,created_at ASC", [rfqId]);
        return res.json({ success: true, quotes: result.rows });
      }
      const result = await pool.query("SELECT id,seller_user_id,unit_price_minor,currency,minimum_quantity,lead_time_days,delivery_terms,notes,expires_at,status,created_at FROM marketplace_rfq_quotes WHERE rfq_id=$1 AND seller_user_id=$2 LIMIT 1", [rfqId,req.user.id]);
      if (!result.rows.length) return res.status(403).json({ success: false, code: "RFQ_QUOTES_FORBIDDEN", error: "You can view only your own quote unless you created the sourcing request." });
      return res.json({ success: true, quotes: result.rows });
    } catch {
      return res.status(500).json({ success: false, code: "RFQ_QUOTES_LIST_FAILED", error: "Could not load quotations." });
    }
  });

  router.post("/rfqs/:rfqId/close", async (req, res) => {
    const rfqId = Number(req.params.rfqId);
    if (!Number.isSafeInteger(rfqId) || rfqId < 1) return res.status(400).json({ success: false, code: "RFQ_ID_INVALID", error: "Invalid sourcing request." });
    try {
      const result = await pool.query("UPDATE marketplace_rfqs SET status='closed',updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND buyer_user_id=$2 AND status='open' RETURNING id,status", [rfqId,req.user.id]);
      if (!result.rows.length) return res.status(404).json({ success: false, code: "RFQ_CLOSE_NOT_ALLOWED", error: "Sourcing request not found, not yours, or already closed." });
      return res.json({ success: true, rfq: result.rows[0] });
    } catch {
      return res.status(500).json({ success: false, code: "RFQ_CLOSE_FAILED", error: "Could not close the sourcing request." });
    }
  });

  router.post("/rfqs/:rfqId/quotes/:quoteId/withdraw", async (req, res) => {
    const rfqId = Number(req.params.rfqId);
    const quoteId = Number(req.params.quoteId);
    if (!Number.isSafeInteger(rfqId) || rfqId < 1 || !Number.isSafeInteger(quoteId) || quoteId < 1) return res.status(400).json({ success: false, code: "RFQ_QUOTE_ID_INVALID", error: "Invalid quotation." });
    try {
      const result = await pool.query("UPDATE marketplace_rfq_quotes SET status='withdrawn',updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND rfq_id=$2 AND seller_user_id=$3 AND status='submitted' RETURNING id,status", [quoteId,rfqId,req.user.id]);
      if (!result.rows.length) return res.status(404).json({ success: false, code: "RFQ_QUOTE_WITHDRAW_NOT_ALLOWED", error: "Quotation not found or no longer withdrawable." });
      return res.json({ success: true, quote: result.rows[0] });
    } catch {
      return res.status(500).json({ success: false, code: "RFQ_QUOTE_WITHDRAW_FAILED", error: "Could not withdraw the quotation." });
    }
  });

  return router;
}

module.exports = { RFQ_CURRENCIES, MAX_RFQ_QUANTITY, ensureMarketplaceExpansionSchema, createMarketplaceExpansionRouter };
