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


test("detects supported scripts and keeps Japanese distinct from Chinese", () => {
  assert.equal(detectAgentLanguage("你好，世界"), "zh");
  assert.equal(detectAgentLanguage("こんにちは世界"), "ja");
  assert.equal(detectAgentLanguage("안녕하세요"), "ko");
  assert.equal(detectAgentLanguage("مرحبا"), "ar");
  assert.equal(detectAgentLanguage("नमस्ते"), "hi");
  assert.equal(detectAgentLanguage("Привет"), "ru");
});

test("detects Kiswahili and common additional Latin-script languages", () => {
  assert.equal(detectAgentLanguage("Habari, naomba unisaidie tafadhali"), "sw");
  assert.equal(detectAgentLanguage("Hola, por favor ayúdame"), "es");
  assert.equal(detectAgentLanguage("Olá, por favor preciso de ajuda"), "pt");
});


test("detects Kinyarwanda leadership and institutional questions from the user's real examples", () => {
  assert.equal(detectAgentLanguage("Ninde muperezida wurwanda ikomeye kurusha abandi babaye abs president murwanda"), "rw");
  assert.equal(detectAgentLanguage("Mbwira umuyobozi mukuru wa RDF, RNP na RCS"), "rw");
  assert.equal(detectAgentLanguage("Ninde uyobora RNP?"), "rw");
  assert.equal(detectAgentLanguage("Umugaba mukuru w'ingabo z'u Rwanda ni nde?"), "rw");
});

test("detects Kinyarwanda scientific and explanatory questions", () => {
  assert.equal(detectAgentLanguage("Sobanura impamvu amazi ashobora gutuma umuntu aruka"), "rw");
  assert.equal(detectAgentLanguage("Mbwira uko iki kibazo cyakemuka"), "rw");
});
