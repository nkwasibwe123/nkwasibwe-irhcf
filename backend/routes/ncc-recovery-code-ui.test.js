"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("friends.html", "utf8");
const marker = '<section class="feed-panel" id="nccRecoveryCodesPanel"';
const sectionStart = html.indexOf(marker);
assert.notEqual(sectionStart, -1, "NCC recovery code panel must exist");
const scriptStart = html.indexOf('<script>', sectionStart);
const scriptEnd = html.indexOf('</script>', scriptStart);
assert.ok(scriptStart > sectionStart && scriptEnd > scriptStart, "recovery UI script must be present");
const script = html.slice(scriptStart + '<script>'.length, scriptEnd);

test("NCC recovery code browser script parses", () => {
  assert.doesNotThrow(() => new vm.Script(script));
});

test("recovery UI uses authenticated no-store issuance and explicit replacement confirmation", () => {
  assert.match(script, /Authorization.*Bearer/);
  assert.match(script, /confirmReplace:true/);
  assert.match(script, /window\.confirm/);
  assert.match(script, /cache:"no-store"/);
  assert.match(script, /pagehide/);
});

test("recovery codes are not persisted in browser storage", () => {
  assert.doesNotMatch(script, /localStorage\.setItem|sessionStorage\.setItem|indexedDB/);
  assert.match(script, /function clearCodes\(\)/);
  assert.match(script, /currentCodes=\[\]/);
});
