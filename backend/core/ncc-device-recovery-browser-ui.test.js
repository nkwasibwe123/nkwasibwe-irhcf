"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("friends.html", "utf8");
const marker = '<section class="feed-panel" id="nccDeviceRecoveryPanel"';
const panelStart = html.indexOf(marker);
assert.notEqual(panelStart, -1, "NCC replacement-device recovery panel must exist");
const scriptStart = html.indexOf("<script>", panelStart);
const scriptEnd = html.indexOf("</script>", scriptStart);
assert.ok(scriptStart > panelStart && scriptEnd > scriptStart, "device recovery script must exist");
const script = html.slice(scriptStart + "<script>".length, scriptEnd);

test("NCC device recovery browser script parses", () => {
  assert.doesNotThrow(() => new vm.Script(script));
});

test("replacement private key is generated non-exportable and stored in IndexedDB", () => {
  assert.match(script, /generateKey\(\{name:"ECDSA",namedCurve:"P-256"\},false,\["sign","verify"\]\)/);
  assert.match(script, /indexedDB\.open/);
  assert.match(script, /storeRecord\(record\)/);
  assert.doesNotMatch(script, /localStorage\.setItem|sessionStorage\.setItem/);
});

test("Google popup messages are bound to exact source, API origin, and message type", () => {
  assert.match(script, /event\.source!==popup/);
  assert.match(script, /event\.origin!==API_ORIGIN/);
  assert.match(script, /IRHCF_NCC_GOOGLE_RECOVERY/);
});

test("recovery code and identity proof are submitted only to authenticated no-store completion", () => {
  assert.match(script, /"Authorization":"Bearer "\+t/);
  assert.match(script, /cache:"no-store"/);
  assert.match(script, /recoveryCode,identityProof/);
  assert.doesNotMatch(script, /storeRecord\([^)]*recoveryCode/);
});

test("cooldown and request expiry are checked before completion", () => {
  assert.match(script, /NCC_RECOVERY_COOLDOWN_ACTIVE/);
  assert.match(script, /NCC_RECOVERY_REQUEST_EXPIRED/);
});

test("successful replacement recovery activates the same non-exportable key for NCC card requests", () => {
  assert.match(script, /stageReplacementKey\(\)/);
  assert.match(script, /activateReplacementKey\(\)/);
  assert.match(script, /reconcileCompletedReplacement\(\)/);
  assert.match(script, /irhcf-ncc-device-key-v1/);
  assert.match(script, /store\.put\(\{\.\.\.staged,enrolled:true\},"current"\)/);
  const completeAt = script.indexOf('call("/complete"');
  const activateAt = script.indexOf("activateReplacementKey()", completeAt);
  const clearAt = script.indexOf("clearRecord()", activateAt);
  assert.ok(completeAt >= 0 && activateAt > completeAt && clearAt > activateAt,
    "activate the replacement key after server completion and before clearing recovery state");
});

test("NCC card API signs only with a server-confirmed enrolled device key", () => {
  assert.match(html, /device\?\.enrolled===true&&device\?\.privateKey&&device\?\.deviceId/);
});
