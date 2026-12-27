"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createProviderUsageGuard } = require("./provider-usage-guard");

test("direct provider guard blocks unknown, missing and unverified providers", () => {
  const guard = createProviderUsageGuard({
    openai: { name: "openai", costClass: "paid" },
    gemini: { name: "gemini", costClass: "unknown" }
  }, provider => provider.costClass === "free_quota" && provider.freeQuotaAvailable === true && provider.termsVerified === true);

  for (const name of ["openai", "gemini", "missing", "", null]) {
    assert.throws(() => guard(name), error => error.code === "AI_PROVIDER_BLOCKED_BY_BUDGET");
  }
});

test("direct provider guard permits only providers accepted by shared policy", () => {
  const guard = createProviderUsageGuard({
    groq: { name: "groq", costClass: "free_quota", freeQuotaAvailable: true, termsVerified: true }
  }, provider => provider.costClass === "free_quota" && provider.freeQuotaAvailable && provider.termsVerified);

  assert.equal(guard(" GROQ "), true);
});

test("direct provider guard rejects malformed dependencies at construction", () => {
  assert.throws(() => createProviderUsageGuard(null, () => true), TypeError);
  assert.throws(() => createProviderUsageGuard({}, null), TypeError);
});
