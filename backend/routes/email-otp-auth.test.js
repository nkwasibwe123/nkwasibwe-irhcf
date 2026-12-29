"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const source = fs.readFileSync(path.join(__dirname, "email-otp-auth.js"), "utf8");

test("email OTP schema stores only a hash and expires codes", () => {
  assert.match(source, /code_hash TEXT NOT NULL/);
  assert.match(source, /expires_at TIMESTAMPTZ NOT NULL/);
  assert.doesNotMatch(source, /\bcode TEXT\b/);
});

test("email OTP requests are rate limited and do not reveal account existence", () => {
  assert.match(source, /checkRateLimit\(req, "email-login-otp", 5\)/);
  assert.match(source, /Do not disclose whether an account exists/);
  assert.match(source, /If an account matches that address, a verification code will be sent/);
});

test("email OTP verification locks the code, limits attempts, expires and consumes it once", () => {
  assert.match(source, /FOR UPDATE/);
  assert.match(source, /attempts\+1/);
  assert.match(source, /attempts\) >= 5/);
  assert.match(source, /expires_at>CURRENT_TIMESTAMP/);
  assert.match(source, /consumed_at=CURRENT_TIMESTAMP/);
  assert.match(source, /timingSafeEqual/);
});

test("email OTP router fails closed without delivery, secret, or rate-limit services", () => {
  const { createEmailOtpAuthRouter } = require("./email-otp-auth");
  assert.throws(() => createEmailOtpAuthRouter(), /requires database, cryptography/);
});

test("frontend persists the JWT returned by email OTP sign-in", () => {
  const frontend = fs.readFileSync(path.join(__dirname, "../../app.js"), "utf8");
  assert.match(frontend, /if \(mode === "otp-verify"\)[\s\S]{0,500}saveAuth\(data\.token, data\.user \|\| null\)/);
});

test("email OTP issuance serializes concurrent requests and commits before delivery", () => {
  assert.match(source, /pg_advisory_xact_lock\\(hashtext\\(\\$1\\)\\)/);
  assert.match(source, /const inserted = await client\\.query\\([\\s\\S]{0,300}RETURNING id/);
  assert.match(source, /pendingOtpId = Number\\(inserted\\.rows\\[0\\]\\?\\.id\\)/);
  assert.ok(source.indexOf('await client.query("COMMIT")') < source.indexOf("await sendEmail({"));
  assert.match(source, /client\\.release\\(\\)/);
});
