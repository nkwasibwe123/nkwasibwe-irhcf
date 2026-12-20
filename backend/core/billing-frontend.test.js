"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const appSource = fs.readFileSync(path.join(__dirname, "../../app.js"), "utf8");

test("credit battery accepts integer balances and renders server-calculated percentage", () => {
  const expectedDigitCheck = String.raw`!/^\d+$/.test(String(wallet.balanceUnits))`;
  const brokenEscapedDigitCheck = String.raw`!/^\\d+$/.test(String(wallet.balanceUnits))`;
  assert.ok(appSource.includes(expectedDigitCheck), "wallet balance must accept decimal integer strings");
  assert.equal(appSource.includes(brokenEscapedDigitCheck), false, "wallet balance must not match a literal backslash-d sequence");
  assert.match(appSource, /Number\(wallet\.batteryPercent\)/);
  assert.match(appSource, /fill\.style\.width = rawPercent \+ "%"/);
});
