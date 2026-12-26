"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { toProviderAmount, fromProviderAmount, isSandboxCheckoutEnabled } = require("./credits-routes");

test("zero-decimal currencies are sent as whole units", () => {
  assert.equal(toProviderAmount(2500, "RWF"), 2500);
  assert.equal(toProviderAmount(2500, "UGX"), 2500);
  assert.equal(fromProviderAmount(2500, "RWF"), 2500);
});
test("two-decimal currencies convert minor units without losing precision", () => {
  assert.equal(toProviderAmount(12345, "USD"), 123.45);
  assert.equal(fromProviderAmount(123.45, "USD"), 12345);
  assert.equal(fromProviderAmount(10, "EUR"), 1000);
  assert.equal(fromProviderAmount(0.29, "USD"), 29);
  assert.equal(fromProviderAmount("1.20", "USD"), 120);
  assert.equal(fromProviderAmount("10.000", "RWF"), 10);
});
test("provider amount parser rejects invalid and fractional minor-unit values", () => {
  assert.equal(fromProviderAmount("not-a-number", "USD"), null);
  assert.equal(fromProviderAmount(0, "USD"), null);
  assert.equal(fromProviderAmount(-1, "USD"), null);
  assert.equal(fromProviderAmount(1.001, "USD"), null);
  assert.equal(fromProviderAmount("10.01", "RWF"), null);
  assert.equal(fromProviderAmount("1.001", "USD"), null);
  assert.equal(fromProviderAmount("90071992547409.92", "USD"), null);
});

test("credit checkout requires explicit sandbox opt-in and a Flutterwave test secret", () => {
  const safe = {
    IRHCF_CREDITS_CHECKOUT_ENABLED: "true",
    IRHCF_CREDITS_CHECKOUT_MODE: "sandbox",
    FLW_SECRET_KEY: "FLWSECK_TEST-example",
    FLW_SECRET_HASH: "test-hash",
    FLW_REDIRECT_URL: "https://example.test/return"
  };
  assert.equal(isSandboxCheckoutEnabled(safe), true);
  assert.equal(isSandboxCheckoutEnabled({ ...safe, FLW_SECRET_KEY: "FLWSECK-example" }), false);
  assert.equal(isSandboxCheckoutEnabled({ ...safe, IRHCF_CREDITS_CHECKOUT_ENABLED: "false" }), false);
  assert.equal(isSandboxCheckoutEnabled({ ...safe, IRHCF_CREDITS_CHECKOUT_MODE: "live" }), false);
  assert.equal(isSandboxCheckoutEnabled({ ...safe, FLW_REDIRECT_URL: "http://example.test/return" }), false);
});
