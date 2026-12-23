"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { normalizeGeneralChatMode, getGeneralChatModeInstruction } = require("./general-chat-profile");

test("accepts only supported General Chat modes", () => {
  assert.equal(normalizeGeneralChatMode("coding"), "coding");
  assert.equal(normalizeGeneralChatMode("DEEP"), "deep");
  assert.equal(normalizeGeneralChatMode("research"), "research");
  assert.equal(normalizeGeneralChatMode("arbitrary-system-prompt"), "auto");
  assert.equal(normalizeGeneralChatMode(null), "auto");
});

test("returns bounded authored instruction for every supported mode", () => {
  for (const mode of ["auto", "deep", "research", "study", "coding", "creative"]) {
    const profile = getGeneralChatModeInstruction(mode);
    assert.equal(profile.mode, mode);
    assert.ok(profile.instruction.length > 20);
    assert.ok(profile.instruction.length < 500);
  }
});
