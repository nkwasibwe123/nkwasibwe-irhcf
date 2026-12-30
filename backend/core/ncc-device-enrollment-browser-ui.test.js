"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("friends.html", "utf8");
const marker = '<section class="feed-panel" id="nccDeviceEnrollmentPanel"';
const panelStart = html.indexOf(marker);
assert.notEqual(panelStart, -1, "NCC device enrollment panel must exist");
const scriptStart = html.indexOf("<script>", panelStart);
const scriptEnd = html.indexOf("</script>", scriptStart);
assert.ok(scriptStart > panelStart && scriptEnd > scriptStart, "device enrollment script must exist");
const script = html.slice(scriptStart + "<script>".length, scriptEnd);

test("NCC initial device enrollment script parses", () => {
  assert.doesNotThrow(() => new vm.Script(script));
});

test("enrollment creates a non-exportable P-256 private key and stores it in IndexedDB", () => {
  assert.match(script, /generateKey\(\{name:"ECDSA",namedCurve:"P-256"\},false,\["sign","verify"\]\)/);
  assert.match(script, /indexedDB\.open/);
  assert.match(script, /storeRecord|save\(local\)/);
  assert.doesNotMatch(script, /localStorage\.setItem|sessionStorage\.setItem/);
});

test("enrollment signs the one-time challenge and submits only the public JWK", () => {
  assert.match(script, /subtle\.sign\(\{name:"ECDSA",hash:"SHA-256"\}/);
  assert.match(script, /challengeId:challenge\.challengeId/);
  assert.match(script, /publicKey:local\.publicKey/);
  assert.match(script, /\/ncc\/device\/enroll/);
});

test("already-bound devices are not silently re-enrolled", () => {
  assert.match(script, /data\.bound/);
  assert.match(script, /verified recovery/);
});
