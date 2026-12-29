"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { applyProviderCooldown, clearProviderCooldown, parseRetryAfterMs, MAX_RETRY_AFTER_MS } = require("./provider-cooldown");

test("provider failure cooldown is synchronized into the routing state", () => {
  const states = { gemini: { available: true, cooldownUntil: null } };
  assert.equal(applyProviderCooldown(states, "gemini", 1800000000000), true);
  assert.equal(new Date(states.gemini.cooldownUntil).getTime(), 1800000000000);
  assert.equal(new Date(states.gemini.cooldownUntil).getTime() > Date.now(), true);
});

test("successful provider response clears the routing cooldown", () => {
  const states = { groq: { available: true, cooldownUntil: "2030-01-01T00:00:00.000Z" } };
  assert.equal(clearProviderCooldown(states, "groq"), true);
  assert.equal(states.groq.cooldownUntil, null);
});

test("unknown providers do not mutate routing state", () => {
  const states = { groq: { cooldownUntil: null } };
  assert.equal(applyProviderCooldown(states, "gemini", Date.now() + 1000), false);
  assert.equal(clearProviderCooldown(states, "gemini"), false);
  assert.equal(states.groq.cooldownUntil, null);
});

test("provider retry-after parser supports numeric seconds from SDK errors and HTTP headers", () => {
  assert.equal(parseRetryAfterMs(45), 45000);
  assert.equal(parseRetryAfterMs("12.5"), 12500);
});

test("provider retry-after parser supports HTTP dates and human-readable durations", () => {
  const now = Date.parse("2026-12-29T12:00:00.000Z");
  assert.equal(parseRetryAfterMs("Tue, 29 Dec 2026 12:01:30 GMT", now), 90000);
  assert.equal(parseRetryAfterMs("1h 2m 3.5s", now), 3723500);
});

test("provider retry-after parser clamps untrusted delays and rejects invalid values", () => {
  assert.equal(parseRetryAfterMs("999999"), MAX_RETRY_AFTER_MS);
  assert.equal(parseRetryAfterMs("not-a-delay"), 0);
  assert.equal(parseRetryAfterMs(-5), 0);
});
