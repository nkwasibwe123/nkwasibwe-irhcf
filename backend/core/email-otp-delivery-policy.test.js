"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { getResendSender, isVerifiedResendSender } = require("./resend-sender-policy");

test("email OTP delivery requires the same verified sender policy as provider status", () => {
  const server = fs.readFileSync(path.join(__dirname, "..", "server.js"), "utf8");
  const gate = server.match(/const emailOtpDeliveryConfigured = Boolean\(([\s\S]*?)\);/);
  assert.ok(gate, "email OTP delivery gate must exist");
  assert.match(gate[1], /process\.env\.RESEND_API_KEY/);
  assert.match(gate[1], /getResendSender\(process\.env\)/);
  assert.match(gate[1], /isVerifiedResendSender\(process\.env\)/);
  assert.match(gate[1], /RESEND_FREE_TIER_CONFIRMED/);
  assert.match(server, /from: getResendSender\(process\.env\)/);
});

test("email OTP sender policy remains fail-closed for unverified and shared test domains", () => {
  assert.equal(isVerifiedResendSender({
    RESEND_SENDER_DOMAIN_VERIFIED: "false",
    AUTH_EMAIL_FROM: "auth@example.test"
  }), false);
  assert.equal(isVerifiedResendSender({
    RESEND_SENDER_DOMAIN_VERIFIED: "true",
    AUTH_EMAIL_FROM: "auth@resend.dev"
  }), false);
  assert.equal(isVerifiedResendSender({
    RESEND_SENDER_DOMAIN_VERIFIED: "true",
    AUTH_EMAIL_FROM: "auth@example.test"
  }), true);
  assert.equal(getResendSender({ AUTH_EMAIL_FROM: "auth@example.test" }), "auth@example.test");
});
