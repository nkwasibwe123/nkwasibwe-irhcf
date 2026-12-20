"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  PRICE_MULTIPLIER,
  SERVICE_SHARE_BPS,
  DEVELOPER_SHARE_BPS,
  calculateServicePrice,
  splitCollectedRevenue
} = require("./service-pricing");

test("prices a provider cost at exactly five times cost", () => {
  const quote = calculateServicePrice({ providerCostMinor: 1000, currency: "RWF" });
  assert.equal(PRICE_MULTIPLIER, 5);
  assert.equal(quote.userPriceMinor, 5000);
  assert.equal(quote.allocation.serviceMinor, 1000);
  assert.equal(quote.allocation.developerMinor, 4000);
});

test("allocates 20/80 and balances every collected minor unit", () => {
  const split = splitCollectedRevenue({ grossMinor: 101, currency: "USD" });
  assert.equal(SERVICE_SHARE_BPS, 2000);
  assert.equal(DEVELOPER_SHARE_BPS, 8000);
  assert.equal(split.serviceMinor, 20);
  assert.equal(split.developerMinor, 81);
  assert.equal(split.serviceMinor + split.developerMinor, 101);
  assert.equal(split.balanced, true);
});

test("rejects zero, negative, fractional, unsafe and invalid currency inputs", () => {
  assert.throws(() => calculateServicePrice({ providerCostMinor: 0 }), { code: "IRHCF_ZERO_PROVIDER_COST" });
  assert.throws(() => calculateServicePrice({ providerCostMinor: -1 }), { code: "IRHCF_INVALID_MONEY_AMOUNT" });
  assert.throws(() => calculateServicePrice({ providerCostMinor: 1.5 }), { code: "IRHCF_INVALID_MONEY_AMOUNT" });
  assert.throws(() => calculateServicePrice({ providerCostMinor: Number.MAX_SAFE_INTEGER }), { code: "IRHCF_INVALID_MONEY_AMOUNT" });
  assert.throws(() => splitCollectedRevenue({ grossMinor: 100, currency: "RWF!" }), { code: "IRHCF_INVALID_CURRENCY" });
});

test("does not create negative allocations and preserves small gross amounts", () => {
  for (let grossMinor = 0; grossMinor <= 1000; grossMinor += 1) {
    const split = splitCollectedRevenue({ grossMinor });
    assert.ok(split.serviceMinor >= 0);
    assert.ok(split.developerMinor >= 0);
    assert.equal(split.serviceMinor + split.developerMinor, grossMinor);
  }
});

test("uses integer-safe arithmetic at the largest safe collected amount", () => {
  const grossMinor = Number.MAX_SAFE_INTEGER;
  const split = splitCollectedRevenue({ grossMinor });
  assert.equal(split.serviceMinor + split.developerMinor, grossMinor);
  assert.equal(split.balanced, true);
  assert.ok(Number.isSafeInteger(split.serviceMinor));
  assert.ok(Number.isSafeInteger(split.developerMinor));
});
