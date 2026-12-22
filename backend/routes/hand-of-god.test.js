"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { cleanText, STATES, AREAS } = require("./hand-of-god");

test("Hand of God accepts only declared mood states", () => {
  assert.equal(STATES.has("stressed"), true);
  assert.equal(STATES.has("unsafe"), true);
  assert.equal(STATES.has("invented"), false);
});

test("Hand of God accepts only declared support areas", () => {
  assert.equal(AREAS.has("wellbeing"), true);
  assert.equal(AREAS.has("work"), true);
  assert.equal(AREAS.has("unrestricted-access"), false);
});

test("personal text is trimmed and bounded", () => {
  assert.equal(cleanText("  hello  "), "hello");
  assert.equal(cleanText("x".repeat(5000)).length, 4000);
  assert.equal(cleanText({ unsafe: true }), "");
});
