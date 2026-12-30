"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  getTestConfig,
  safeEqual,
  createTestCheckout,
  verifyWebhookSignature,
  verifyTestTransaction
} = require("./flutterwave-test-provider");

const env = {
  FLW_TEST_SECRET_KEY: "FLWSECK_TEST-example",
  FLW_TEST_SECRET_HASH: "test-webhook-secret",
  FLW_TEST_SUBACCOUNT_ID: "RS_TEST_SUBACCOUNT"
};

test("test configuration rejects live or missing credentials", () => {
  assert.throws(() => getTestConfig({ ...env, FLW_TEST_SECRET_KEY: "FLWSECK-example" }), {
    code: "FLUTTERWAVE_LIVE_KEY_BLOCKED"
  });
  assert.throws(() => getTestConfig({}), { code: "FLUTTERWAVE_CONFIG_REQUIRED" });
});

test("constant-time string comparison handles equal and unequal values", () => {
  assert.equal(safeEqual("secret", "secret"), true);
  assert.equal(safeEqual("secret", "other"), false);
  assert.equal(safeEqual("secret", ""), false);
  assert.equal(safeEqual(null, "secret"), false);
});

test("checkout sends only test credentials and includes the configured subaccount", async () => {
  let request;
  const fetchImpl = async (url, options) => {
    request = { url, options };
    return {
      ok: true,
      async json() {
        return { status: "success", data: { link: "https://checkout.flutterwave.com/test-link" } };
      }
    };
  };

  const result = await createTestCheckout({
    amount: 5000,
    currency: "RWF",
    txRef: "irhcf-test-quote-123456",
    redirectUrl: "https://example.test/payment/return",
    customer: { email: "user@example.test", name: "Test User" },
    quoteId: "quote-123",
    fetchImpl,
    env
  });

  const body = JSON.parse(request.options.body);
  assert.equal(result.mode, "test");
  assert.equal(result.checkoutUrl, "https://checkout.flutterwave.com/test-link");
  assert.equal(request.options.headers.Authorization, "Bearer " + env.FLW_TEST_SECRET_KEY);
  assert.deepEqual(body.subaccounts, [{ id: env.FLW_TEST_SUBACCOUNT_ID }]);
  assert.equal(body.amount, 5000);
  assert.equal(body.currency, "RWF");
});

test("checkout rejects live key even if caller bypasses configuration helper", async () => {
  await assert.rejects(
    createTestCheckout({
      amount: 100,
      txRef: "irhcf-test-quote-123456",
      redirectUrl: "https://example.test/return",
      customer: { email: "user@example.test" },
      fetchImpl: async () => { throw new Error("must not call network"); },
      env: { ...env, FLW_TEST_SECRET_KEY: "FLWSECK-LIVE-example" }
    }),
    { code: "FLUTTERWAVE_LIVE_KEY_BLOCKED" }
  );
});

test("webhook signature must exactly match configured secret hash", () => {
  assert.equal(verifyWebhookSignature("test-webhook-secret", env), true);
  assert.equal(verifyWebhookSignature("wrong", env), false);
  assert.equal(verifyWebhookSignature("", env), false);
});

test("transaction verification checks reference, status, amount and currency", async () => {
  const result = await verifyTestTransaction({
    transactionId: "12345",
    expectedTxRef: "irhcf-test-quote-123456",
    expectedAmount: 5000,
    expectedCurrency: "RWF",
    env,
    fetchImpl: async (url, options) => {
      assert.match(url, /\/transactions\/12345\/verify$/);
      assert.equal(options.headers.Authorization, "Bearer " + env.FLW_TEST_SECRET_KEY);
      return {
        ok: true,
        async json() {
          return {
            status: "success",
            data: {
              id: 12345,
              tx_ref: "irhcf-test-quote-123456",
              status: "successful",
              amount: 5000,
              currency: "RWF"
            }
          };
        }
      };
    }
  });
  assert.equal(result.verified, true);
  assert.equal(result.status, "successful");
});

test("transaction verification rejects mismatched transaction data", async () => {
  await assert.rejects(
    verifyTestTransaction({
      transactionId: "12345",
      expectedTxRef: "expected-ref",
      expectedAmount: 5000,
      expectedCurrency: "RWF",
      env,
      fetchImpl: async () => ({
        ok: true,
        async json() {
          return {
            status: "success",
            data: { id: 12345, tx_ref: "different-ref", status: "successful", amount: 5000, currency: "RWF" }
          };
        }
      })
    }),
    { code: "FLUTTERWAVE_TRANSACTION_MISMATCH" }
  );
});
