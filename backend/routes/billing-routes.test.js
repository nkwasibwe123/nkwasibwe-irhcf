"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { fromProviderAmount, toProviderAmount, getUsagePackages } = require("./billing-routes");

test("usage packages are loaded only from valid explicit server configuration", () => {
  assert.deepEqual(getUsagePackages({}), []);
  assert.deepEqual(getUsagePackages({ IRHCF_USAGE_PACKAGES_JSON: "not-json" }), []);
  const packages = getUsagePackages({
    IRHCF_USAGE_PACKAGES_JSON: JSON.stringify([
      { id: "starter", label: "Starter", amountMinor: 10000, currency: "RWF", units: 1000 },
      { id: "bad", label: "Bad", amountMinor: -1, currency: "USD", units: 10 },
      { id: "usd", label: "USD", amountMinor: 2500, currency: "usd", units: 500 }
    ])
  });
  assert.deepEqual(packages, [
    { id: "starter", label: "Starter", amountMinor: 10000, currency: "RWF", units: 1000 },
    { id: "usd", label: "USD", amountMinor: 2500, currency: "USD", units: 500 }
  ]);
});

test("Flutterwave amount conversion respects zero-decimal and two-decimal currencies", () => {
  assert.equal(toProviderAmount(10000, "RWF"), 10000);
  assert.equal(toProviderAmount(1250, "USD"), 12.5);
  assert.equal(fromProviderAmount(10000, "RWF"), 10000);
  assert.equal(fromProviderAmount(12.5, "USD"), 1250);
  assert.equal(fromProviderAmount("invalid", "USD"), null);
});
