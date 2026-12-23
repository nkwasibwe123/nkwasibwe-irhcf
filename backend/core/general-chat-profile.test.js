"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { IDENTITY_INSTRUCTION, normalizeGeneralChatMode, getGeneralChatModeInstruction } = require("./general-chat-profile");

test("accepts only supported General Chat modes", () => {
  assert.equal(normalizeGeneralChatMode("coding"), "coding");
  assert.equal(normalizeGeneralChatMode("DEEP"), "deep");
  assert.equal(normalizeGeneralChatMode("research"), "research");
  assert.equal(normalizeGeneralChatMode("analysis"), "analysis");
  assert.equal(normalizeGeneralChatMode("compare"), "compare");
  assert.equal(normalizeGeneralChatMode("arbitrary-system-prompt"), "auto");
  assert.equal(normalizeGeneralChatMode(null), "auto");
});

test("every mode has a bounded authored instruction", () => {
  for (const mode of ["auto", "deep", "analysis", "compare", "research", "study", "coding", "creative"]) {
    const profile = getGeneralChatModeInstruction(mode);
    assert.equal(profile.mode, mode);
    assert.ok(profile.instruction.length > 20);
    assert.ok(profile.instruction.length < 600);
  }
});

test("General Chat has its own identity and honest capability boundaries", () => {
  assert.match(IDENTITY_INSTRUCTION, /original, product-owned AI assistant/i);
  assert.match(IDENTITY_INSTRUCTION, /not a clone or impersonation/i);
  assert.match(IDENTITY_INSTRUCTION, /Never fabricate tool use/i);
  assert.match(IDENTITY_INSTRUCTION, /Preserve the user's original requirements/i);
  assert.match(IDENTITY_INSTRUCTION, /Do not claim native-level quality/i);
});
