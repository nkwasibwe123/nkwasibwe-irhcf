"use strict";

const express = require("express");
const crypto = require("node:crypto");

const MAX_ITEMS = 50;
const MAX_QUANTITY = 99;
const CURRENCIES = new Set(["RWF", "USD", "EUR", "GBP", "UGX", "KES", "TZS", "NGN", "ZAR"]);

async function ensureCommerceSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS commerce_sellers (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      shop_name TEXT NOT NULL CHECK (length(trim(shop_name)) BETWEEN 2 AND 120),
      description TEXT NOT NULL DEFAULT '' CHECK (length(description) <= 3000),
      contact_email TEXT NOT NULL,
      contact_phone TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','suspended')),
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_commerce_sellers_status ON commerce_sellers(status, created_at DESC);
    CREATE TABLE IF NOT EXISTS commerce_products (
      id BIGSERIAL PRIMARY KEY,
      name TEXT NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 180),
      description TEXT NOT NULL DEFAULT '',
      sku TEXT UNIQUE,
      price_minor BIGINT NOT NULL CHECK (price_minor >= 0),
      currency TEXT NOT NULL DEFAULT 'RWF' CHECK (currency IN ('RWF','USD','EUR','GBP','UGX','KES','TZS','NGN','ZAR')),
      stock_quantity INTEGER NOT NULL DEFAULT 0 CHECK (stock_quantity >= 0),
      active BOOLEAN NOT NULL DEFAULT TRUE,
      image_url TEXT,
      image_data BYTEA,
      image_mime_type TEXT,
      image_byte_size INTEGER,
      category TEXT NOT NULL DEFAULT 'General' CHECK (length(trim(category)) BETWEEN 1 AND 80),
      requires_shipping BOOLEAN NOT NULL DEFAULT TRUE,
      seller_user_id INTEGER REFERENCES commerce_sellers(user_id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE commerce_products ADD COLUMN IF NOT EXISTS image_data BYTEA;
    ALTER TABLE commerce_products ADD COLUMN IF NOT EXISTS image_mime_type TEXT;
    ALTER TABLE commerce_products ADD COLUMN IF NOT EXISTS image_byte_size INTEGER;
    ALTER TABLE commerce_products ADD COLUMN IF NOT EXISTS category TEXT NOT NULL DEFAULT 'General';
    ALTER TABLE commerce_products ADD COLUMN IF NOT EXISTS requires_shipping BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE commerce_products ADD COLUMN IF NOT EXISTS seller_user_id INTEGER REFERENCES commerce_sellers(user_id) ON DELETE SET NULL;
    CREATE INDEX IF NOT EXISTS idx_commerce_products_seller ON commerce_products(seller_user_id, active, id);
    CREATE INDEX IF NOT EXISTS idx_commerce_products_active ON commerce_products(active, id);
    CREATE TABLE IF NOT EXISTS commerce_wishlist_items (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id BIGINT NOT NULL REFERENCES commerce_products(id) ON DELETE CASCADE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, product_id)
    );
    CREATE INDEX IF NOT EXISTS idx_commerce_wishlist_user_created ON commerce_wishlist_items(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS commerce_product_reviews (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id BIGINT NOT NULL REFERENCES commerce_products(id) ON DELETE CASCADE,
      rating INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 5),
      review_text TEXT NOT NULL DEFAULT '' CHECK (length(review_text) <= 2000),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE (user_id, product_id)
    );
    CREATE INDEX IF NOT EXISTS idx_commerce_reviews_product_created ON commerce_product_reviews(product_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS commerce_coupons (
      id BIGSERIAL PRIMARY KEY,
      code TEXT NOT NULL UNIQUE CHECK (code ~ '^[A-Z0-9_-]{3,40}$'),
      description TEXT NOT NULL DEFAULT '',
      discount_type TEXT NOT NULL CHECK (discount_type IN ('percent','fixed')),
      discount_value BIGINT NOT NULL CHECK (discount_value > 0),
      currency TEXT NOT NULL CHECK (currency IN ('RWF','USD','EUR','GBP','UGX','KES','TZS','NGN','ZAR')),
      min_subtotal_minor BIGINT NOT NULL DEFAULT 0 CHECK (min_subtotal_minor >= 0),
      active BOOLEAN NOT NULL DEFAULT TRUE,
      starts_at TIMESTAMPTZ,
      expires_at TIMESTAMPTZ,
      redeemed_count INTEGER NOT NULL DEFAULT 0 CHECK (redeemed_count >= 0),
      created_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      CHECK (discount_type <> 'percent' OR discount_value <= 90),
      CHECK (expires_at IS NULL OR starts_at IS NULL OR expires_at > starts_at)
    );
    CREATE INDEX IF NOT EXISTS idx_commerce_coupons_active ON commerce_coupons(active, code);
    CREATE TABLE IF NOT EXISTS commerce_orders (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
      tx_ref TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','paid','failed','cancelled','refunded')),
      currency TEXT NOT NULL,
      total_minor BIGINT NOT NULL CHECK (total_minor >= 0),
      subtotal_minor BIGINT NOT NULL DEFAULT 0 CHECK (subtotal_minor >= 0),
      discount_minor BIGINT NOT NULL DEFAULT 0 CHECK (discount_minor >= 0),
      shipping_minor BIGINT NOT NULL DEFAULT 0 CHECK (shipping_minor >= 0),
      tax_minor BIGINT NOT NULL DEFAULT 0 CHECK (tax_minor >= 0),
      tax_rate_bps INTEGER NOT NULL DEFAULT 0 CHECK (tax_rate_bps BETWEEN 0 AND 3000),
      platform_fee_bps INTEGER NOT NULL DEFAULT 0 CHECK (platform_fee_bps BETWEEN 0 AND 3000),
      coupon_code TEXT,
      expires_at TIMESTAMPTZ,
      stock_released_at TIMESTAMPTZ,
      provider TEXT NOT NULL DEFAULT 'flutterwave',
      provider_transaction_id TEXT,
      checkout_url TEXT,
      shipping_address JSONB,
      idempotency_key TEXT,
      request_fingerprint TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      paid_at TIMESTAMPTZ
    );
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS shipping_address JSONB;
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS subtotal_minor BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS discount_minor BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS shipping_minor BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS tax_minor BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS tax_rate_bps INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS platform_fee_bps INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS coupon_code TEXT;
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS stock_released_at TIMESTAMPTZ;
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS idempotency_key TEXT;
    ALTER TABLE commerce_orders ADD COLUMN IF NOT EXISTS request_fingerprint TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS commerce_orders_user_idempotency_unique
      ON commerce_orders(user_id,idempotency_key) WHERE idempotency_key IS NOT NULL;
    UPDATE commerce_orders SET expires_at=created_at + INTERVAL '30 minutes' WHERE expires_at IS NULL AND status='pending';
    CREATE INDEX IF NOT EXISTS idx_commerce_orders_user_created ON commerce_orders(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS commerce_refund_requests (
      id BIGSERIAL PRIMARY KEY,
      order_id BIGINT NOT NULL UNIQUE REFERENCES commerce_orders(id) ON DELETE CASCADE,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      reason TEXT NOT NULL CHECK (length(trim(reason)) BETWEEN 5 AND 2000),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','refunded')),
      admin_note TEXT NOT NULL DEFAULT '',
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      provider_refund_reference TEXT,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_commerce_refunds_status ON commerce_refund_requests(status, created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_commerce_refunds_user ON commerce_refund_requests(user_id, created_at DESC);
    CREATE TABLE IF NOT EXISTS commerce_addresses (
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      label TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 1 AND 80),
      recipient_name TEXT NOT NULL CHECK (length(trim(recipient_name)) BETWEEN 1 AND 160),
      phone TEXT NOT NULL CHECK (length(trim(phone)) BETWEEN 3 AND 40),
      country TEXT NOT NULL CHECK (length(trim(country)) BETWEEN 2 AND 100),
      region TEXT NOT NULL DEFAULT '',
      city TEXT NOT NULL CHECK (length(trim(city)) BETWEEN 1 AND 120),
      address_line1 TEXT NOT NULL CHECK (length(trim(address_line1)) BETWEEN 1 AND 240),
      address_line2 TEXT NOT NULL DEFAULT '',
      postal_code TEXT NOT NULL DEFAULT '',
      is_default BOOLEAN NOT NULL DEFAULT FALSE,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_commerce_addresses_user_default ON commerce_addresses(user_id, is_default DESC, updated_at DESC);
    CREATE TABLE IF NOT EXISTS commerce_order_items (
      id BIGSERIAL PRIMARY KEY,
      order_id BIGINT NOT NULL REFERENCES commerce_orders(id) ON DELETE CASCADE,
      product_id BIGINT NOT NULL REFERENCES commerce_products(id) ON DELETE RESTRICT,
      product_name TEXT NOT NULL,
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
      unit_price_minor BIGINT NOT NULL CHECK (unit_price_minor >= 0),
      line_total_minor BIGINT NOT NULL CHECK (line_total_minor >= 0),
      seller_user_id INTEGER REFERENCES commerce_sellers(user_id) ON DELETE SET NULL,
      fulfillment_status TEXT NOT NULL DEFAULT 'pending' CHECK (fulfillment_status IN ('pending','processing','shipped','delivered','cancelled')),
      tracking_carrier TEXT,
      tracking_number TEXT,
      shipped_at TIMESTAMPTZ,
      delivered_at TIMESTAMPTZ
    );
    ALTER TABLE commerce_order_items ADD COLUMN IF NOT EXISTS seller_user_id INTEGER REFERENCES commerce_sellers(user_id) ON DELETE SET NULL;
    ALTER TABLE commerce_order_items ADD COLUMN IF NOT EXISTS fulfillment_status TEXT NOT NULL DEFAULT 'pending';
    ALTER TABLE commerce_order_items ADD COLUMN IF NOT EXISTS tracking_carrier TEXT;
    ALTER TABLE commerce_order_items ADD COLUMN IF NOT EXISTS tracking_number TEXT;
    ALTER TABLE commerce_order_items ADD COLUMN IF NOT EXISTS shipped_at TIMESTAMPTZ;
    ALTER TABLE commerce_order_items ADD COLUMN IF NOT EXISTS delivered_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS idx_commerce_order_items_seller ON commerce_order_items(seller_user_id, fulfillment_status, id);
    CREATE TABLE IF NOT EXISTS commerce_stock_reservations (
      order_id BIGINT NOT NULL REFERENCES commerce_orders(id) ON DELETE CASCADE,
      product_id BIGINT NOT NULL REFERENCES commerce_products(id) ON DELETE RESTRICT,
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
      expires_at TIMESTAMPTZ NOT NULL,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (order_id, product_id)
    );
    CREATE INDEX IF NOT EXISTS idx_commerce_stock_reservations_expiry ON commerce_stock_reservations(expires_at);
    CREATE TABLE IF NOT EXISTS commerce_seller_ledger (
      id BIGSERIAL PRIMARY KEY,
      seller_user_id INTEGER NOT NULL REFERENCES commerce_sellers(user_id) ON DELETE RESTRICT,
      order_id BIGINT NOT NULL REFERENCES commerce_orders(id) ON DELETE RESTRICT,
      order_item_id BIGINT NOT NULL UNIQUE REFERENCES commerce_order_items(id) ON DELETE RESTRICT,
      currency TEXT NOT NULL,
      gross_minor BIGINT NOT NULL CHECK (gross_minor >= 0),
      platform_fee_minor BIGINT NOT NULL CHECK (platform_fee_minor >= 0),
      net_minor BIGINT NOT NULL CHECK (net_minor >= 0),
      reversed_net_minor BIGINT NOT NULL DEFAULT 0 CHECK (reversed_net_minor >= 0 AND reversed_net_minor <= net_minor),
      refund_reference TEXT,
      reversed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE commerce_seller_ledger ADD COLUMN IF NOT EXISTS reversed_net_minor BIGINT NOT NULL DEFAULT 0;
    ALTER TABLE commerce_seller_ledger ADD COLUMN IF NOT EXISTS refund_reference TEXT;
    ALTER TABLE commerce_seller_ledger ADD COLUMN IF NOT EXISTS reversed_at TIMESTAMPTZ;
    CREATE INDEX IF NOT EXISTS idx_commerce_seller_ledger_balance ON commerce_seller_ledger(seller_user_id,currency,created_at DESC);
    CREATE TABLE IF NOT EXISTS commerce_payout_requests (
      id BIGSERIAL PRIMARY KEY,
      seller_user_id INTEGER NOT NULL REFERENCES commerce_sellers(user_id) ON DELETE RESTRICT,
      amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
      currency TEXT NOT NULL,
      destination_reference TEXT NOT NULL CHECK (length(trim(destination_reference)) BETWEEN 3 AND 200),
      status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','paid')),
      admin_note TEXT NOT NULL DEFAULT '',
      provider_transfer_reference TEXT,
      reviewed_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
      reviewed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_commerce_payouts_seller ON commerce_payout_requests(seller_user_id,currency,status,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_commerce_payouts_status ON commerce_payout_requests(status,created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_commerce_order_items_order ON commerce_order_items(order_id);
    CREATE TABLE IF NOT EXISTS commerce_cart_items (
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      product_id BIGINT NOT NULL REFERENCES commerce_products(id) ON DELETE CASCADE,
      quantity INTEGER NOT NULL CHECK (quantity BETWEEN 1 AND 99),
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      PRIMARY KEY (user_id, product_id)
    );
    CREATE INDEX IF NOT EXISTS idx_commerce_cart_user_updated ON commerce_cart_items(user_id, updated_at DESC);
  `);
}

function safeInteger(value, min, max) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number >= min && number <= max ? number : null;
}
function toProviderAmount(minor, currency) {
  // RWF and several African currencies are conventionally integer-denominated.
  return ["RWF", "UGX", "XAF", "XOF", "JPY"].includes(currency) ? Number(minor) : Number(minor) / 100;
}
function fromProviderAmount(amount, currency) {
  return Math.round(Number(amount) * (["RWF", "UGX", "XAF", "XOF", "JPY"].includes(currency) ? 1 : 100));
}
function calculateCouponDiscount(coupon, subtotalMinor, currency) {
  if (!coupon) return { discountMinor: 0, error: null };
  if (coupon.currency !== currency) return { discountMinor: 0, error: "Coupon currency does not match the cart." };
  if (subtotalMinor < Number(coupon.min_subtotal_minor || 0)) return { discountMinor: 0, error: "The cart does not meet this coupon's minimum subtotal." };
  const value = Number(coupon.discount_value);
  if (!Number.isSafeInteger(value) || value <= 0) return { discountMinor: 0, error: "Coupon discount is invalid." };
  const discountMinor = coupon.discount_type === "percent" ? Math.floor(subtotalMinor * value / 100) : Math.min(subtotalMinor, value);
  if (!Number.isSafeInteger(discountMinor) || discountMinor < 0 || discountMinor >= subtotalMinor) return { discountMinor: 0, error: "Coupon must leave a positive order total." };
  return { discountMinor, error: null };
}
function getShippingRateMinor(country, currency, env = process.env) {
  let rates;
  try { rates = JSON.parse(String(env.COMMERCE_SHIPPING_RATES_JSON || "{}")); } catch { return null; }
  const countryRates = rates && typeof rates === "object" ? rates[String(country || "").trim()] : null;
  if (!countryRates || typeof countryRates !== "object" || !Object.prototype.hasOwnProperty.call(countryRates, currency)) return null;
  const value = Number(countryRates[currency]);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}
function getTaxRateBps(env = process.env) {
  const raw = env.COMMERCE_TAX_BPS == null || env.COMMERCE_TAX_BPS === "" ? "0" : String(env.COMMERCE_TAX_BPS);
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 && value <= 3000 ? value : null;
}
function getPlatformFeeBps(env = process.env) {
  const raw = env.COMMERCE_PLATFORM_FEE_BPS == null || env.COMMERCE_PLATFORM_FEE_BPS === "" ? "0" : String(env.COMMERCE_PLATFORM_FEE_BPS);
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= 0 && value <= 3000 ? value : null;
}
function calculateSellerNetMinor(grossMinor, platformFeeBps) {
  if (!Number.isSafeInteger(grossMinor) || grossMinor < 0 || !Number.isSafeInteger(platformFeeBps) || platformFeeBps < 0 || platformFeeBps > 3000) return null;
  const feeMinor=Number((BigInt(grossMinor)*BigInt(platformFeeBps))/10000n);
  const netMinor=grossMinor-feeMinor;
  return Number.isSafeInteger(feeMinor)&&Number.isSafeInteger(netMinor)&&netMinor>=0?{feeMinor,netMinor}:null;
}
function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, character => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" })[character]);
}
function formatMinorAmount(amountMinor, currency) {
  const amount=Number(amountMinor);
  if(!Number.isSafeInteger(amount)||amount<0||!CURRENCIES.has(currency))return "—";
  const major=amount/(["RWF","UGX","XAF","XOF","JPY"].includes(currency)?1:100);
  try{return new Intl.NumberFormat("en-US",{style:"currency",currency}).format(major);}catch{return currency+" "+String(major);}
}
function calculateTaxMinor(subtotalMinor, discountMinor, shippingMinor, taxRateBps) {
  const taxableMinor = subtotalMinor - discountMinor + shippingMinor;
  if (!Number.isSafeInteger(taxableMinor) || taxableMinor < 0 || !Number.isSafeInteger(taxRateBps) || taxRateBps < 0 || taxRateBps > 3000) return null;
  const taxMinor = Number((BigInt(taxableMinor) * BigInt(taxRateBps)) / 10000n);
  return Number.isSafeInteger(taxMinor) && taxMinor >= 0 ? taxMinor : null;
}
async function releaseOrderReservations(pool, orderId, finalStatus = "failed", onlyIfExpired = false) {
  if (!pool || typeof pool.connect !== "function") throw new Error("Transactional database support is required to release stock reservations.");
  if (!["failed","cancelled"].includes(finalStatus)) throw new Error("Invalid final order status.");
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const orderResult = await client.query("SELECT id,status,expires_at FROM commerce_orders WHERE id=$1 FOR UPDATE", [orderId]);
    const order = orderResult.rows[0];
    if (!order || order.status !== "pending" || (onlyIfExpired && (!order.expires_at || new Date(order.expires_at).getTime() > Date.now()))) {
      await client.query("ROLLBACK");
      return false;
    }
    const reservations = await client.query("SELECT product_id,quantity FROM commerce_stock_reservations WHERE order_id=$1 FOR UPDATE", [orderId]);
    for (const reservation of reservations.rows) {
      await client.query("UPDATE commerce_products SET stock_quantity=stock_quantity+$2,updated_at=CURRENT_TIMESTAMP WHERE id=$1", [reservation.product_id,reservation.quantity]);
    }
    await client.query("DELETE FROM commerce_stock_reservations WHERE order_id=$1", [orderId]);
    await client.query("UPDATE commerce_orders SET status=$2,stock_released_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='pending'", [orderId,finalStatus]);
    await client.query("COMMIT");
    return true;
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}
async function releaseExpiredReservations(pool, limit = 100) {
  if (!pool || typeof pool.connect !== "function") return 0;
  const expired = await pool.query("SELECT id FROM commerce_orders WHERE status='pending' AND expires_at<=CURRENT_TIMESTAMP ORDER BY expires_at LIMIT $1", [Math.min(500,Math.max(1,limit))]);
  let released = 0;
  for (const row of expired.rows) if (await releaseOrderReservations(pool,row.id,"cancelled",true)) released++;
  return released;
}

function sendExistingCheckoutReplay(res, order, requestFingerprint) {
  if (String(order.request_fingerprint || "") !== requestFingerprint) {
    return res.status(409).json({
      success: false,
      code: "IDEMPOTENCY_KEY_REUSED",
      error: "This checkout key was already used with different cart or delivery details. Start a new checkout."
    });
  }
  const base = {
    success: true,
    orderId: order.id,
    txRef: order.tx_ref,
    currency: order.currency,
    subtotalMinor: Number(order.subtotal_minor),
    discountMinor: Number(order.discount_minor),
    shippingMinor: Number(order.shipping_minor),
    taxMinor: Number(order.tax_minor),
    taxRateBps: Number(order.tax_rate_bps),
    platformFeeBps: Number(order.platform_fee_bps),
    totalMinor: Number(order.total_minor),
    couponCode: order.coupon_code || null,
    idempotentReplay: true
  };
  if (order.status === "paid") {
    return res.status(200).json({ ...base, paymentStatus: "paid" });
  }
  if (order.status === "pending" && order.checkout_url) {
    return res.status(200).json({ ...base, checkoutUrl: order.checkout_url, authorizationUrl: order.provider === "flutterwave_rwanda_mobile_money" ? order.checkout_url : undefined, paymentMethod: order.provider === "flutterwave_rwanda_mobile_money" ? "rwanda_mobile_money" : "hosted_checkout", paymentStatus: "pending" });
  }
  if (order.status === "pending" && order.provider === "flutterwave_rwanda_mobile_money") {
    return res.status(200).json({ ...base, paymentMethod: "rwanda_mobile_money", paymentStatus: "pending", awaitingCustomerAuthorization: true });
  }
  if (order.status === "pending") {
    return res.status(409).json({
      success: false,
      code: "CHECKOUT_IN_PROGRESS",
      error: "This checkout request is still being prepared. Wait briefly and retry with the same key."
    });
  }
  return res.status(409).json({
    success: false,
    code: "IDEMPOTENCY_KEY_ALREADY_USED",
    error: "This checkout key belongs to a finished or failed order. Start a new checkout with a new key."
  });
}

function isHttpsUrl(value) {
  try { return new URL(String(value || "").trim()).protocol === "https:"; }
  catch { return false; }
}

function providerTimeoutSignal(timeoutMs) {
  return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function"
    ? AbortSignal.timeout(timeoutMs)
    : undefined;
}

function createCommerceRouter({ pool, authenticateToken, fetchImpl = globalThis.fetch, env = process.env } = {}) {
  if (!pool || typeof pool.query !== "function") throw new Error("Commerce router requires a database pool.");
  if (typeof authenticateToken !== "function") throw new Error("Commerce router requires authentication middleware.");
  const router = express.Router();

  function isCommerceAdmin(req) {
    const allowed = String(env.COMMERCE_ADMIN_USER_IDS || "").split(",").map(value => value.trim()).filter(Boolean);
    return allowed.includes(String(req.user?.id ?? ""));
  }
  function requireCommerceAdmin(req, res, next) {
    if (!isCommerceAdmin(req)) return res.status(403).json({
      success: false,
      error: "Commerce administration is restricted to configured administrators.",
      code: "COMMERCE_ADMIN_REQUIRED"
    });
    next();
  }
  router.post("/coupons", authenticateToken, requireCommerceAdmin, async (req, res) => {
    const code = String(req.body?.code || "").trim().toUpperCase();
    const description = String(req.body?.description || "").trim().slice(0, 500);
    const discountType = String(req.body?.discountType || "");
    const discountValue = safeInteger(req.body?.discountValue, 1, discountType === "percent" ? 90 : Number.MAX_SAFE_INTEGER);
    const currency = String(req.body?.currency || "RWF").toUpperCase();
    const minSubtotalMinor = safeInteger(req.body?.minSubtotalMinor ?? 0, 0, Number.MAX_SAFE_INTEGER);
    const parseDate = value => value ? new Date(value) : null;
    const startsAt = parseDate(req.body?.startsAt), expiresAt = parseDate(req.body?.expiresAt);
    if (!/^[A-Z0-9_-]{3,40}$/.test(code) || !["percent","fixed"].includes(discountType) || !discountValue || minSubtotalMinor === null || !CURRENCIES.has(currency) ||
        (startsAt && !Number.isFinite(startsAt.getTime())) || (expiresAt && !Number.isFinite(expiresAt.getTime())) ||
        (startsAt && expiresAt && expiresAt <= startsAt)) {
      return res.status(400).json({ success: false, error: "Provide a valid code, discount type/value, currency, minimum subtotal and valid date range.", code: "COUPON_INPUT_INVALID" });
    }
    try {
      const result = await pool.query("INSERT INTO commerce_coupons (code,description,discount_type,discount_value,currency,min_subtotal_minor,starts_at,expires_at,created_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) RETURNING id,code,description,discount_type,discount_value,currency,min_subtotal_minor,active,starts_at,expires_at,redeemed_count", [code,description,discountType,discountValue,currency,minSubtotalMinor,startsAt,expiresAt,req.user.id]);
      return res.status(201).json({ success: true, coupon: result.rows[0] });
    } catch (error) {
      if (error?.code === "23505") return res.status(409).json({ success: false, error: "That coupon code already exists.", code: "COUPON_CODE_CONFLICT" });
      return res.status(500).json({ success: false, error: "Could not create coupon.", code: "COUPON_CREATE_FAILED" });
    }
  });

  router.get("/coupons", authenticateToken, requireCommerceAdmin, async (req, res) => {
    try {
      const result = await pool.query("SELECT id,code,description,discount_type,discount_value,currency,min_subtotal_minor,active,starts_at,expires_at,redeemed_count,created_at FROM commerce_coupons ORDER BY created_at DESC LIMIT 200");
      return res.json({ success: true, coupons: result.rows });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load coupons.", code: "COUPONS_LOAD_FAILED" });
    }
  });

  router.patch("/coupons/:couponId", authenticateToken, requireCommerceAdmin, async (req, res) => {
    const couponId = safeInteger(req.params.couponId, 1, Number.MAX_SAFE_INTEGER);
    if (!couponId || typeof req.body?.active !== "boolean") return res.status(400).json({ success: false, error: "A coupon ID and active boolean are required.", code: "COUPON_INPUT_INVALID" });
    try {
      const result = await pool.query("UPDATE commerce_coupons SET active=$2 WHERE id=$1 RETURNING id,code,active,redeemed_count", [couponId,req.body.active]);
      if (!result.rows.length) return res.status(404).json({ success: false, error: "Coupon not found.", code: "COUPON_NOT_FOUND" });
      return res.json({ success: true, coupon: result.rows[0] });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not update coupon.", code: "COUPON_UPDATE_FAILED" });
    }
  });

  router.post("/quote", authenticateToken, async (req, res) => {
    const input = req.body?.items;
    if (!Array.isArray(input) || input.length < 1 || input.length > MAX_ITEMS) return res.status(400).json({ success: false, error: "Provide between 1 and 50 cart items.", code: "CART_INVALID" });
    const quantities = new Map();
    for (const item of input) {
      const id=safeInteger(item?.productId,1,Number.MAX_SAFE_INTEGER), quantity=safeInteger(item?.quantity,1,MAX_QUANTITY);
      if(!id||!quantity)return res.status(400).json({success:false,error:"Invalid cart item.",code:"CART_ITEM_INVALID"});
      quantities.set(id,(quantities.get(id)||0)+quantity);
      if(quantities.get(id)>MAX_QUANTITY)return res.status(400).json({success:false,error:"A product quantity cannot exceed 99.",code:"CART_QUANTITY_LIMIT"});
    }
    try {
      await releaseExpiredReservations(pool);
      const products=await pool.query("SELECT p.id,p.price_minor,p.currency,p.stock_quantity,p.requires_shipping FROM commerce_products p WHERE p.active=TRUE AND (p.seller_user_id IS NULL OR EXISTS (SELECT 1 FROM commerce_sellers s WHERE s.user_id=p.seller_user_id AND s.status='approved')) AND p.id=ANY($1::bigint[])",[[...quantities.keys()]]);
      if(products.rows.length!==quantities.size)return res.status(400).json({success:false,error:"One or more products are unavailable.",code:"PRODUCT_UNAVAILABLE"});
      const currencies=new Set(products.rows.map(row=>row.currency));
      if(currencies.size!==1||!CURRENCIES.has(products.rows[0].currency))return res.status(400).json({success:false,error:"Cart items must use the same supported currency.",code:"CURRENCY_MISMATCH"});
      const byId=new Map(products.rows.map(row=>[String(row.id),row]));let subtotalMinor=0;
      for(const [id,quantity] of quantities){const product=byId.get(String(id));const unit=Number(product.price_minor);if(Number(product.stock_quantity)<quantity)return res.status(409).json({success:false,error:"A product does not have enough stock.",code:"INSUFFICIENT_STOCK"});if(!Number.isSafeInteger(unit)||unit<0||!Number.isSafeInteger(unit*quantity))return res.status(400).json({success:false,error:"Product price is invalid.",code:"PRICE_INVALID"});subtotalMinor+=unit*quantity;if(!Number.isSafeInteger(subtotalMinor))return res.status(400).json({success:false,error:"Cart total is invalid.",code:"TOTAL_INVALID"});}
      if(subtotalMinor<=0)return res.status(400).json({success:false,error:"Order subtotal must be greater than zero.",code:"TOTAL_INVALID"});
      const currency=products.rows[0].currency;const couponCode=String(req.body?.couponCode||"").trim().toUpperCase().slice(0,40)||null;let discountMinor=0;
      if(couponCode){const couponResult=await pool.query("SELECT code,discount_type,discount_value,currency,min_subtotal_minor FROM commerce_coupons WHERE code=$1 AND active=TRUE AND (starts_at IS NULL OR starts_at<=CURRENT_TIMESTAMP) AND (expires_at IS NULL OR expires_at>CURRENT_TIMESTAMP) LIMIT 1",[couponCode]);if(!couponResult.rows.length)return res.status(400).json({success:false,error:"Coupon is invalid, inactive or expired.",code:"COUPON_INVALID"});const calculation=calculateCouponDiscount(couponResult.rows[0],subtotalMinor,currency);if(calculation.error)return res.status(400).json({success:false,error:calculation.error,code:"COUPON_NOT_APPLICABLE"});discountMinor=calculation.discountMinor;}
      const requiresShipping=products.rows.some(product=>product.requires_shipping!==false);let shippingMinor=0;let shippingCountry=null;
      if(requiresShipping){const addressId=safeInteger(req.body?.addressId,1,Number.MAX_SAFE_INTEGER);if(!addressId)return res.status(400).json({success:false,error:"Select a saved delivery address to calculate shipping.",code:"SHIPPING_ADDRESS_REQUIRED"});const address=await pool.query("SELECT country FROM commerce_addresses WHERE id=$1 AND user_id=$2 LIMIT 1",[addressId,req.user.id]);if(!address.rows.length)return res.status(400).json({success:false,error:"The selected address does not belong to this account.",code:"SHIPPING_ADDRESS_NOT_FOUND"});shippingCountry=address.rows[0].country;shippingMinor=getShippingRateMinor(shippingCountry,currency,env);if(shippingMinor===null)return res.status(503).json({success:false,error:"No shipping rate is configured for this country and currency.",code:"SHIPPING_RATE_NOT_CONFIGURED"});}
      const taxRateBps=getTaxRateBps(env);if(taxRateBps===null)return res.status(503).json({success:false,error:"Tax configuration must be an integer between 0 and 3000 basis points.",code:"TAX_CONFIGURATION_INVALID"});const taxMinor=calculateTaxMinor(subtotalMinor,discountMinor,shippingMinor,taxRateBps);if(taxMinor===null)return res.status(400).json({success:false,error:"Tax calculation overflowed.",code:"TAX_CALCULATION_INVALID"});const totalMinor=subtotalMinor-discountMinor+shippingMinor+taxMinor;if(!Number.isSafeInteger(totalMinor)||totalMinor<=0)return res.status(400).json({success:false,error:"Order total must be greater than zero.",code:"TOTAL_INVALID"});
      return res.json({success:true,currency,subtotalMinor,discountMinor,shippingMinor,taxMinor,taxRateBps,totalMinor,couponCode,shippingCountry});
    } catch(error){return res.status(500).json({success:false,error:"Could not calculate cart quote.",code:"QUOTE_FAILED"});}
  });

  async function requireProductManager(req, res, next) {
    if (isCommerceAdmin(req)) return next();
    try {
      const result = await pool.query("SELECT status FROM commerce_sellers WHERE user_id=$1 LIMIT 1", [req.user.id]);
      if (result.rows[0]?.status !== "approved") return res.status(403).json({
        success: false,
        error: "Apply to become a seller and wait for approval before managing products.",
        code: "APPROVED_SELLER_REQUIRED"
      });
      return next();
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not verify seller access.", code: "SELLER_ACCESS_CHECK_FAILED" });
    }
  }

  router.get("/seller/profile", authenticateToken, async (req, res) => {
    try {
      const result = await pool.query("SELECT user_id, shop_name, description, contact_email, contact_phone, status, created_at, updated_at FROM commerce_sellers WHERE user_id=$1 LIMIT 1", [req.user.id]);
      return res.json({ success: true, seller: result.rows[0] || null });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load seller profile.", code: "SELLER_PROFILE_LOAD_FAILED" });
    }
  });

  router.post("/seller/apply", authenticateToken, async (req, res) => {
    const shopName = String(req.body?.shopName || "").trim().slice(0, 120);
    const description = String(req.body?.description || "").trim().slice(0, 3000);
    const contactEmail = String(req.body?.contactEmail || req.user.email || "").trim().slice(0, 254);
    const contactPhone = String(req.body?.contactPhone || "").trim().slice(0, 40);
    if (shopName.length < 2 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail) || contactPhone.length < 3) {
      return res.status(400).json({ success: false, error: "Shop name, valid contact email and phone are required.", code: "SELLER_APPLICATION_INVALID" });
    }
    try {
      const result = await pool.query(
        "INSERT INTO commerce_sellers (user_id,shop_name,description,contact_email,contact_phone,status) VALUES ($1,$2,$3,$4,$5,'pending') ON CONFLICT (user_id) DO UPDATE SET shop_name=EXCLUDED.shop_name,description=EXCLUDED.description,contact_email=EXCLUDED.contact_email,contact_phone=EXCLUDED.contact_phone,status=CASE WHEN commerce_sellers.status='approved' THEN 'approved' ELSE 'pending' END,updated_at=CURRENT_TIMESTAMP RETURNING user_id,shop_name,description,contact_email,contact_phone,status,created_at,updated_at",
        [req.user.id,shopName,description,contactEmail,contactPhone]
      );
      return res.status(201).json({ success: true, seller: result.rows[0] });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not submit seller application.", code: "SELLER_APPLICATION_FAILED" });
    }
  });

  router.get("/seller/applications", authenticateToken, requireCommerceAdmin, async (req, res) => {
    try {
      const result = await pool.query("SELECT user_id,shop_name,description,contact_email,contact_phone,status,created_at FROM commerce_sellers ORDER BY CASE status WHEN 'pending' THEN 0 ELSE 1 END, created_at DESC LIMIT 200");
      return res.json({ success: true, applications: result.rows });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load seller applications.", code: "SELLER_APPLICATIONS_LOAD_FAILED" });
    }
  });

  router.patch("/seller/applications/:userId", authenticateToken, requireCommerceAdmin, async (req, res) => {
    const userId = safeInteger(req.params.userId, 1, Number.MAX_SAFE_INTEGER);
    const status = String(req.body?.status || "");
    if (!userId || !["approved","rejected","suspended"].includes(status)) return res.status(400).json({ success: false, error: "A valid seller ID and status are required.", code: "SELLER_REVIEW_INPUT_INVALID" });
    try {
      const result = await pool.query("UPDATE commerce_sellers SET status=$2,reviewed_by=$3,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 RETURNING user_id,shop_name,status,reviewed_at", [userId,status,req.user.id]);
      if (!result.rows.length) return res.status(404).json({ success: false, error: "Seller application not found.", code: "SELLER_NOT_FOUND" });
      return res.json({ success: true, seller: result.rows[0] });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not review seller application.", code: "SELLER_REVIEW_FAILED" });
    }
  });

  router.get("/seller/products", authenticateToken, async (req, res) => {
    try {
      const seller = await pool.query("SELECT status FROM commerce_sellers WHERE user_id=$1 LIMIT 1", [req.user.id]);
      if (seller.rows[0]?.status !== "approved" && !isCommerceAdmin(req)) return res.status(403).json({ success: false, error: "Only approved sellers can manage seller products.", code: "APPROVED_SELLER_REQUIRED" });
      const result = await pool.query("SELECT id,name,description,sku,price_minor,currency,stock_quantity,image_url,(image_data IS NOT NULL) AS has_image_upload,category,requires_shipping,active,created_at,updated_at FROM commerce_products WHERE seller_user_id=$1 ORDER BY created_at DESC LIMIT 200", [req.user.id]);
      return res.json({ success: true, products: result.rows });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load seller products.", code: "SELLER_PRODUCTS_LOAD_FAILED" });
    }
  });

  router.get("/seller/orders", authenticateToken, async (req, res) => {
    try {
      const seller = await pool.query("SELECT status FROM commerce_sellers WHERE user_id=$1 LIMIT 1", [req.user.id]);
      if (seller.rows[0]?.status !== "approved") return res.status(403).json({ success: false, error: "Only approved sellers can view seller orders.", code: "APPROVED_SELLER_REQUIRED" });
      const result = await pool.query("SELECT oi.id AS item_id, o.id AS order_id, o.status AS payment_status, o.paid_at, o.currency, oi.product_name, oi.quantity, oi.line_total_minor, oi.fulfillment_status, oi.tracking_carrier, oi.tracking_number, o.shipping_address FROM commerce_order_items oi JOIN commerce_orders o ON o.id=oi.order_id WHERE oi.seller_user_id=$1 AND o.status='paid' ORDER BY o.paid_at DESC LIMIT 200", [req.user.id]);
      return res.json({ success: true, orders: result.rows });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load seller orders.", code: "SELLER_ORDERS_LOAD_FAILED" });
    }
  });

  const sellerBalanceSql = `WITH currencies AS (
    SELECT currency FROM commerce_seller_ledger WHERE seller_user_id=$1
    UNION SELECT currency FROM commerce_payout_requests WHERE seller_user_id=$1
  ), earned AS (
    SELECT currency,SUM(net_minor-reversed_net_minor)::bigint AS total_earned FROM commerce_seller_ledger WHERE seller_user_id=$1 GROUP BY currency
  ), payouts AS (
    SELECT currency,
      SUM(CASE WHEN status='paid' THEN amount_minor ELSE 0 END)::bigint AS total_paid,
      SUM(CASE WHEN status IN ('pending','approved') THEN amount_minor ELSE 0 END)::bigint AS reserved
    FROM commerce_payout_requests WHERE seller_user_id=$1 GROUP BY currency
  )
  SELECT c.currency,COALESCE(e.total_earned,0)::bigint AS total_earned,COALESCE(p.total_paid,0)::bigint AS total_paid,
    COALESCE(p.reserved,0)::bigint AS reserved,
    (COALESCE(e.total_earned,0)-COALESCE(p.total_paid,0)-COALESCE(p.reserved,0))::bigint AS available
  FROM currencies c LEFT JOIN earned e USING(currency) LEFT JOIN payouts p USING(currency) ORDER BY c.currency`;

  router.get("/seller/analytics", authenticateToken, async (req, res) => {
    const requestedDays=Number(req.query?.days||30);
    const days=[7,30,90].includes(requestedDays)?requestedDays:30;
    try{
      const seller=await pool.query("SELECT status FROM commerce_sellers WHERE user_id=$1 LIMIT 1",[req.user.id]);
      if(seller.rows[0]?.status!=="approved")return res.status(403).json({success:false,error:"Only approved sellers can view marketplace analytics.",code:"APPROVED_SELLER_REQUIRED"});
      const [summary,dailySales,topProducts,fulfillment]=await Promise.all([
        pool.query("SELECT l.currency,COUNT(DISTINCT l.order_id)::int AS paid_orders,COALESCE(SUM(oi.quantity),0)::bigint AS units_sold,COALESCE(SUM(l.gross_minor),0)::bigint AS gross_sales_minor,COALESCE(SUM(l.net_minor-l.reversed_net_minor),0)::bigint AS seller_earnings_minor FROM commerce_seller_ledger l JOIN commerce_order_items oi ON oi.id=l.order_item_id JOIN commerce_orders o ON o.id=l.order_id WHERE l.seller_user_id=$1 AND o.status='paid' AND o.paid_at>=CURRENT_TIMESTAMP-($2::int*INTERVAL '1 day') GROUP BY l.currency ORDER BY l.currency",[req.user.id,days]),
        pool.query("SELECT TO_CHAR(DATE_TRUNC('day',o.paid_at),'YYYY-MM-DD') AS day,l.currency,SUM(l.gross_minor)::bigint AS gross_sales_minor,COUNT(DISTINCT o.id)::int AS paid_orders FROM commerce_seller_ledger l JOIN commerce_orders o ON o.id=l.order_id WHERE l.seller_user_id=$1 AND o.status='paid' AND o.paid_at>=CURRENT_TIMESTAMP-($2::int*INTERVAL '1 day') GROUP BY DATE_TRUNC('day',o.paid_at),l.currency ORDER BY DATE_TRUNC('day',o.paid_at),l.currency",[req.user.id,days]),
        pool.query("SELECT oi.product_id,oi.product_name,o.currency,SUM(oi.quantity)::bigint AS units_sold,SUM(l.gross_minor)::bigint AS gross_sales_minor,COUNT(DISTINCT o.id)::int AS paid_orders FROM commerce_seller_ledger l JOIN commerce_order_items oi ON oi.id=l.order_item_id JOIN commerce_orders o ON o.id=l.order_id WHERE l.seller_user_id=$1 AND o.status='paid' AND o.paid_at>=CURRENT_TIMESTAMP-($2::int*INTERVAL '1 day') GROUP BY oi.product_id,oi.product_name,o.currency ORDER BY SUM(l.gross_minor) DESC, SUM(oi.quantity) DESC LIMIT 10",[req.user.id,days]),
        pool.query("SELECT oi.fulfillment_status,COUNT(*)::int AS item_count FROM commerce_order_items oi JOIN commerce_orders o ON o.id=oi.order_id WHERE oi.seller_user_id=$1 AND o.status='paid' AND o.paid_at>=CURRENT_TIMESTAMP-($2::int*INTERVAL '1 day') GROUP BY oi.fulfillment_status ORDER BY oi.fulfillment_status",[req.user.id,days])
      ]);
      return res.json({success:true,periodDays:days,summary:summary.rows,dailySales:dailySales.rows,topProducts:topProducts.rows,fulfillment:fulfillment.rows,accountingNote:"Sales include only provider-confirmed paid orders and exclude orders marked refunded. Available balances and payout eligibility are reported separately by the seller payouts endpoint."});
    }catch(error){return res.status(500).json({success:false,error:"Could not load seller analytics.",code:"SELLER_ANALYTICS_FAILED"});}
  });

  router.get("/seller/payouts", authenticateToken, async (req, res) => {
    try {
      const seller=await pool.query("SELECT status FROM commerce_sellers WHERE user_id=$1 LIMIT 1",[req.user.id]);
      if(seller.rows[0]?.status!=="approved")return res.status(403).json({success:false,error:"Only approved sellers can view earnings and payout balances.",code:"APPROVED_SELLER_REQUIRED"});
      const balances=await pool.query(sellerBalanceSql,[req.user.id]);
      const requests=await pool.query("SELECT id,amount_minor,currency,destination_reference,status,admin_note,provider_transfer_reference,created_at,updated_at,reviewed_at FROM commerce_payout_requests WHERE seller_user_id=$1 ORDER BY created_at DESC LIMIT 100",[req.user.id]);
      return res.json({success:true,balances:balances.rows,payoutRequests:requests.rows});
    }catch(error){return res.status(500).json({success:false,error:"Could not load seller payouts.",code:"SELLER_PAYOUTS_LOAD_FAILED"});}
  });

  router.post("/seller/payout-requests", authenticateToken, async (req, res) => {
    const amountMinor=safeInteger(req.body?.amountMinor,1,Number.MAX_SAFE_INTEGER);
    const currency=String(req.body?.currency||"").toUpperCase();
    const destinationReference=String(req.body?.destinationReference||"").trim().slice(0,200);
    if(!amountMinor||!CURRENCIES.has(currency)||!/^[A-Za-z0-9_.:-]{3,200}$/.test(destinationReference))return res.status(400).json({success:false,error:"Provide a valid amount, supported currency and verified provider beneficiary/subaccount reference (not raw bank credentials).",code:"PAYOUT_REQUEST_INVALID"});
    const client=typeof pool.connect==="function"?await pool.connect():null;
    if(!client)return res.status(503).json({success:false,error:"Payout requests require transactional database support.",code:"PAYOUT_TRANSACTION_UNAVAILABLE"});
    try{
      await client.query("BEGIN");
      const seller=await client.query("SELECT user_id FROM commerce_sellers WHERE user_id=$1 AND status='approved' FOR UPDATE",[req.user.id]);
      if(!seller.rows.length){await client.query("ROLLBACK");return res.status(403).json({success:false,error:"Only approved sellers can request payouts.",code:"APPROVED_SELLER_REQUIRED"});}
      const balanceResult=await client.query(sellerBalanceSql,[req.user.id]);
      const balance=balanceResult.rows.find(row=>row.currency===currency);
      const available=Number(balance?.available||0);
      if(!Number.isSafeInteger(available)||amountMinor>available){await client.query("ROLLBACK");return res.status(409).json({success:false,error:"Requested payout exceeds the available balance for this currency.",code:"PAYOUT_BALANCE_INSUFFICIENT",availableMinor:Math.max(0,available)});}
      const result=await client.query("INSERT INTO commerce_payout_requests (seller_user_id,amount_minor,currency,destination_reference) VALUES ($1,$2,$3,$4) RETURNING id,amount_minor,currency,destination_reference,status,created_at",[req.user.id,amountMinor,currency,destinationReference]);
      await client.query("COMMIT");
      return res.status(201).json({success:true,payoutRequest:result.rows[0]});
    }catch(error){try{await client.query("ROLLBACK");}catch{}return res.status(500).json({success:false,error:"Could not submit payout request.",code:"PAYOUT_REQUEST_FAILED"});}
    finally{client.release();}
  });

  router.get("/payout-requests", authenticateToken, requireCommerceAdmin, async (req, res) => {
    try{
      const result=await pool.query("SELECT p.id,p.seller_user_id,s.shop_name,p.amount_minor,p.currency,p.destination_reference,p.status,p.admin_note,p.provider_transfer_reference,p.created_at,p.updated_at,p.reviewed_at FROM commerce_payout_requests p JOIN commerce_sellers s ON s.user_id=p.seller_user_id ORDER BY CASE p.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,p.created_at DESC LIMIT 200");
      return res.json({success:true,payoutRequests:result.rows});
    }catch(error){return res.status(500).json({success:false,error:"Could not load payout requests.",code:"PAYOUT_REQUESTS_LOAD_FAILED"});}
  });

  router.patch("/payout-requests/:requestId", authenticateToken, requireCommerceAdmin, async (req, res) => {
    const requestId=safeInteger(req.params.requestId,1,Number.MAX_SAFE_INTEGER);
    const status=String(req.body?.status||"");
    const adminNote=String(req.body?.adminNote||"").trim().slice(0,2000);
    const transferReference=String(req.body?.providerTransferReference||"").trim().slice(0,200);
    if(!requestId||!["approved","rejected","paid"].includes(status)||(status==="paid"&&!/^[A-Za-z0-9_.:-]{3,200}$/.test(transferReference)))return res.status(400).json({success:false,error:"Valid payout status required; marking paid requires an external provider transfer reference.",code:"PAYOUT_REVIEW_INVALID"});
    const client=typeof pool.connect==="function"?await pool.connect():null;
    if(!client)return res.status(503).json({success:false,error:"Payout review requires transaction support.",code:"PAYOUT_TRANSACTION_UNAVAILABLE"});
    try{
      await client.query("BEGIN");
      const current=await client.query("SELECT id,seller_user_id,status FROM commerce_payout_requests WHERE id=$1 FOR UPDATE",[requestId]);
      if(!current.rows.length){await client.query("ROLLBACK");return res.status(404).json({success:false,error:"Payout request not found.",code:"PAYOUT_REQUEST_NOT_FOUND"});}
      const allowed=current.rows[0].status==="pending"?["approved","rejected"]:current.rows[0].status==="approved"?["paid"]:[];
      if(!allowed.includes(status)){await client.query("ROLLBACK");return res.status(409).json({success:false,error:"That payout status transition is not allowed.",code:"PAYOUT_TRANSITION_INVALID"});}
      if(status==="paid"){
        await client.query("SELECT user_id FROM commerce_sellers WHERE user_id=$1 FOR UPDATE",[current.rows[0].seller_user_id]);
        const balances=await client.query(sellerBalanceSql,[current.rows[0].seller_user_id]);
        const balance=balances.rows.find(row=>row.currency===current.rows[0].currency);
        if(!balance||Number(balance.available)<0){await client.query("ROLLBACK");return res.status(409).json({success:false,error:"Refund reversals have reduced this seller's available balance. Reconcile the negative balance before paying this request.",code:"PAYOUT_BALANCE_NEGATIVE"});}
      }
      const updated=await client.query("UPDATE commerce_payout_requests SET status=$2,admin_note=$3,provider_transfer_reference=$4,reviewed_by=$5,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING id,seller_user_id,amount_minor,currency,status,provider_transfer_reference,reviewed_at",[requestId,status,adminNote,transferReference||null,req.user.id]);
      await client.query("COMMIT");
      return res.json({success:true,payoutRequest:updated.rows[0]});
    }catch(error){try{await client.query("ROLLBACK");}catch{}return res.status(500).json({success:false,error:"Could not review payout request.",code:"PAYOUT_REVIEW_FAILED"});}
    finally{client.release();}
  });

  router.patch("/seller/order-items/:itemId/fulfillment", authenticateToken, async (req, res) => {
    const itemId = safeInteger(req.params.itemId, 1, Number.MAX_SAFE_INTEGER);
    const nextStatus = String(req.body?.status || "");
    const trackingCarrier=String(req.body?.trackingCarrier||"").trim().slice(0,120);
    const trackingNumber=String(req.body?.trackingNumber||"").trim().slice(0,200);
    if (!itemId || !["processing","shipped","delivered","cancelled"].includes(nextStatus)) return res.status(400).json({ success: false, error: "A valid item ID and fulfillment status are required.", code: "FULFILLMENT_INPUT_INVALID" });
    if(nextStatus==="shipped"&&(trackingCarrier.length<2||trackingNumber.length<3||/[\u0000-\u001f]/.test(trackingCarrier+trackingNumber)))return res.status(400).json({success:false,error:"Carrier name and tracking/reference number are required before marking an item shipped.",code:"TRACKING_DETAILS_REQUIRED"});
    try {
      const seller = await pool.query("SELECT status FROM commerce_sellers WHERE user_id=$1 LIMIT 1", [req.user.id]);
      if (seller.rows[0]?.status !== "approved") return res.status(403).json({ success: false, error: "Only approved sellers can update fulfillment.", code: "APPROVED_SELLER_REQUIRED" });
      const item = await pool.query("SELECT oi.fulfillment_status, o.status AS payment_status FROM commerce_order_items oi JOIN commerce_orders o ON o.id=oi.order_id WHERE oi.id=$1 AND oi.seller_user_id=$2 LIMIT 1", [itemId,req.user.id]);
      if (!item.rows.length) return res.status(404).json({ success: false, error: "Seller order item not found.", code: "SELLER_ORDER_ITEM_NOT_FOUND" });
      if (item.rows[0].payment_status !== "paid") return res.status(409).json({ success: false, error: "Only paid orders can be fulfilled.", code: "ORDER_NOT_PAID" });
      const current = item.rows[0].fulfillment_status;
      const allowed = ({ pending:["processing","cancelled"], processing:["shipped","cancelled"], shipped:["delivered"], delivered:[], cancelled:[] })[current] || [];
      if (!allowed.includes(nextStatus)) return res.status(409).json({ success: false, error: "That fulfillment status transition is not allowed.", code: "FULFILLMENT_TRANSITION_INVALID" });
      const updated = await pool.query("UPDATE commerce_order_items SET fulfillment_status=$2,tracking_carrier=CASE WHEN $2='shipped' THEN $3 ELSE tracking_carrier END,tracking_number=CASE WHEN $2='shipped' THEN $4 ELSE tracking_number END,shipped_at=CASE WHEN $2='shipped' THEN CURRENT_TIMESTAMP ELSE shipped_at END,delivered_at=CASE WHEN $2='delivered' THEN CURRENT_TIMESTAMP ELSE delivered_at END WHERE id=$1 AND seller_user_id=$5 RETURNING id,fulfillment_status,tracking_carrier,tracking_number,shipped_at,delivered_at", [itemId,nextStatus,trackingCarrier||null,trackingNumber||null,req.user.id]);
      return res.json({ success: true, item: updated.rows[0] });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not update fulfillment.", code: "FULFILLMENT_UPDATE_FAILED" });
    }
  });

  router.post("/products", authenticateToken, requireProductManager, async (req, res) => {
    const name = String(req.body?.name || "").trim().slice(0, 180);
    const description = String(req.body?.description || "").trim().slice(0, 5000);
    const sku = req.body?.sku == null ? null : String(req.body.sku).trim().slice(0, 80);
    const priceMinor = safeInteger(req.body?.priceMinor, 1, Number.MAX_SAFE_INTEGER);
    const stockQuantity = safeInteger(req.body?.stockQuantity ?? 0, 0, 1000000);
    const currency = String(req.body?.currency || "RWF").toUpperCase();
    const imageUrl = req.body?.imageUrl == null || req.body.imageUrl === "" ? null : String(req.body.imageUrl).trim();
    const category = String(req.body?.category || "General").trim().slice(0, 80) || "General";
    const requiresShipping = req.body?.requiresShipping !== false;
    const sellerUserId = isCommerceAdmin(req) ? null : req.user.id;
    if (!name || !priceMinor || stockQuantity === null || !CURRENCIES.has(currency)) {
      return res.status(400).json({ success: false, error: "Name, positive priceMinor, supported currency and valid stockQuantity are required.", code: "PRODUCT_INPUT_INVALID" });
    }
    if (imageUrl) {
      try { if (new URL(imageUrl).protocol !== "https:") throw new Error("HTTPS required"); }
      catch { return res.status(400).json({ success: false, error: "Product image URL must use HTTPS.", code: "PRODUCT_IMAGE_URL_INVALID" }); }
    }
    try {
      const result = await pool.query(
        "INSERT INTO commerce_products (name, description, sku, price_minor, currency, stock_quantity, image_url, category, requires_shipping, seller_user_id, active) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,TRUE) RETURNING id, name, description, sku, price_minor, currency, stock_quantity, image_url, category, requires_shipping, seller_user_id, active, created_at",
        [name, description, sku || null, priceMinor, currency, stockQuantity, imageUrl, category, requiresShipping, sellerUserId]
      );
      return res.status(201).json({ success: true, product: result.rows[0] });
    } catch (error) {
      if (error?.code === "23505") return res.status(409).json({ success: false, error: "That SKU is already in use.", code: "PRODUCT_SKU_CONFLICT" });
      return res.status(500).json({ success: false, error: "Could not create product.", code: "PRODUCT_CREATE_FAILED" });
    }
  });

  router.patch("/products/:productId", authenticateToken, requireProductManager, async (req, res) => {
    const productId = safeInteger(req.params.productId, 1, Number.MAX_SAFE_INTEGER);
    if (!productId) return res.status(400).json({ success: false, error: "Invalid product ID.", code: "PRODUCT_ID_INVALID" });
    const fields = [];
    const values = [];
    const body = req.body || {};
    const add = (column, value) => { values.push(value); fields.push(column + "=$" + values.length); };
    if (Object.prototype.hasOwnProperty.call(body, "name")) {
      const value = String(body.name || "").trim().slice(0, 180);
      if (!value) return res.status(400).json({ success: false, error: "Product name cannot be empty.", code: "PRODUCT_INPUT_INVALID" });
      add("name", value);
    }
    if (Object.prototype.hasOwnProperty.call(body, "description")) add("description", String(body.description || "").trim().slice(0, 5000));
    if (Object.prototype.hasOwnProperty.call(body, "category")) {
      const value = String(body.category || "").trim().slice(0, 80);
      if (!value) return res.status(400).json({ success: false, error: "Category cannot be empty.", code: "PRODUCT_INPUT_INVALID" });
      add("category", value);
    }
    if (Object.prototype.hasOwnProperty.call(body, "requiresShipping")) {
      if (typeof body.requiresShipping !== "boolean") return res.status(400).json({ success: false, error: "requiresShipping must be true or false.", code: "PRODUCT_INPUT_INVALID" });
      add("requires_shipping", body.requiresShipping);
    }
    if (Object.prototype.hasOwnProperty.call(body, "sku")) add("sku", body.sku == null || body.sku === "" ? null : String(body.sku).trim().slice(0, 80));
    if (Object.prototype.hasOwnProperty.call(body, "priceMinor")) {
      const value = safeInteger(body.priceMinor, 1, Number.MAX_SAFE_INTEGER);
      if (!value) return res.status(400).json({ success: false, error: "Price must be a positive integer in minor units.", code: "PRODUCT_INPUT_INVALID" });
      add("price_minor", value);
    }
    if (Object.prototype.hasOwnProperty.call(body, "currency")) {
      const value = String(body.currency).toUpperCase();
      if (!CURRENCIES.has(value)) return res.status(400).json({ success: false, error: "Unsupported currency.", code: "PRODUCT_INPUT_INVALID" });
      add("currency", value);
    }
    if (Object.prototype.hasOwnProperty.call(body, "stockQuantity")) {
      const value = safeInteger(body.stockQuantity, 0, 1000000);
      if (value === null) return res.status(400).json({ success: false, error: "Stock quantity must be a non-negative integer.", code: "PRODUCT_INPUT_INVALID" });
      add("stock_quantity", value);
    }
    if (Object.prototype.hasOwnProperty.call(body, "active")) {
      if (typeof body.active !== "boolean") return res.status(400).json({ success: false, error: "Active must be true or false.", code: "PRODUCT_INPUT_INVALID" });
      add("active", body.active);
    }
    if (Object.prototype.hasOwnProperty.call(body, "imageUrl")) {
      let value = body.imageUrl == null || body.imageUrl === "" ? null : String(body.imageUrl).trim();
      if (value) {
        try { if (new URL(value).protocol !== "https:") throw new Error("HTTPS required"); }
        catch { return res.status(400).json({ success: false, error: "Product image URL must use HTTPS.", code: "PRODUCT_IMAGE_URL_INVALID" }); }
      }
      add("image_url", value);
    }
    if (!fields.length) return res.status(400).json({ success: false, error: "No editable product fields were provided.", code: "PRODUCT_UPDATE_EMPTY" });
    values.push(productId);
    const productIdParam = values.length;
    values.push(isCommerceAdmin(req), req.user.id);
    const adminParam = values.length - 1;
    const userIdParam = values.length;
    try {
      const result = await pool.query(
        "UPDATE commerce_products SET " + fields.join(", ") + ", updated_at=CURRENT_TIMESTAMP WHERE id=$" + productIdParam + " AND ($" + adminParam + "::boolean OR seller_user_id=$" + userIdParam + ") RETURNING id, name, description, sku, price_minor, currency, stock_quantity, image_url, category, requires_shipping, seller_user_id, active, updated_at",
        values
      );
      if (!result.rows.length) return res.status(404).json({ success: false, error: "Product not found.", code: "PRODUCT_NOT_FOUND" });
      return res.json({ success: true, product: result.rows[0] });
    } catch (error) {
      if (error?.code === "23505") return res.status(409).json({ success: false, error: "That SKU is already in use.", code: "PRODUCT_SKU_CONFLICT" });
      return res.status(500).json({ success: false, error: "Could not update product.", code: "PRODUCT_UPDATE_FAILED" });
    }
  });

  router.get("/status", async (req, res) => {
    let shippingRates={};
    try{shippingRates=JSON.parse(String(env.COMMERCE_SHIPPING_RATES_JSON||"{}"));if(!shippingRates||typeof shippingRates!=="object"||Array.isArray(shippingRates))shippingRates={};}catch{shippingRates={};}
    const shippingCountries=Object.keys(shippingRates).filter(country=>shippingRates[country]&&typeof shippingRates[country]==="object"&&Object.values(shippingRates[country]).some(value=>Number.isSafeInteger(Number(value))&&Number(value)>=0));
    const taxRateBps=getTaxRateBps(env);
    const platformFeeBps=getPlatformFeeBps(env);
    const redirectConfigured=isHttpsUrl(env.FLW_REDIRECT_URL);
    const missingCommon=[...(!String(env.FLW_SECRET_KEY||"").trim()?["FLW_SECRET_KEY"]:[]),...(!String(env.FLW_SECRET_HASH||"").trim()?["FLW_SECRET_HASH"]:[])];
    const hostedMissing=[...missingCommon,...(!redirectConfigured?["FLW_REDIRECT_URL (HTTPS required)"]:[])];
    const mobileMoneyReady=missingCommon.length===0;
    const hostedCheckoutReady=hostedMissing.length===0;
    const webhookReady=Boolean(String(env.FLW_SECRET_HASH||"").trim());
    return res.json({success:true,payments:{provider:"Flutterwave",primaryMethod:"rwanda_mobile_money",mobileMoneyReady,hostedCheckoutReady,checkoutReady:hostedCheckoutReady,webhookReady,missingMobileMoneySettings:missingCommon,missingCheckoutSettings:hostedMissing,missingWebhookSettings:!webhookReady?["FLW_SECRET_HASH"]:[]},shipping:{configuredCountries:shippingCountries,physicalCheckoutRequiresConfiguredRate:true},tax:{rateBps:taxRateBps,explicitlyConfigured:env.COMMERCE_TAX_BPS!=null&&String(env.COMMERCE_TAX_BPS)!=="",valid:taxRateBps!==null},sellerPayouts:{platformFeeBps,automatedTransfers:false,manualProviderReferenceRequired:true},productImages:{maxBytes:2*1024*1024,storedIn:"PostgreSQL"}});
  });

  router.put("/products/:productId/image", authenticateToken, requireProductManager, async (req, res) => {
    const productId=safeInteger(req.params.productId,1,Number.MAX_SAFE_INTEGER);
    const mimeType=String(req.body?.mimeType||"").toLowerCase();
    const encoded=String(req.body?.dataBase64||"");
    const allowed=new Set(["image/jpeg","image/png","image/webp"]);
    const maxBytes=2*1024*1024;
    if(!productId)return res.status(400).json({success:false,error:"Invalid product ID.",code:"PRODUCT_ID_INVALID"});
    if(!allowed.has(mimeType))return res.status(400).json({success:false,error:"Only JPEG, PNG and WebP product images are supported.",code:"PRODUCT_IMAGE_TYPE_INVALID"});
    if(!encoded||encoded.length>Math.ceil(maxBytes*4/3)+8||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(encoded))return res.status(400).json({success:false,error:"Product image must be valid base64 and no larger than 2 MiB.",code:"PRODUCT_IMAGE_INVALID"});
    const image=Buffer.from(encoded,"base64");
    if(!image.length||image.length>maxBytes||image.toString("base64")!==encoded)return res.status(413).json({success:false,error:"Product image must be valid base64 and no larger than 2 MiB.",code:"PRODUCT_IMAGE_SIZE_INVALID"});
    const isJpeg=mimeType==="image/jpeg"&&image.length>=3&&image[0]===0xff&&image[1]===0xd8&&image[2]===0xff;
    const isPng=mimeType==="image/png"&&image.length>=8&&image.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]));
    const isWebp=mimeType==="image/webp"&&image.length>=12&&image.toString("ascii",0,4)==="RIFF"&&image.toString("ascii",8,12)==="WEBP";
    if(!isJpeg&&!isPng&&!isWebp)return res.status(400).json({success:false,error:"Image bytes do not match the declared image type.",code:"PRODUCT_IMAGE_SIGNATURE_INVALID"});
    try{
      const result=await pool.query("UPDATE commerce_products SET image_data=$3,image_mime_type=$4,image_byte_size=$5,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND ($2::boolean OR seller_user_id=$6) RETURNING id,image_byte_size", [productId,isCommerceAdmin(req),image,mimeType,image.length,req.user.id]);
      if(!result.rows.length)return res.status(404).json({success:false,error:"Product not found or not owned by this account.",code:"PRODUCT_NOT_FOUND"});
      return res.json({success:true,productId:Number(result.rows[0].id),imageByteSize:result.rows[0].image_byte_size,imageUrl:"/api/commerce/products/"+productId+"/image"});
    }catch(error){return res.status(500).json({success:false,error:"Could not save product image.",code:"PRODUCT_IMAGE_SAVE_FAILED"});}
  });

  router.get("/sellers/:sellerUserId/storefront", async (req, res) => {
    const sellerUserId = safeInteger(req.params.sellerUserId, 1, Number.MAX_SAFE_INTEGER);
    if (!sellerUserId) return res.status(400).json({ success: false, error: "Invalid seller ID.", code: "SELLER_ID_INVALID" });
    try {
      const sellerResult = await pool.query(
        "SELECT s.user_id, s.shop_name, s.description, s.created_at, COUNT(DISTINCT p.id)::int AS product_count, COALESCE(ROUND(AVG(rv.rating)::numeric,1),0) AS rating_average, COUNT(DISTINCT rv.id)::int AS review_count FROM commerce_sellers s LEFT JOIN commerce_products p ON p.seller_user_id=s.user_id AND p.active=TRUE LEFT JOIN commerce_product_reviews rv ON rv.product_id=p.id WHERE s.user_id=$1 AND s.status='approved' GROUP BY s.user_id,s.shop_name,s.description,s.created_at LIMIT 1",
        [sellerUserId]
      );
      if (!sellerResult.rows.length) return res.status(404).json({ success: false, error: "Approved storefront not found.", code: "STOREFRONT_NOT_FOUND" });
      const products = await pool.query(
        "SELECT p.id,p.name,p.description,p.price_minor,p.currency,p.stock_quantity,p.image_url,(p.image_data IS NOT NULL) AS has_image_upload,p.category,p.requires_shipping,COALESCE(rv.rating_average,0) AS rating_average,COALESCE(rv.review_count,0) AS review_count FROM commerce_products p LEFT JOIN (SELECT product_id,ROUND(AVG(rating)::numeric,1) AS rating_average,COUNT(*)::int AS review_count FROM commerce_product_reviews GROUP BY product_id) rv ON rv.product_id=p.id WHERE p.seller_user_id=$1 AND p.active=TRUE ORDER BY p.id DESC LIMIT 50",
        [sellerUserId]
      );
      return res.json({ success: true, storefront: sellerResult.rows[0], products: products.rows });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load storefront.", code: "STOREFRONT_LOAD_FAILED" });
    }
  });

  router.get("/products", async (req, res) => {
    try {
      await releaseExpiredReservations(pool);
      const limit = Math.min(100, Math.max(1, Number.parseInt(req.query.limit, 10) || 50));
      const search = String(req.query.q || "").trim().slice(0, 120);
      const category = String(req.query.category || "").trim().slice(0, 80);
      const sort = String(req.query.sort || "newest");
      const orderBy = ({ newest: "p.id DESC", price_asc: "p.price_minor ASC, p.id DESC", price_desc: "p.price_minor DESC, p.id DESC", name_asc: "p.name ASC, p.id DESC", rating: "rating_average DESC, p.id DESC" })[sort] || "p.id DESC";
      const result = await pool.query(
        "SELECT p.id, p.seller_user_id, p.name, p.description, p.sku, p.price_minor, p.currency, p.stock_quantity, p.image_url, (p.image_data IS NOT NULL) AS has_image_upload, p.category, p.requires_shipping, COALESCE(s.shop_name, 'Nkwasibwe Market') AS seller_name, COALESCE(rv.rating_average, 0) AS rating_average, COALESCE(rv.review_count, 0) AS review_count FROM commerce_products p LEFT JOIN commerce_sellers s ON s.user_id=p.seller_user_id AND s.status='approved' LEFT JOIN (SELECT product_id, ROUND(AVG(rating)::numeric, 1) AS rating_average, COUNT(*)::int AS review_count FROM commerce_product_reviews GROUP BY product_id) rv ON rv.product_id=p.id WHERE p.active=TRUE AND (p.seller_user_id IS NULL OR s.user_id IS NOT NULL) AND ($1='' OR p.name ILIKE '%' || $1 || '%' OR p.description ILIKE '%' || $1 || '%' OR p.sku ILIKE '%' || $1 || '%') AND ($2='' OR p.category=$2) ORDER BY " + orderBy + " LIMIT $3",
        [search, category, limit]
      );
      const categories = await pool.query("SELECT DISTINCT category FROM commerce_products WHERE active=TRUE ORDER BY category LIMIT 100");
      return res.json({ success: true, products: result.rows, categories: categories.rows.map(row => row.category) });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load products.", code: "PRODUCTS_LOAD_FAILED" });
    }
  });

  router.get("/products/:productId/image", async (req, res) => {
    const productId=safeInteger(req.params.productId,1,Number.MAX_SAFE_INTEGER);
    if(!productId)return res.status(400).json({success:false,error:"Invalid product ID.",code:"PRODUCT_ID_INVALID"});
    try{
      const result=await pool.query("SELECT p.image_data,p.image_mime_type FROM commerce_products p LEFT JOIN commerce_sellers s ON s.user_id=p.seller_user_id AND s.status='approved' WHERE p.id=$1 AND p.active=TRUE AND p.image_data IS NOT NULL AND (p.seller_user_id IS NULL OR s.user_id IS NOT NULL) LIMIT 1",[productId]);
      if(!result.rows.length)return res.status(404).json({success:false,error:"Product image not found.",code:"PRODUCT_IMAGE_NOT_FOUND"});
      const row=result.rows[0];const image=Buffer.isBuffer(row.image_data)?row.image_data:Buffer.from(row.image_data);
      res.set("Content-Type",row.image_mime_type).set("Content-Length",String(image.length)).set("X-Content-Type-Options","nosniff").set("Cache-Control","public, max-age=3600, stale-while-revalidate=300");
      return res.status(200).send(image);
    }catch(error){return res.status(500).json({success:false,error:"Could not load product image.",code:"PRODUCT_IMAGE_LOAD_FAILED"});}
  });

  router.get("/products/:productId/reviews", async (req, res) => {
    const productId = safeInteger(req.params.productId, 1, Number.MAX_SAFE_INTEGER);
    if (!productId) return res.status(400).json({ success: false, error: "Invalid product ID.", code: "PRODUCT_ID_INVALID" });
    try {
      const result = await pool.query("SELECT rating, review_text, created_at FROM commerce_product_reviews WHERE product_id=$1 ORDER BY created_at DESC LIMIT 100", [productId]);
      return res.json({ success: true, reviews: result.rows });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load reviews.", code: "REVIEWS_LOAD_FAILED" });
    }
  });

  router.post("/products/:productId/reviews", authenticateToken, async (req, res) => {
    const productId = safeInteger(req.params.productId, 1, Number.MAX_SAFE_INTEGER);
    const rating = safeInteger(req.body?.rating, 1, 5);
    const reviewText = String(req.body?.reviewText || "").trim().slice(0, 2000);
    if (!productId || !rating) return res.status(400).json({ success: false, error: "A product ID and rating from 1 to 5 are required.", code: "REVIEW_INPUT_INVALID" });
    try {
      const purchased = await pool.query("SELECT 1 FROM commerce_orders o JOIN commerce_order_items oi ON oi.order_id=o.id WHERE o.user_id=$1 AND oi.product_id=$2 AND o.status='paid' LIMIT 1", [req.user.id, productId]);
      if (!purchased.rows.length) return res.status(403).json({ success: false, error: "Reviews are available only after this account has paid for the product.", code: "REVIEW_PURCHASE_REQUIRED" });
      const result = await pool.query("INSERT INTO commerce_product_reviews (user_id, product_id, rating, review_text) VALUES ($1,$2,$3,$4) ON CONFLICT (user_id, product_id) DO UPDATE SET rating=EXCLUDED.rating, review_text=EXCLUDED.review_text, updated_at=CURRENT_TIMESTAMP RETURNING rating, review_text, created_at, updated_at", [req.user.id, productId, rating, reviewText]);
      return res.status(201).json({ success: true, review: result.rows[0] });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not save review.", code: "REVIEW_SAVE_FAILED" });
    }
  });

  router.get("/wishlist", authenticateToken, async (req, res) => {
    try {
      const result = await pool.query("SELECT p.id, p.name, p.description, p.price_minor, p.currency, p.stock_quantity, p.image_url, p.category, p.requires_shipping, w.created_at AS saved_at FROM commerce_wishlist_items w JOIN commerce_products p ON p.id=w.product_id WHERE w.user_id=$1 AND p.active=TRUE ORDER BY w.created_at DESC", [req.user.id]);
      return res.json({ success: true, products: result.rows });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load wishlist.", code: "WISHLIST_LOAD_FAILED" });
    }
  });

  router.put("/wishlist/:productId", authenticateToken, async (req, res) => {
    const productId = safeInteger(req.params.productId, 1, Number.MAX_SAFE_INTEGER);
    if (!productId || typeof req.body?.saved !== "boolean") return res.status(400).json({ success: false, error: "A valid product ID and saved boolean are required.", code: "WISHLIST_INPUT_INVALID" });
    try {
      if (req.body.saved) {
        const product = await pool.query("SELECT id FROM commerce_products WHERE id=$1 AND active=TRUE", [productId]);
        if (!product.rows.length) return res.status(404).json({ success: false, error: "Product not found.", code: "PRODUCT_NOT_FOUND" });
        await pool.query("INSERT INTO commerce_wishlist_items (user_id, product_id) VALUES ($1,$2) ON CONFLICT (user_id, product_id) DO NOTHING", [req.user.id, productId]);
      } else {
        await pool.query("DELETE FROM commerce_wishlist_items WHERE user_id=$1 AND product_id=$2", [req.user.id, productId]);
      }
      return res.json({ success: true, saved: req.body.saved });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not update wishlist.", code: "WISHLIST_UPDATE_FAILED" });
    }
  });

  router.get("/addresses", authenticateToken, async (req, res) => {
    try {
      const result = await pool.query("SELECT id, label, recipient_name, phone, country, region, city, address_line1, address_line2, postal_code, is_default, created_at, updated_at FROM commerce_addresses WHERE user_id=$1 ORDER BY is_default DESC, updated_at DESC", [req.user.id]);
      return res.json({ success: true, addresses: result.rows });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load addresses.", code: "ADDRESSES_LOAD_FAILED" });
    }
  });

  router.post("/addresses", authenticateToken, async (req, res) => {
    const body = req.body || {};
    const address = {
      label: String(body.label || "").trim().slice(0, 80),
      recipientName: String(body.recipientName || "").trim().slice(0, 160),
      phone: String(body.phone || "").trim().slice(0, 40),
      country: String(body.country || "").trim().slice(0, 100),
      region: String(body.region || "").trim().slice(0, 120),
      city: String(body.city || "").trim().slice(0, 120),
      addressLine1: String(body.addressLine1 || "").trim().slice(0, 240),
      addressLine2: String(body.addressLine2 || "").trim().slice(0, 240),
      postalCode: String(body.postalCode || "").trim().slice(0, 40),
      isDefault: body.isDefault === true
    };
    if (!address.label || !address.recipientName || address.phone.length < 3 || address.country.length < 2 || !address.city || !address.addressLine1) {
      return res.status(400).json({ success: false, error: "Label, recipient, phone, country, city and first address line are required.", code: "ADDRESS_INPUT_INVALID" });
    }
    try {
      const result = await pool.query(
        "WITH reset AS (UPDATE commerce_addresses SET is_default=FALSE, updated_at=CURRENT_TIMESTAMP WHERE user_id=$1 AND $11::boolean RETURNING id) INSERT INTO commerce_addresses (user_id,label,recipient_name,phone,country,region,city,address_line1,address_line2,postal_code,is_default) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id,label,recipient_name,phone,country,region,city,address_line1,address_line2,postal_code,is_default,created_at,updated_at",
        [req.user.id,address.label,address.recipientName,address.phone,address.country,address.region,address.city,address.addressLine1,address.addressLine2,address.postalCode,address.isDefault]
      );
      return res.status(201).json({ success: true, address: result.rows[0] });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not save address.", code: "ADDRESS_SAVE_FAILED" });
    }
  });

  router.put("/addresses/:addressId/default", authenticateToken, async (req, res) => {
    const addressId = safeInteger(req.params.addressId, 1, Number.MAX_SAFE_INTEGER);
    if (!addressId) return res.status(400).json({ success: false, error: "Invalid address ID.", code: "ADDRESS_ID_INVALID" });
    const client = typeof pool.connect === "function" ? await pool.connect() : null;
    if (!client) return res.status(503).json({ success: false, error: "Address update requires transaction support.", code: "ADDRESS_TRANSACTION_UNAVAILABLE" });
    try {
      await client.query("BEGIN");
      const owned = await client.query("SELECT id FROM commerce_addresses WHERE id=$1 AND user_id=$2 FOR UPDATE", [addressId, req.user.id]);
      if (!owned.rows.length) { await client.query("ROLLBACK"); return res.status(404).json({ success: false, error: "Address not found.", code: "ADDRESS_NOT_FOUND" }); }
      await client.query("UPDATE commerce_addresses SET is_default=FALSE,updated_at=CURRENT_TIMESTAMP WHERE user_id=$1", [req.user.id]);
      await client.query("UPDATE commerce_addresses SET is_default=TRUE,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND user_id=$2", [addressId, req.user.id]);
      await client.query("COMMIT");
      return res.json({ success: true, defaultAddressId: addressId });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      return res.status(500).json({ success: false, error: "Could not set default address.", code: "ADDRESS_DEFAULT_FAILED" });
    } finally { client.release(); }
  });

  router.delete("/addresses/:addressId", authenticateToken, async (req, res) => {
    const addressId = safeInteger(req.params.addressId, 1, Number.MAX_SAFE_INTEGER);
    if (!addressId) return res.status(400).json({ success: false, error: "Invalid address ID.", code: "ADDRESS_ID_INVALID" });
    try {
      const result = await pool.query("DELETE FROM commerce_addresses WHERE id=$1 AND user_id=$2 RETURNING id", [addressId, req.user.id]);
      if (!result.rows.length) return res.status(404).json({ success: false, error: "Address not found.", code: "ADDRESS_NOT_FOUND" });
      return res.json({ success: true, deleted: true });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not delete address.", code: "ADDRESS_DELETE_FAILED" });
    }
  });

  router.get("/cart", authenticateToken, async (req, res) => {
    try {
      const result = await pool.query(
        "SELECT p.id AS product_id, p.name, p.description, p.price_minor, p.currency, p.stock_quantity, p.image_url, p.requires_shipping, c.quantity, (p.price_minor * c.quantity) AS line_total_minor FROM commerce_cart_items c JOIN commerce_products p ON p.id=c.product_id WHERE c.user_id=$1 AND p.active=TRUE ORDER BY c.updated_at DESC",
        [req.user.id]
      );
      return res.json({ success: true, items: result.rows });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load cart.", code: "CART_LOAD_FAILED" });
    }
  });

  router.put("/cart/items/:productId", authenticateToken, async (req, res) => {
    const productId = safeInteger(req.params.productId, 1, Number.MAX_SAFE_INTEGER);
    const quantity = safeInteger(req.body?.quantity, 0, MAX_QUANTITY);
    if (!productId || quantity === null) {
      return res.status(400).json({ success: false, error: "Use a valid product ID and quantity from 0 to 99.", code: "CART_ITEM_INVALID" });
    }
    try {
      const product = await pool.query("SELECT id, stock_quantity FROM commerce_products WHERE id=$1 AND active=TRUE", [productId]);
      if (!product.rows.length) return res.status(404).json({ success: false, error: "Product not found.", code: "PRODUCT_NOT_FOUND" });
      if (quantity > Number(product.rows[0].stock_quantity)) {
        return res.status(409).json({ success: false, error: "Requested quantity exceeds current stock.", code: "INSUFFICIENT_STOCK" });
      }
      if (quantity === 0) {
        await pool.query("DELETE FROM commerce_cart_items WHERE user_id=$1 AND product_id=$2", [req.user.id, productId]);
        return res.json({ success: true, removed: true });
      }
      const result = await pool.query(
        "INSERT INTO commerce_cart_items (user_id, product_id, quantity) VALUES ($1,$2,$3) ON CONFLICT (user_id, product_id) DO UPDATE SET quantity=EXCLUDED.quantity, updated_at=CURRENT_TIMESTAMP RETURNING user_id, product_id, quantity",
        [req.user.id, productId, quantity]
      );
      return res.json({ success: true, item: result.rows[0] });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not update cart.", code: "CART_UPDATE_FAILED" });
    }
  });

  router.get("/orders", authenticateToken, async (req, res) => {
    try {
      await releaseExpiredReservations(pool);
      const result = await pool.query(
        "SELECT id, tx_ref, status, currency, total_minor, subtotal_minor, discount_minor, shipping_minor, tax_minor, tax_rate_bps, coupon_code, provider, checkout_url, shipping_address, expires_at, created_at, updated_at, paid_at FROM commerce_orders WHERE user_id = $1 ORDER BY created_at DESC LIMIT 100",
        [req.user.id]
      );
      return res.json({ success: true, orders: result.rows });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load orders.", code: "ORDERS_LOAD_FAILED" });
    }
  });

  router.get("/orders/:orderId", authenticateToken, async (req, res) => {
    const orderId = safeInteger(req.params.orderId, 1, Number.MAX_SAFE_INTEGER);
    if (!orderId) return res.status(400).json({ success: false, error: "Invalid order ID.", code: "ORDER_ID_INVALID" });
    try {
      const result = await pool.query("SELECT id, tx_ref, status, currency, total_minor, subtotal_minor, discount_minor, shipping_minor, tax_minor, tax_rate_bps, coupon_code, provider, provider_transaction_id, checkout_url, shipping_address, expires_at, stock_released_at, created_at, updated_at, paid_at FROM commerce_orders WHERE id=$1 AND user_id=$2 LIMIT 1", [orderId, req.user.id]);
      if (!result.rows.length) return res.status(404).json({ success: false, error: "Order not found.", code: "ORDER_NOT_FOUND" });
      const items = await pool.query("SELECT product_id, product_name, quantity, unit_price_minor, line_total_minor, fulfillment_status, tracking_carrier, tracking_number, shipped_at, delivered_at FROM commerce_order_items WHERE order_id=$1 ORDER BY id", [orderId]);
      return res.json({ success: true, order: result.rows[0], items: items.rows });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not load order details.", code: "ORDER_DETAILS_FAILED" });
    }
  });

  router.get("/orders/:orderId/receipt", authenticateToken, async (req, res) => {
    const orderId=safeInteger(req.params.orderId,1,Number.MAX_SAFE_INTEGER);
    if(!orderId)return res.status(400).json({success:false,error:"Invalid order ID.",code:"ORDER_ID_INVALID"});
    try{
      const result=await pool.query("SELECT id,tx_ref,status,currency,total_minor,subtotal_minor,discount_minor,shipping_minor,tax_minor,coupon_code,shipping_address,created_at,paid_at FROM commerce_orders WHERE id=$1 AND user_id=$2 LIMIT 1",[orderId,req.user.id]);
      if(!result.rows.length)return res.status(404).json({success:false,error:"Order not found.",code:"ORDER_NOT_FOUND"});
      const order=result.rows[0];
      if(order.status!=="paid"&&order.status!=="refunded")return res.status(409).json({success:false,error:"A receipt is available only after payment is confirmed.",code:"ORDER_NOT_PAID"});
      const items=await pool.query("SELECT oi.product_name,oi.quantity,oi.unit_price_minor,oi.line_total_minor,oi.fulfillment_status,oi.tracking_carrier,oi.tracking_number,COALESCE(s.shop_name,'Nkwasibwe Market') AS seller_name FROM commerce_order_items oi LEFT JOIN commerce_sellers s ON s.user_id=oi.seller_user_id WHERE oi.order_id=$1 ORDER BY oi.id",[orderId]);
      const address=order.shipping_address||{};
      const rows=items.rows.map(item=>"<tr><td>"+escapeHtml(item.product_name)+"<br><small>"+escapeHtml(item.seller_name)+"</small></td><td>"+escapeHtml(item.quantity)+"</td><td>"+escapeHtml(formatMinorAmount(item.unit_price_minor,order.currency))+"</td><td>"+escapeHtml(formatMinorAmount(item.line_total_minor,order.currency))+"</td><td>"+escapeHtml(item.fulfillment_status||"pending")+(item.tracking_number?"<br><small>"+escapeHtml(item.tracking_carrier||"Carrier")+": "+escapeHtml(item.tracking_number)+"</small>":"")+"</td></tr>").join("");
      const shipping=[address.recipient_name,address.phone,address.address_line1,address.address_line2,address.city,address.region,address.country].filter(Boolean).map(escapeHtml).join(", ");
      const html="<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><title>Receipt #"+escapeHtml(order.id)+"</title><style>body{font-family:Arial,sans-serif;color:#172033;max-width:900px;margin:32px auto;padding:0 20px}header{display:flex;justify-content:space-between;gap:20px;align-items:flex-start;border-bottom:2px solid #172033;padding-bottom:16px}h1{margin:0}small{color:#5b6474}table{width:100%;border-collapse:collapse;margin:24px 0}th,td{text-align:left;padding:10px;border-bottom:1px solid #d8dde5;vertical-align:top}th{background:#f3f5f8}.totals{margin-left:auto;width:min(100%,360px)}.totals div{display:flex;justify-content:space-between;gap:16px;padding:7px 0}.total{font-size:20px;font-weight:bold;border-top:2px solid #172033;margin-top:8px;padding-top:12px!important}.meta{line-height:1.8}.print{margin:12px 0 20px;padding:10px 16px;background:#172033;color:#fff;border:0;border-radius:8px;cursor:pointer}@media print{body{margin:0;max-width:none}.print{display:none}}</style></head><body><header><div><h1>Nkwasibwe Market</h1><p>Payment receipt / order invoice</p></div><div class=\"meta\"><strong>Receipt #"+escapeHtml(order.id)+"</strong><br>Order reference: "+escapeHtml(order.tx_ref)+"<br>Payment status: "+escapeHtml(order.status)+"<br>Created: "+escapeHtml(order.created_at?new Date(order.created_at).toLocaleString():"—")+"<br>Paid: "+escapeHtml(order.paid_at?new Date(order.paid_at).toLocaleString():"—")+"</div></header><button class=\"print\" type=\"button\" onclick=\"window.print()\">Print / Save as PDF</button>"+(shipping?"<h2>Delivery address</h2><p>"+shipping+"</p>":"")+"<h2>Items</h2><table><thead><tr><th>Product / seller</th><th>Qty</th><th>Unit price</th><th>Line total</th><th>Fulfillment</th></tr></thead><tbody>"+rows+"</tbody></table><section class=\"totals\"><div><span>Subtotal</span><strong>"+escapeHtml(formatMinorAmount(order.subtotal_minor,order.currency))+"</strong></div>"+(Number(order.discount_minor)>0?"<div><span>Coupon "+escapeHtml(order.coupon_code)+"</span><strong>−"+escapeHtml(formatMinorAmount(order.discount_minor,order.currency))+"</strong></div>":"")+"<div><span>Shipping</span><strong>"+escapeHtml(formatMinorAmount(order.shipping_minor,order.currency))+"</strong></div><div><span>Tax</span><strong>"+escapeHtml(formatMinorAmount(order.tax_minor,order.currency))+"</strong></div><div class=\"total\"><span>"+(order.status==="refunded"?"Order total":"Total paid")+"</span><strong>"+escapeHtml(formatMinorAmount(order.total_minor,order.currency))+"</strong></div></section><p><small>This receipt reflects the order and payment status recorded by Nkwasibwe Market.</small></p></body></html>";
      return res.status(200).set("Content-Type","text/html; charset=utf-8").set("Content-Disposition",'inline; filename="receipt-order-'+orderId+'.html"').set("X-Content-Type-Options","nosniff").set("Cache-Control","no-store").send(html);
    }catch(error){return res.status(500).json({success:false,error:"Could not generate order receipt.",code:"ORDER_RECEIPT_FAILED"});}
  });

  router.post("/orders/:orderId/refund-request", authenticateToken, async (req, res) => {
    const orderId=safeInteger(req.params.orderId,1,Number.MAX_SAFE_INTEGER);
    const reason=String(req.body?.reason||"").trim().slice(0,2000);
    if(!orderId||reason.length<5)return res.status(400).json({success:false,error:"Provide an order ID and a refund/return reason of at least 5 characters.",code:"REFUND_REQUEST_INVALID"});
    try{
      const order=await pool.query("SELECT id,status FROM commerce_orders WHERE id=$1 AND user_id=$2 LIMIT 1",[orderId,req.user.id]);
      if(!order.rows.length)return res.status(404).json({success:false,error:"Order not found.",code:"ORDER_NOT_FOUND"});
      if(order.rows[0].status!=="paid")return res.status(409).json({success:false,error:"Only paid orders can request a refund or return.",code:"ORDER_NOT_PAID"});
      const result=await pool.query("INSERT INTO commerce_refund_requests (order_id,user_id,reason) VALUES ($1,$2,$3) RETURNING id,order_id,reason,status,created_at",[orderId,req.user.id,reason]);
      return res.status(201).json({success:true,refundRequest:result.rows[0]});
    }catch(error){if(error?.code==="23505")return res.status(409).json({success:false,error:"A refund/return request already exists for this order.",code:"REFUND_REQUEST_EXISTS"});return res.status(500).json({success:false,error:"Could not submit refund request.",code:"REFUND_REQUEST_FAILED"});}
  });

  router.get("/orders/:orderId/refund-request", authenticateToken, async (req, res) => {
    const orderId=safeInteger(req.params.orderId,1,Number.MAX_SAFE_INTEGER);
    if(!orderId)return res.status(400).json({success:false,error:"Invalid order ID.",code:"ORDER_ID_INVALID"});
    try{
      const owned=await pool.query("SELECT id FROM commerce_orders WHERE id=$1 AND user_id=$2 LIMIT 1",[orderId,req.user.id]);
      if(!owned.rows.length)return res.status(404).json({success:false,error:"Order not found.",code:"ORDER_NOT_FOUND"});
      const result=await pool.query("SELECT id,order_id,reason,status,admin_note,provider_refund_reference,created_at,updated_at,reviewed_at FROM commerce_refund_requests WHERE order_id=$1 AND user_id=$2 LIMIT 1",[orderId,req.user.id]);
      return res.json({success:true,refundRequest:result.rows[0]||null});
    }catch(error){return res.status(500).json({success:false,error:"Could not load refund request.",code:"REFUND_REQUEST_LOAD_FAILED"});}
  });

  router.get("/refund-requests", authenticateToken, requireCommerceAdmin, async (req, res) => {
    try{
      const result=await pool.query("SELECT r.id,r.order_id,r.user_id,r.reason,r.status,r.admin_note,r.provider_refund_reference,r.created_at,r.updated_at,r.reviewed_at,o.currency,o.total_minor FROM commerce_refund_requests r JOIN commerce_orders o ON o.id=r.order_id ORDER BY CASE r.status WHEN 'pending' THEN 0 WHEN 'approved' THEN 1 ELSE 2 END,r.created_at DESC LIMIT 200");
      return res.json({success:true,refundRequests:result.rows});
    }catch(error){return res.status(500).json({success:false,error:"Could not load refund requests.",code:"REFUND_REQUESTS_LOAD_FAILED"});}
  });

  router.patch("/refund-requests/:requestId", authenticateToken, requireCommerceAdmin, async (req, res) => {
    const requestId=safeInteger(req.params.requestId,1,Number.MAX_SAFE_INTEGER);
    const status=String(req.body?.status||"");
    const adminNote=String(req.body?.adminNote||"").trim().slice(0,2000);
    const providerReference=String(req.body?.providerRefundReference||"").trim().slice(0,200);
    if(!requestId||!["approved","rejected","refunded"].includes(status)||(status==="refunded"&&!/^[A-Za-z0-9_.:-]{3,200}$/.test(providerReference)))return res.status(400).json({success:false,error:"Provide a valid refund status; a completed external provider refund reference is required for refunded.",code:"REFUND_REVIEW_INVALID"});
    const client=typeof pool.connect==="function"?await pool.connect():null;
    if(!client)return res.status(503).json({success:false,error:"Refund review requires transactional database support.",code:"REFUND_TRANSACTION_UNAVAILABLE"});
    try{
      await client.query("BEGIN");
      const current=await client.query("SELECT id,order_id,status FROM commerce_refund_requests WHERE id=$1 FOR UPDATE",[requestId]);
      if(!current.rows.length){await client.query("ROLLBACK");return res.status(404).json({success:false,error:"Refund request not found.",code:"REFUND_REQUEST_NOT_FOUND"});}
      const allowed=current.rows[0].status==="pending"?["approved","rejected"]:current.rows[0].status==="approved"?["refunded"]:[];
      if(!allowed.includes(status)){await client.query("ROLLBACK");return res.status(409).json({success:false,error:"That refund request status transition is not allowed.",code:"REFUND_TRANSITION_INVALID"});}
      if(status==="refunded"){
        const order=await client.query("SELECT id,status FROM commerce_orders WHERE id=$1 FOR UPDATE",[current.rows[0].order_id]);
        if(!order.rows.length||order.rows[0].status!=="paid"){await client.query("ROLLBACK");return res.status(409).json({success:false,error:"Only a currently paid order can be marked refunded.",code:"ORDER_NOT_PAID"});}
      }
      const updated=await client.query("UPDATE commerce_refund_requests SET status=$2,admin_note=$3,provider_refund_reference=$4,reviewed_by=$5,reviewed_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=$1 RETURNING id,order_id,status,admin_note,provider_refund_reference,reviewed_at",[requestId,status,adminNote,providerReference||null,req.user.id]);
      if(status==="refunded"){
        const orderUpdate=await client.query("UPDATE commerce_orders SET status='refunded',updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='paid' RETURNING id",[current.rows[0].order_id]);
        if(!orderUpdate.rows.length){await client.query("ROLLBACK");return res.status(409).json({success:false,error:"Order state changed before the refund was recorded.",code:"ORDER_NOT_PAID"});}
        await client.query("UPDATE commerce_seller_ledger SET reversed_net_minor=net_minor,refund_reference=$2,reversed_at=CURRENT_TIMESTAMP WHERE order_id=$1 AND reversed_net_minor=0",[current.rows[0].order_id,providerReference]);
      }
      await client.query("COMMIT");
      return res.json({success:true,refundRequest:updated.rows[0]});
    }catch(error){try{await client.query("ROLLBACK");}catch{}return res.status(500).json({success:false,error:"Could not review refund request.",code:"REFUND_REVIEW_FAILED"});}
    finally{client.release();}
  });

  router.post("/checkout", authenticateToken, async (req, res) => {
    // Merchant onboarding must be explicitly approved before any checkout can
    // create an order, reserve stock, or contact Flutterwave. Missing status
    // always fails closed; credentials alone never activate collections.
    const merchantApproved = String(env.FLW_ACCOUNT_STATUS || "unregistered").trim().toLowerCase() === "approved";
    const paymentsEnabled = String(env.FLW_PAYMENTS_ENABLED || "false").trim().toLowerCase() === "true";
    if (!merchantApproved || !paymentsEnabled) {
      return res.status(503).json({
        success: false,
        code: "PAYMENTS_DISABLED_UNTIL_MERCHANT_APPROVED",
        error: "Checkout is disabled until the merchant account is approved and payments are explicitly enabled."
      });
    }
    if (!env.FLW_SECRET_KEY || !env.FLW_SECRET_HASH) {
      return res.status(503).json({
        success: false,
        code: "PAYMENT_PROVIDER_NOT_CONFIGURED",
        error: "Hosted checkout is disabled until Flutterwave credentials and webhook secret are configured."
      });
    }
    const paymentMethod = String(req.body?.paymentMethod || "hosted_checkout");
    if (!["hosted_checkout","rwanda_mobile_money"].includes(paymentMethod)) return res.status(400).json({success:false,code:"PAYMENT_METHOD_UNSUPPORTED",error:"Choose Rwanda Mobile Money or Hosted Checkout."});
    const phoneNumber = String(req.body?.phoneNumber || "").replace(/[\s()+-]/g,"");
    if (paymentMethod === "rwanda_mobile_money" && !/^(?:0[7]\d{8}|2507\d{8})$/.test(phoneNumber)) return res.status(400).json({success:false,code:"RWANDA_PHONE_INVALID",error:"Enter a valid Rwanda mobile money number."});
    if (paymentMethod === "hosted_checkout" && !isHttpsUrl(env.FLW_REDIRECT_URL)) return res.status(503).json({success:false,code:"CHECKOUT_CONFIGURATION_INCOMPLETE",error:"FLW_REDIRECT_URL must be a valid HTTPS storefront URL."});
    if (typeof fetchImpl !== "function") {
      return res.status(503).json({ success: false, code: "PAYMENT_FETCH_UNAVAILABLE", error: "Payment gateway request support is unavailable." });
    }
    const platformFeeBps = getPlatformFeeBps(env);
    if (platformFeeBps === null) return res.status(503).json({ success: false, code: "PLATFORM_FEE_CONFIGURATION_INVALID", error: "Platform fee must be an integer between 0 and 3000 basis points." });
    const input = req.body?.items;
    if (!Array.isArray(input) || input.length < 1 || input.length > MAX_ITEMS) {
      return res.status(400).json({ success: false, code: "CART_INVALID", error: "Provide between 1 and 50 cart items." });
    }
    const quantities = new Map();
    for (const item of input) {
      const id = safeInteger(item?.productId, 1, Number.MAX_SAFE_INTEGER);
      const quantity = safeInteger(item?.quantity, 1, MAX_QUANTITY);
      if (!id || !quantity) return res.status(400).json({ success: false, code: "CART_ITEM_INVALID", error: "Each cart item needs a valid productId and quantity from 1 to 99." });
      quantities.set(id, (quantities.get(id) || 0) + quantity);
      if (quantities.get(id) > MAX_QUANTITY) return res.status(400).json({ success: false, code: "CART_QUANTITY_LIMIT", error: "A product quantity cannot exceed 99." });
    }

    const idempotencyKey = String(req.get("Idempotency-Key") || "").trim();
    if (!/^[A-Za-z0-9._:-]{16,128}$/.test(idempotencyKey)) {
      return res.status(400).json({
        success: false,
        code: "IDEMPOTENCY_KEY_REQUIRED",
        error: "Provide an Idempotency-Key between 16 and 128 safe characters for checkout."
      });
    }
    const couponCode = String(req.body?.couponCode || "").trim().toUpperCase().slice(0, 40) || null;
    const requestFingerprint = crypto.createHash("sha256").update(JSON.stringify({
      paymentMethod,
      phoneNumber: paymentMethod === "rwanda_mobile_money" ? phoneNumber : null,
      items: [...quantities.entries()]
        .map(([productId, quantity]) => ({ productId: Number(productId), quantity }))
        .sort((a, b) => a.productId - b.productId),
      addressId: safeInteger(req.body?.addressId, 1, Number.MAX_SAFE_INTEGER) || null,
      couponCode
    })).digest("hex");

    try { await releaseExpiredReservations(pool); }
    catch (error) { return res.status(503).json({ success: false, code: "STOCK_RESERVATION_CLEANUP_FAILED", error: "Could not safely release expired stock reservations." }); }
    const client = typeof pool.connect === "function" ? await pool.connect() : null;
    if (!client) return res.status(503).json({ success: false, code: "CHECKOUT_TRANSACTION_UNAVAILABLE", error: "Secure checkout requires transactional database support." });
    let orderId;
    let orderExpiresAt;
    let txRef;
    let totalMinor;
    let subtotalMinor;
    let discountMinor = 0;
    let shippingMinor = 0;
    let taxMinor = 0;
    let taxRateBps = 0;
    let currency;
    const providerName = paymentMethod === "rwanda_mobile_money" ? "flutterwave_rwanda_mobile_money" : "flutterwave";
    try {
      await client.query("BEGIN");
      // Serialize duplicate requests for this account/key before reading stock or creating an order.
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [String(req.user.id) + ":" + idempotencyKey]);
      const existingResult = await client.query(
        "SELECT id,tx_ref,status,currency,total_minor,subtotal_minor,discount_minor,shipping_minor,tax_minor,tax_rate_bps,platform_fee_bps,coupon_code,provider,checkout_url,request_fingerprint FROM commerce_orders WHERE user_id=$1 AND idempotency_key=$2 FOR UPDATE",
        [req.user.id, idempotencyKey]
      );
      if (existingResult.rows.length) {
        await client.query("ROLLBACK");
        return sendExistingCheckoutReplay(res, existingResult.rows[0], requestFingerprint);
      }
      const ids = [...quantities.keys()];
      const productResult = await client.query(
        "SELECT p.id, p.name, p.price_minor, p.currency, p.stock_quantity, p.requires_shipping, p.seller_user_id FROM commerce_products p WHERE p.active = TRUE AND (p.seller_user_id IS NULL OR EXISTS (SELECT 1 FROM commerce_sellers s WHERE s.user_id=p.seller_user_id AND s.status='approved')) AND p.id = ANY($1::bigint[]) FOR UPDATE",
        [ids]
      );
      if (productResult.rows.length !== ids.length) {
        await client.query("ROLLBACK");
        return res.status(400).json({ success: false, code: "PRODUCT_UNAVAILABLE", error: "One or more products are unavailable." });
      }
      const products = new Map(productResult.rows.map(product => [String(product.id), product]));
      const currencies = new Set(productResult.rows.map(product => product.currency));
      if (currencies.size !== 1 || !CURRENCIES.has(productResult.rows[0].currency)) {
        await client.query("ROLLBACK");
        return res.status(400).json({ success: false, code: "CURRENCY_MISMATCH", error: "Cart items must use the same supported currency." });
      }
      currency = productResult.rows[0].currency;
      const requiresShipping = productResult.rows.some(product => product.requires_shipping !== false);
      let shippingAddress = null;
      if (requiresShipping) {
        const addressId = safeInteger(req.body?.addressId, 1, Number.MAX_SAFE_INTEGER);
        if (!addressId) {
          await client.query("ROLLBACK");
          return res.status(400).json({ success: false, code: "SHIPPING_ADDRESS_REQUIRED", error: "Select a saved shipping address before checkout." });
        }
        const addressResult = await client.query("SELECT label, recipient_name, phone, country, region, city, address_line1, address_line2, postal_code FROM commerce_addresses WHERE id=$1 AND user_id=$2", [addressId, req.user.id]);
        if (!addressResult.rows.length) {
          await client.query("ROLLBACK");
          return res.status(400).json({ success: false, code: "SHIPPING_ADDRESS_NOT_FOUND", error: "The selected shipping address does not belong to this account." });
        }
        shippingAddress = addressResult.rows[0];
      }
      totalMinor = 0;
      const items = [];
      for (const [id, quantity] of quantities) {
        const product = products.get(String(id));
        if (Number(product.stock_quantity) < quantity) {
          await client.query("ROLLBACK");
          return res.status(409).json({ success: false, code: "INSUFFICIENT_STOCK", error: "A product does not have enough stock." });
        }
        const unit = Number(product.price_minor);
        if (!Number.isSafeInteger(unit) || unit < 0 || !Number.isSafeInteger(unit * quantity)) {
          await client.query("ROLLBACK");
          return res.status(400).json({ success: false, code: "PRICE_INVALID", error: "Product price is invalid." });
        }
        totalMinor += unit * quantity;
        if (!Number.isSafeInteger(totalMinor)) {
          await client.query("ROLLBACK");
          return res.status(400).json({ success: false, code: "TOTAL_INVALID", error: "Cart total is invalid." });
        }
        items.push({ product, quantity, unit, line: unit * quantity });
      }
      subtotalMinor = totalMinor;
      if (subtotalMinor <= 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({ success: false, code: "TOTAL_INVALID", error: "Order subtotal must be greater than zero." });
      }
      if (couponCode) {
        const couponResult = await client.query("SELECT id,code,discount_type,discount_value,currency,min_subtotal_minor FROM commerce_coupons WHERE code=$1 AND active=TRUE AND (starts_at IS NULL OR starts_at<=CURRENT_TIMESTAMP) AND (expires_at IS NULL OR expires_at>CURRENT_TIMESTAMP) FOR UPDATE", [couponCode]);
        if (!couponResult.rows.length) {
          await client.query("ROLLBACK");
          return res.status(400).json({ success: false, code: "COUPON_INVALID", error: "Coupon is invalid, inactive or expired." });
        }
        const calculation = calculateCouponDiscount(couponResult.rows[0], subtotalMinor, currency);
        if (calculation.error) {
          await client.query("ROLLBACK");
          return res.status(400).json({ success: false, code: "COUPON_NOT_APPLICABLE", error: calculation.error });
        }
        discountMinor = calculation.discountMinor;
      }
      shippingMinor = 0;
      if (requiresShipping) {
        shippingMinor = getShippingRateMinor(shippingAddress?.country, currency, env);
        if (shippingMinor === null) {
          await client.query("ROLLBACK");
          return res.status(503).json({ success: false, code: "SHIPPING_RATE_NOT_CONFIGURED", error: "No shipping rate is configured for this country and currency." });
        }
      }
      taxRateBps = getTaxRateBps(env);
      if (taxRateBps === null) {
        await client.query("ROLLBACK");
        return res.status(503).json({ success: false, code: "TAX_CONFIGURATION_INVALID", error: "Tax configuration must be an integer between 0 and 3000 basis points." });
      }
      taxMinor = calculateTaxMinor(subtotalMinor, discountMinor, shippingMinor, taxRateBps);
      if (taxMinor === null) {
        await client.query("ROLLBACK");
        return res.status(400).json({ success: false, code: "TAX_CALCULATION_INVALID", error: "Tax calculation overflowed." });
      }
      totalMinor = subtotalMinor - discountMinor + shippingMinor + taxMinor;
      if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) {
        await client.query("ROLLBACK");
        return res.status(400).json({ success: false, code: "TOTAL_INVALID", error: "Order total must be greater than zero." });
      }
      txRef = "irhcf_" + crypto.randomUUID();
      const order = await client.query(
        "INSERT INTO commerce_orders (user_id, tx_ref, status, currency, total_minor, subtotal_minor, discount_minor, shipping_minor, tax_minor, tax_rate_bps, platform_fee_bps, coupon_code, provider, shipping_address, idempotency_key, request_fingerprint, expires_at) VALUES ($1,$2,'pending',$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13::jsonb,$14,$15,CURRENT_TIMESTAMP + INTERVAL '30 minutes') RETURNING id,expires_at",
        [req.user.id, txRef, currency, totalMinor, subtotalMinor, discountMinor, shippingMinor, taxMinor, taxRateBps, platformFeeBps, couponCode, providerName, shippingAddress ? JSON.stringify(shippingAddress) : null, idempotencyKey, requestFingerprint]
      );
      orderId = order.rows[0].id;
      orderExpiresAt = order.rows[0].expires_at;
      for (const item of items) {
        await client.query(
          "INSERT INTO commerce_order_items (order_id, product_id, product_name, quantity, unit_price_minor, line_total_minor, seller_user_id) VALUES ($1,$2,$3,$4,$5,$6,$7)",
          [orderId, item.product.id, item.product.name, item.quantity, item.unit, item.line, item.product.seller_user_id || null]
        );
        const stockUpdate = await client.query("UPDATE commerce_products SET stock_quantity=stock_quantity-$2,updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND stock_quantity >= $2 RETURNING id", [item.product.id,item.quantity]);
        if (!stockUpdate.rows.length) {
          await client.query("ROLLBACK");
          return res.status(409).json({ success: false, code: "INSUFFICIENT_STOCK", error: "Stock changed before checkout could reserve it." });
        }
        await client.query("INSERT INTO commerce_stock_reservations (order_id,product_id,quantity,expires_at) VALUES ($1,$2,$3,$4)", [orderId,item.product.id,item.quantity,orderExpiresAt]);
      }
      await client.query("COMMIT");
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      if (error?.code === "23505" && error?.constraint === "commerce_orders_user_idempotency_unique") {
        try {
          const existing = await client.query(
            "SELECT id,tx_ref,status,currency,total_minor,subtotal_minor,discount_minor,shipping_minor,tax_minor,tax_rate_bps,platform_fee_bps,coupon_code,provider,checkout_url,request_fingerprint FROM commerce_orders WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1",
            [req.user.id, idempotencyKey]
          );
          if (existing.rows.length) return sendExistingCheckoutReplay(res, existing.rows[0], requestFingerprint);
        } catch {}
      }
      return res.status(500).json({ success: false, code: "ORDER_CREATE_FAILED", error: "Could not create the order." });
    } finally {
      client.release();
    }

    // Payment identity is taken only from the authenticated account. A browser-supplied
    // email must never redirect a charge/receipt to a different account identity.
    const customerEmail = String(req.user.email || "").trim().slice(0, 254);
    const redirectUrl = String(env.FLW_REDIRECT_URL || "").trim();
    if (!customerEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail) || (paymentMethod === "hosted_checkout" && !redirectUrl)) {
      await releaseOrderReservations(pool, orderId, "failed");
      return res.status(503).json({ success: false, code: "CHECKOUT_CONFIGURATION_INCOMPLETE", error: "A verified customer email is required; Hosted Checkout also requires FLW_REDIRECT_URL." });
    }
    if (paymentMethod === "rwanda_mobile_money" && currency !== "RWF") {
      await releaseOrderReservations(pool, orderId, "failed");
      return res.status(400).json({ success:false, code:"RWANDA_MOBILE_MONEY_CURRENCY_REQUIRED", error:"Rwanda Mobile Money requires an RWF order." });
    }
    try {
      const mobileMoney = paymentMethod === "rwanda_mobile_money";
      const providerUrl = mobileMoney ? "https://api.flutterwave.com/v3/charges?type=mobile_money_rwanda" : "https://api.flutterwave.com/v3/payments";
      const providerBody = mobileMoney ? {
        amount: Number(totalMinor), currency: "RWF", email: customerEmail, tx_ref: txRef,
        phone_number: phoneNumber,
        fullname: String(req.user.name || req.user.full_name || "Nkwasibwe Customer").trim().slice(0,160),
        meta: { order_id: String(orderId), user_id: String(req.user.id) }
      } : {
        tx_ref: txRef, amount: toProviderAmount(totalMinor, currency), currency, redirect_url: redirectUrl,
        customer: { email: customerEmail },
        customizations: { title: "Nkwasibwe Market", description: "Order " + orderId },
        configuration: { session_duration: 30, max_retry_attempt: 3, payment_options: currency === "RWF" ? "card, mobilemoneyrwanda" : "card" },
        link_expiration: new Date(orderExpiresAt).toISOString(),
        meta: { order_id: String(orderId), user_id: String(req.user.id) }
      };
      const response = await fetchImpl(providerUrl, {
        method: "POST",
        headers: { Authorization: "Bearer " + env.FLW_SECRET_KEY, "Content-Type": "application/json", accept: "application/json" },
        signal: providerTimeoutSignal(20_000), body: JSON.stringify(providerBody)
      });
      const payload = await response.json();
      const actionUrl = mobileMoney ? payload?.meta?.authorization?.redirect : payload?.data?.link;
      if (!response.ok || payload?.status !== "success" || (actionUrl != null && !isHttpsUrl(actionUrl)) || (!mobileMoney && typeof actionUrl !== "string")) {
        await releaseOrderReservations(pool, orderId, "failed");
        return res.status(502).json({ success: false, code: "CHECKOUT_PROVIDER_FAILED", error: "Payment provider did not initiate a valid payment." });
      }
      if (actionUrl) await pool.query("UPDATE commerce_orders SET checkout_url=$2, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='pending'", [orderId, actionUrl]);
      return res.status(201).json({ success: true, orderId, txRef, currency, subtotalMinor, discountMinor, shippingMinor, taxMinor, taxRateBps, platformFeeBps, totalMinor, couponCode, paymentMethod, ...(mobileMoney ? { authorizationUrl: actionUrl || null, awaitingCustomerAuthorization: true } : { checkoutUrl: actionUrl }), paymentStatus: "pending" });
    } catch (error) {
      await releaseOrderReservations(pool, orderId, "failed");
      return res.status(502).json({ success: false, code: "CHECKOUT_PROVIDER_UNAVAILABLE", error: "Payment provider could not be reached. No payment has been confirmed." });
    }
  });

  router.post("/webhook/flutterwave", async (req, res) => {
    const receivedHash = Buffer.from(String(req.get("verif-hash") || ""), "utf8");
    const expectedHash = Buffer.from(String(env.FLW_SECRET_HASH || ""), "utf8");
    if (!env.FLW_SECRET_HASH || receivedHash.length === 0 || receivedHash.length !== expectedHash.length ||
        !crypto.timingSafeEqual(receivedHash, expectedHash)) {
      return res.status(401).json({ success: false, error: "Invalid webhook signature.", code: "WEBHOOK_SIGNATURE_INVALID" });
    }
    const transactionId = req.body?.data?.id;
    const txRef = String(req.body?.data?.tx_ref || "");
    if (!transactionId || !txRef || !env.FLW_SECRET_KEY) {
      return res.status(400).json({ success: false, error: "Webhook transaction details are incomplete.", code: "WEBHOOK_DATA_INVALID" });
    }
    try {
      const verifiedResponse = await fetchImpl("https://api.flutterwave.com/v3/transactions/" + encodeURIComponent(String(transactionId)) + "/verify", {
        headers: { Authorization: "Bearer " + env.FLW_SECRET_KEY },
        signal: providerTimeoutSignal(15_000)
      });
      const verified = await verifiedResponse.json();
      const data = verified?.data;
      if (!verifiedResponse.ok || verified?.status !== "success" || !data || String(data?.id) !== String(transactionId) || String(data?.tx_ref) !== txRef) {
        return res.status(400).json({ success: false, error: "Payment could not be verified with the provider.", code: "PAYMENT_NOT_VERIFIED" });
      }
      const orderResult = await pool.query("SELECT id, status, currency, total_minor, coupon_code, expires_at, subtotal_minor, discount_minor, platform_fee_bps, provider FROM commerce_orders WHERE tx_ref=$1", [txRef]);
      const order = orderResult.rows[0];
      if (!order) return res.status(404).json({ success: false, error: "Order not found.", code: "ORDER_NOT_FOUND" });
      if (order.status === "paid") return res.json({ success: true, duplicate: true });
      if (["failed","cancelled"].includes(String(data.status))) {
        if (order.status === "pending") await releaseOrderReservations(pool,order.id,"failed");
        return res.json({ success: true, orderId: order.id, paymentStatus: "failed" });
      }
      if (data.status !== "successful") return res.status(400).json({ success: false, error: "Payment is not in a final successful state.", code: "PAYMENT_NOT_SUCCESSFUL" });
      if (order.provider === "flutterwave_rwanda_mobile_money" && String(data.payment_type || "").toLowerCase() !== "mobilemoneyrw") {
        return res.status(400).json({ success:false, error:"Verified transaction is not a Rwanda Mobile Money payment.", code:"PAYMENT_METHOD_MISMATCH" });
      }
      const verifiedAmount = fromProviderAmount(data.amount, data.currency);
      if (String(data.currency) !== order.currency || verifiedAmount !== Number(order.total_minor)) {
        return res.status(400).json({ success: false, error: "Payment amount or currency does not match the order.", code: "PAYMENT_MISMATCH" });
      }
      const updated = await pool.query(
        "WITH paid_order AS (UPDATE commerce_orders SET status='paid', provider_transaction_id=$2, paid_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='pending' RETURNING id,coupon_code,discount_minor,subtotal_minor,currency,platform_fee_bps), coupon_update AS (UPDATE commerce_coupons c SET redeemed_count=c.redeemed_count+1 FROM paid_order p WHERE c.code=p.coupon_code AND p.coupon_code IS NOT NULL RETURNING c.id), reservation_release AS (DELETE FROM commerce_stock_reservations r USING paid_order p WHERE r.order_id=p.id RETURNING r.order_id), item_amounts AS (SELECT oi.id AS order_item_id,oi.order_id,oi.seller_user_id,oi.line_total_minor,p.currency,p.discount_minor,p.subtotal_minor,p.platform_fee_bps,FLOOR(p.discount_minor::numeric*oi.line_total_minor::numeric/NULLIF(p.subtotal_minor,0))::bigint AS discount_share,ROW_NUMBER() OVER (ORDER BY oi.line_total_minor DESC,oi.id) AS row_num,COUNT(*) OVER () AS item_count,SUM(FLOOR(p.discount_minor::numeric*oi.line_total_minor::numeric/NULLIF(p.subtotal_minor,0))::bigint) OVER () AS discount_allocated FROM commerce_order_items oi JOIN paid_order p ON p.id=oi.order_id), allocated_items AS (SELECT order_item_id,order_id,seller_user_id,currency,platform_fee_bps,GREATEST(0,line_total_minor-discount_share-CASE WHEN row_num=1 THEN GREATEST(0,discount_minor-discount_allocated) ELSE 0 END)::bigint AS gross_minor FROM item_amounts), seller_ledger AS (INSERT INTO commerce_seller_ledger (seller_user_id,order_id,order_item_id,currency,gross_minor,platform_fee_minor,net_minor) SELECT seller_user_id,order_id,order_item_id,currency,gross_minor,FLOOR(gross_minor::numeric*platform_fee_bps/10000)::bigint,gross_minor-FLOOR(gross_minor::numeric*platform_fee_bps/10000)::bigint FROM allocated_items WHERE seller_user_id IS NOT NULL ON CONFLICT (order_item_id) DO NOTHING RETURNING id) SELECT id FROM paid_order",
        [order.id, String(transactionId)]
      );
      if (!updated.rows.length) return res.status(409).json({ success: false, error: "Order is no longer pending.", code: "ORDER_STATE_CONFLICT" });
      return res.json({ success: true, orderId: order.id, paymentStatus: "paid" });
    } catch (error) {
      return res.status(500).json({ success: false, error: "Could not process payment notification.", code: "WEBHOOK_PROCESSING_FAILED" });
    }
  });

  return router;
}

module.exports = { MAX_ITEMS, MAX_QUANTITY, CURRENCIES, ensureCommerceSchema, createCommerceRouter, toProviderAmount, fromProviderAmount, calculateCouponDiscount, getShippingRateMinor, getTaxRateBps, calculateTaxMinor, getPlatformFeeBps, calculateSellerNetMinor, releaseOrderReservations, releaseExpiredReservations };
