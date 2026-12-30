"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { ProviderQuotaPool, isQuotaFailure } = require("./provider-quota-pool");

test("429 quota exhaustion places only the affected provider in cooldown", async () => {
  let now = 1000;
  const pool = new ProviderQuotaPool({ now: () => now, defaultQuotaCooldownMs: 60_000 });
  const status = await pool.recordFailure("groq", { status: 429, code: "GROQ_HTTP_ERROR" });
  assert.equal(isQuotaFailure({ status: 429 }), true);
  assert.equal(status.coolingDown, true);
  assert.equal(status.retryAfterMs, 60_000);
  assert.equal(pool.isCoolingDown("groq"), true);
  assert.equal(pool.isCoolingDown("gemini"), false);
});

test("provider Retry-After header value controls cooldown within safe bounds", async () => {
  let now = 5000;
  const pool = new ProviderQuotaPool({ now: () => now, defaultQuotaCooldownMs: 60_000 });
  const status = await pool.recordFailure("gemini", { status: 429, retryAfterSeconds: 120 });
  assert.equal(status.retryAfterMs, 120_000);
  now += 120_001;
  assert.equal(pool.isCoolingDown("gemini"), false);
});

test("repeated quota failures use bounded exponential backoff", async () => {
  let now = 10_000;
  const pool = new ProviderQuotaPool({ now: () => now, defaultQuotaCooldownMs: 10_000, maxQuotaCooldownMs: 30_000 });
  assert.equal((await pool.recordFailure("groq", { status: 429 })).retryAfterMs, 10_000);
  now += 10_001;
  assert.equal((await pool.recordFailure("groq", { status: 429 })).retryAfterMs, 20_000);
  now += 20_001;
  assert.equal((await pool.recordFailure("groq", { status: 429 })).retryAfterMs, 30_000);
});

test("successful provider response clears its cooldown and failure streak", async () => {
  const pool = new ProviderQuotaPool({ now: () => 1000 });
  await pool.recordFailure("groq", { status: 429 });
  const status = await pool.recordSuccess("groq");
  assert.equal(status.coolingDown, false);
  assert.equal(status.failures, 0);
  assert.equal(status.quotaFailures, 0);
});

test("ordinary non-retryable errors do not create quota cooldowns", async () => {
  const pool = new ProviderQuotaPool({ now: () => 1000 });
  const status = await pool.recordFailure("groq", { status: 400, code: "BAD_REQUEST" });
  assert.equal(status.coolingDown, false);
});


test("durable quota state is restored after a pool restart and refreshed from shared storage", async () => {
  const rows = [];
  const store = {
    async loadAll() { return rows.map(row => ({ ...row })); },
    async saveState(state) {
      const index = rows.findIndex(row => row.provider === state.provider);
      if (index < 0) rows.push({ ...state }); else rows[index] = { ...state };
    }
  };
  let now = 1000;
  const first = new ProviderQuotaPool({ now: () => now, store });
  await first.initialize();
  await first.recordFailure("groq", { status: 429, retryAfterSeconds: 90 });
  const restarted = new ProviderQuotaPool({ now: () => now, store });
  await restarted.refresh();
  assert.equal(restarted.isCoolingDown("groq"), true);
  assert.equal(restarted.getStatus("groq").retryAfterMs, 90_000);
  now += 90_001;
  await restarted.refresh();
  assert.equal(restarted.isCoolingDown("groq"), false);
});

test("provider can be retried as soon as its bounded cooldown expires", async () => {
  let now = 1000;
  const pool = new ProviderQuotaPool({ now: () => now, defaultQuotaCooldownMs: 15_000 });
  const cooling = await pool.recordFailure("gemini", { status: 429 });
  assert.equal(cooling.retryAfterMs, 15_000);
  now += 15_001;
  assert.equal(pool.isCoolingDown("gemini"), false);
  assert.equal(pool.getStatus("gemini").nextProbeAt, cooling.cooldownUntil);
});
