"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { getRevenuePolicy, calculateCustomerPrice, calculateRevenueSplit, assessInternalProvider } = require("./revenue-pricing");

test("default pricing policy multiplies verified internal cost by five", () => {
  const policy = getRevenuePolicy({});
  assert.equal(policy.valid, true);
  assert.equal(policy.customerPriceMultiplier, 5);
  assert.equal(calculateCustomerPrice(120, policy), 600);
  assert.equal(calculateCustomerPrice(0, policy), 0);
});
test("customer price rejects unsafe, negative and overflowing costs", () => {
  const policy = getRevenuePolicy({});
  assert.equal(calculateCustomerPrice(-1, policy), null);
  assert.equal(calculateCustomerPrice(1.5, policy), null);
  assert.equal(calculateCustomerPrice(Number.MAX_SAFE_INTEGER, policy), null);
});
test("default distributable revenue split is 80 percent developer and 20 percent platform", () => {
  assert.deepEqual(calculateRevenueSplit(10001, getRevenuePolicy({})), { developerMinor: 8000, platformMinor: 2001, totalMinor: 10001 });
});
test("revenue split is exact for zero and rejects invalid policy or amount", () => {
  assert.deepEqual(calculateRevenueSplit(0), { developerMinor: 0, platformMinor: 0, totalMinor: 0 });
  assert.equal(calculateRevenueSplit(-1), null);
  assert.equal(calculateRevenueSplit(10, getRevenuePolicy({ IRHCF_DEVELOPER_SHARE_BPS: "7000" })), null);
  assert.equal(getRevenuePolicy({ IRHCF_CUSTOMER_PRICE_MULTIPLIER: "0" }).valid, false);
});
test("zero-cost mode allows configured local provider only", () => {
  const policy = getRevenuePolicy({ IRHCF_ZERO_COST_MODE: "true" });
  assert.deepEqual(assessInternalProvider({ name: "local", configured: true, available: true }, policy), { allowed: true, reason: "VERIFIED_LOCAL_PROVIDER" });
  assert.equal(assessInternalProvider({ name: "local", configured: true, available: false }, policy).allowed, false);
  assert.equal(assessInternalProvider({ name: "openai", configured: true, available: true }, policy).allowed, false);
});
test("zero-cost mode allows external free quota only after quota and terms verification", () => {
  const policy = getRevenuePolicy({});
  const candidate = { name: "search", pricing: "free_quota", remainingQuota: 10, quotaVerified: true, termsVerified: true };
  assert.equal(assessInternalProvider(candidate, policy).allowed, true);
  assert.equal(assessInternalProvider({ ...candidate, termsVerified: false }, policy).allowed, false);
  assert.equal(assessInternalProvider({ ...candidate, remainingQuota: 0 }, policy).allowed, false);
});
test("non-zero-cost mode requires an explicit environment opt-out from zero-cost mode", () => {
  const policy = getRevenuePolicy({ IRHCF_ZERO_COST_MODE: "false" });
  assert.equal(assessInternalProvider({ name: "paid-model", configured: true }, policy).allowed, true);
});
