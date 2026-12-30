"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ProviderQuotaPool, isQuotaFailure } = require("./provider-quota-pool");

test("429 quota exhaustion places only the affected provider in cooldown", () => {
  let now = 1000;
  const pool = new ProviderQuotaPool({ now: () => now, defaultQuotaCooldownMs: 60_000 });
  const status = pool.recordFailure("groq", { status: 429, code: "GROQ_HTTP_ERROR" });
  assert.equal(isQuotaFailure({ status: 429 }), true);
  assert.equal(status.coolingDown, true);
  assert.equal(status.retryAfterMs, 60_000);
  assert.equal(pool.isCoolingDown("groq"), true);
  assert.equal(pool.isCoolingDown("gemini"), false);
});

test("provider Retry-After header value controls cooldown within safe bounds", () => {
  let now = 5000;
  const pool = new ProviderQuotaPool({ now: () => now, defaultQuotaCooldownMs: 60_000 });
  const status = pool.recordFailure("gemini", { status: 429, retryAfterSeconds: 120 });
  assert.equal(status.retryAfterMs, 120_000);
  now += 120_001;
  assert.equal(pool.isCoolingDown("gemini"), false);
});

test("repeated quota failures use bounded exponential backoff", () => {
  let now = 10_000;
  const pool = new ProviderQuotaPool({ now: () => now, defaultQuotaCooldownMs: 10_000, maxQuotaCooldownMs: 30_000 });
  assert.equal(pool.recordFailure("groq", { status: 429 }).retryAfterMs, 10_000);
  now += 10_001;
  assert.equal(pool.recordFailure("groq", { status: 429 }).retryAfterMs, 20_000);
  now += 20_001;
  assert.equal(pool.recordFailure("groq", { status: 429 }).retryAfterMs, 30_000);
});

test("successful provider response clears its cooldown and failure streak", () => {
  const pool = new ProviderQuotaPool({ now: () => 1000 });
  pool.recordFailure("groq", { status: 429 });
  const status = pool.recordSuccess("groq");
  assert.equal(status.coolingDown, false);
  assert.equal(status.failures, 0);
  assert.equal(status.quotaFailures, 0);
});

test("ordinary non-retryable errors do not create quota cooldowns", () => {
  const pool = new ProviderQuotaPool({ now: () => 1000 });
  const status = pool.recordFailure("groq", { status: 400, code: "BAD_REQUEST" });
  assert.equal(status.coolingDown, false);
});
