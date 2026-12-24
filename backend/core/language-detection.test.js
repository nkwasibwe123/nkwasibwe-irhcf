"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { detectAgentLanguage } = require("./language-detection");

test("detects Kinyarwanda tasks", () => {
  assert.equal(detectAgentLanguage("Muraho, ndashaka ko umfasha"), "rw");
  assert.equal(detectAgentLanguage("Mbwira uko iki kibazo cyakemuka"), "rw");
  assert.equal(detectAgentLanguage("Komeza mpaka dusoje byose. Ntabwo nshaka ko umbaza, bikore neza."), "rw");
  assert.equal(detectAgentLanguage("Ndi Nkwasibwe IRHCF, ncaka ko tasks zose zikora"), "rw");
  assert.equal(detectAgentLanguage("Mbwira uko nakwigarurira umutima wa Chanella?\\n\\n[Response language preference: English.]"), "rw");
\
[Response language preference: English.]"), "rw");
});

test("detects French tasks", () => {
  assert.equal(detectAgentLanguage("Bonjour, pouvez-vous m'aider ?"), "fr");
  assert.equal(detectAgentLanguage("Expliquez-moi ce problème s'il vous plaît"), "fr");
});

test("detects English tasks", () => {
  assert.equal(detectAgentLanguage("Hello, can you help me build a website?"), "en");
});

test("defaults safely for empty, short, and unsupported text", () => {
  assert.equal(detectAgentLanguage(""), "en");
  assert.equal(detectAgentLanguage(null), "en");
  assert.equal(detectAgentLanguage("12345"), "en");
});

test("accepts non-string input without throwing", () => {
  assert.equal(detectAgentLanguage({ task: "Muraho" }), "en");
});

test("detects common short Kinyarwanda acknowledgements and corrections", () => {
  assert.equal(detectAgentLanguage("Yego"), "rw");
  assert.equal(detectAgentLanguage("Nonese umeze ute?"), "rw");
  assert.equal(detectAgentLanguage("None se umeze ute?"), "rw");
  assert.equal(detectAgentLanguage("Umezute se"), "rw");
  assert.equal(detectAgentLanguage("Ntabisubizo"), "rw");
  assert.equal(detectAgentLanguage("Ntabwo"), "rw");
  assert.equal(detectAgentLanguage("Komeza"), "rw");
  assert.equal(detectAgentLanguage("Ncaka ko ukomeza"), "rw");
});
