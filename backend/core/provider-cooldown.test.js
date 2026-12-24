"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { applyProviderCooldown, clearProviderCooldown } = require("./provider-cooldown");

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
