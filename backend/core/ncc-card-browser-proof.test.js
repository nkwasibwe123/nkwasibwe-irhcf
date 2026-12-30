"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const html = fs.readFileSync("friends.html", "utf8");
const panel = html.indexOf('id="nccGateForm"');
assert.notEqual(panel, -1, "NCC card panel must exist");
const start = html.indexOf("<script>", panel);
const end = html.indexOf("</script>", start);
assert.ok(start > panel && end > start, "NCC card script must exist");
const script = html.slice(start + 8, end);

test("NCC card browser client script parses", () => {
  assert.doesNotThrow(() => new vm.Script(script));
});

test("NCC card reads and issuance sign method, exact path, timestamp, nonce and body hash", () => {
  assert.match(script, /crypto\.subtle\.digest\("SHA-256"/);
  assert.match(script, /method,path,timestamp,nonce,bodyHash/);
  assert.match(script, /X-NCC-Device-ID/);
  assert.match(script, /X-NCC-Timestamp/);
  assert.match(script, /X-NCC-Nonce/);
  assert.match(script, /X-NCC-Signature/);
  assert.match(script, /local\?\.enrolled&&local\?\.deviceId&&local\?\.privateKey/);
});

test("NCC card client never exports or stores the private key in localStorage", () => {
  assert.match(script, /readDevice\(\)/);
  assert.doesNotMatch(script, /localStorage\.setItem\([^)]*privateKey/);
  assert.doesNotMatch(script, /exportKey\("jwk",local\.privateKey\)/);
});
