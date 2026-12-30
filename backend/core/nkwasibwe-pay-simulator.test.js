"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { calculateAllocation, normalizeSimulation, isSimulatorEnabled } = require("./nkwasibwe-pay-simulator");

test("80/20 allocation reconciles exactly, including rounding remainder", () => {
  for (const amount of [1, 2, 3, 99, 100, 101, 5000]) {
    const split = calculateAllocation(amount);
    assert.equal(split.developerShareMinor + split.serviceFundShareMinor, amount);
    assert.equal(split.developerShareMinor, Math.floor(amount * 0.8));
    assert.equal(split.serviceFundShareMinor, amount - split.developerShareMinor);
  }
});

test("rejects zero, negative, fractional and unsafe amounts", () => {
  for (const amount of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "not-money"]) {
    assert.throws(() => calculateAllocation(amount));
  }
});

test("normalizes supported sandbox simulation values", () => {
  const value = normalizeSimulation({ amountMinor: 12501, currency: "rwf", outcome: "success" });
  assert.equal(value.currency, "RWF");
  assert.equal(value.allocation.developerShareMinor + value.allocation.serviceFundShareMinor, 12501);
});

test("rejects unsupported currencies and outcomes", () => {
  assert.throws(() => normalizeSimulation({ amountMinor: 100, currency: "BTC" }));
  assert.throws(() => normalizeSimulation({ amountMinor: 100, outcome: "paid" }));
});

test("simulator is opt-in and never enabled in production", () => {
  assert.equal(isSimulatorEnabled({ NODE_ENV: "development", IRHCF_PAY_SIMULATOR_ENABLED: "true" }), true);
  assert.equal(isSimulatorEnabled({ NODE_ENV: "test", IRHCF_PAY_SIMULATOR_ENABLED: "true" }), true);
  assert.equal(isSimulatorEnabled({ NODE_ENV: "development" }), false);
  assert.equal(isSimulatorEnabled({ NODE_ENV: "production", IRHCF_PAY_SIMULATOR_ENABLED: "true" }), false);
});
