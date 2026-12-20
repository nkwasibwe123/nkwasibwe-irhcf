"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { splitDeveloperRevenue, resolveDeveloperUserId } = require("./developer-revenue-wallet");

test("80/20 allocation preserves every minor currency unit", () => {
  assert.deepEqual(splitDeveloperRevenue(100000), { grossMinor: 100000, developerMinor: 80000, serviceMinor: 20000 });
  assert.deepEqual(splitDeveloperRevenue(1001), { grossMinor: 1001, developerMinor: 800, serviceMinor: 201 });
  assert.deepEqual(splitDeveloperRevenue(1), { grossMinor: 1, developerMinor: 0, serviceMinor: 1 });
  const large = splitDeveloperRevenue(Number.MAX_SAFE_INTEGER);
  assert.equal(large.developerMinor + large.serviceMinor, Number.MAX_SAFE_INTEGER);
  assert.equal(large.developerMinor, 7205759403792793);
});

test("invalid amounts are rejected without floating point rounding", () => {
  for (const value of [-1, 1.2, NaN, Infinity, "abc"]) assert.throws(() => splitDeveloperRevenue(value));
});

test("developer identity is explicit and strictly validated", () => {
  assert.equal(resolveDeveloperUserId({ IRHCF_DEVELOPER_USER_ID: "123" }), 123);
  assert.equal(resolveDeveloperUserId({ IRHCF_DEVELOPER_USER_ID: "0" }), null);
  assert.equal(resolveDeveloperUserId({ IRHCF_DEVELOPER_USER_ID: "12abc" }), null);
  assert.equal(resolveDeveloperUserId({}), null);
});
