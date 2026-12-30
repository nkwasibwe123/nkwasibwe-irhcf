"use strict";

const API_BASE = "https://api.flutterwave.com/v3";

function requiredString(value, label) {
  const result = String(value || "").trim();
  if (!result) {
    const error = new Error(label + " is required.");
    error.code = "FLUTTERWAVE_CONFIG_REQUIRED";
    throw error;
  }
  return result;
}

function getTestConfig(env = process.env) {
  const secretKey = requiredString(env.FLW_TEST_SECRET_KEY, "FLW_TEST_SECRET_KEY");
  if (!secretKey.startsWith("FLWSECK_TEST-")) {
    const error = new Error("Flutterwave test mode only accepts an FLWSECK_TEST- secret key.");
    error.code = "FLUTTERWAVE_LIVE_KEY_BLOCKED";
    throw error;
  }
  return {
    secretKey,
    secretHash: requiredString(env.FLW_TEST_SECRET_HASH || env.FLW_SECRET_HASH, "FLW_TEST_SECRET_HASH"),
    subaccountId: requiredString(env.FLW_TEST_SUBACCOUNT_ID, "FLW_TEST_SUBACCOUNT_ID")
  };
}

function safeEqual(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && require("node:crypto").timingSafeEqual(a, b);
}

async function flwRequest(path, { secretKey, method = "GET", body, fetchImpl = fetch } = {}) {
  if (!String(secretKey || "").startsWith("FLWSECK_TEST-")) {
    const error = new Error("Live Flutterwave credentials are blocked by the IRHCF test-only integration.");
    error.code = "FLUTTERWAVE_LIVE_KEY_BLOCKED";
    throw error;
  }
  const response = await fetchImpl(API_BASE + path, {
    method,
    headers: {
      Authorization: "Bearer " + secretKey,
      "Content-Type": "application/json"
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.status === "error") {
    const error = new Error(payload.message || "Flutterwave test API request failed.");
    error.code = "FLUTTERWAVE_API_FAILED";
    error.status = response.status;
    throw error;
  }
  return payload;
}

async function createTestCheckout({
  amount,
  currency = "RWF",
  txRef,
  redirectUrl,
  customer,
  quoteId,
  fetchImpl = fetch,
  env = process.env
} = {}) {
  const config = getTestConfig(env);
  const numericAmount = Number(amount);
  if (!Number.isFinite(numericAmount) || numericAmount <= 0) {
    throw new Error("A positive checkout amount is required.");
  }
  const reference = requiredString(txRef, "txRef");
  const redirect = requiredString(redirectUrl, "redirectUrl");
  const email = requiredString(customer?.email, "customer.email");
  const name = String(customer?.name || "").trim();
  const code = String(currency || "RWF").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(code)) throw new Error("A valid currency code is required.");

  const payload = await flwRequest("/payments", {
    secretKey: config.secretKey,
    method: "POST",
    fetchImpl,
    body: {
      tx_ref: reference,
      amount: numericAmount,
      currency: code,
      redirect_url: redirect,
      customer: { email, ...(name ? { name } : {}) },
      subaccounts: [{ id: config.subaccountId }],
      meta: { irhcf_quote_id: String(quoteId || "") },
      customizations: {
        title: "Nkwasibwe IRHCF",
        description: "Premium service payment (Test Mode)"
      }
    }
  });

  const link = payload?.data?.link;
  if (payload?.status !== "success" || typeof link !== "string" || !link.startsWith("https://")) {
    const error = new Error("Flutterwave did not return a valid hosted checkout link.");
    error.code = "FLUTTERWAVE_CHECKOUT_LINK_MISSING";
    throw error;
  }
  return { txRef: reference, checkoutUrl: link, mode: "test" };
}

function verifyWebhookSignature(signature, env = process.env) {
  const expected = String(env.FLW_TEST_SECRET_HASH || env.FLW_SECRET_HASH || "");
  return Boolean(expected && safeEqual(String(signature || ""), expected));
}

async function verifyTestTransaction({ transactionId, expectedTxRef, expectedAmount, expectedCurrency = "RWF", fetchImpl = fetch, env = process.env } = {}) {
  const config = getTestConfig(env);
  const id = String(transactionId || "").trim();
  if (!/^\d+$/.test(id)) throw new Error("A valid Flutterwave transaction ID is required.");
  const payload = await flwRequest("/transactions/" + encodeURIComponent(id) + "/verify", {
    secretKey: config.secretKey,
    fetchImpl
  });
  const tx = payload?.data || {};
  const valid =
    payload?.status === "success" &&
    tx.status === "successful" &&
    String(tx.tx_ref || "") === String(expectedTxRef || "") &&
    String(tx.currency || "").toUpperCase() === String(expectedCurrency || "RWF").toUpperCase() &&
    Number(tx.amount) === Number(expectedAmount);
  if (!valid) {
    const error = new Error("Flutterwave transaction verification did not match the expected payment.");
    error.code = "FLUTTERWAVE_TRANSACTION_MISMATCH";
    throw error;
  }
  return {
    verified: true,
    transactionId: Number(tx.id),
    txRef: tx.tx_ref,
    amount: Number(tx.amount),
    currency: String(tx.currency).toUpperCase(),
    status: "successful"
  };
}

module.exports = {
  API_BASE,
  getTestConfig,
  safeEqual,
  flwRequest,
  createTestCheckout,
  verifyWebhookSignature,
  verifyTestTransaction
};
