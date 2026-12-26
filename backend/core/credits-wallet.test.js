"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { allocatePaymentMinor } = require("./credits-wallet");

test("allocates exactly 20 percent to user credits and remainder to developer", () => {
  assert.deepEqual(allocatePaymentMinor(1000000, "RWF"), {
    currency: "RWF", grossMinor: 1000000, creditMinor: 200000,
    developerMinor: 800000, creditShareBps: 2000, developerShareBps: 8000
  });
});
test("uses integer-safe flooring and preserves the full paid amount", () => {
  const result = allocatePaymentMinor(101, "USD");
  assert.equal(result.creditMinor, 20);
  assert.equal(result.developerMinor, 81);
  assert.equal(result.creditMinor + result.developerMinor, 101);
});
test("normalizes supported currency and rejects invalid payment inputs", () => {
  assert.equal(allocatePaymentMinor(500, "rwf").currency, "RWF");
  for (const amount of [0, -1, 1.5, Number.MAX_SAFE_INTEGER + 1, "NaN"]) {
    assert.throws(() => allocatePaymentMinor(amount, "RWF"));
  }
  assert.throws(() => allocatePaymentMinor(1000, "BTC"));
  assert.throws(() => allocatePaymentMinor(1, "RWF"));
});
