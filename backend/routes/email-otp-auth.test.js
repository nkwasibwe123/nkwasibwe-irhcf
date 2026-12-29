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

test("email OTP issuance holds a per-email lock through delivery and releases it", () => {
  assert.ok(source.includes('SELECT pg_advisory_lock(hashtext($1))'));
  assert.ok(source.includes('SELECT pg_advisory_unlock(hashtext($1))'));
  assert.ok(source.includes('const inserted = await client.query('));
  assert.ok(source.includes('pendingOtpId = Number(inserted.rows[0]?.id)'));
  const lock = source.indexOf('SELECT pg_advisory_lock(hashtext($1))');
  const delivery = source.indexOf('await sendEmail({', lock);
  const unlock = source.indexOf('SELECT pg_advisory_unlock(hashtext($1))', delivery);
  assert.ok(lock >= 0 && delivery > lock && unlock > delivery);
  assert.ok(source.includes('transactionOpen = false'));
});

test("email OTP destroys the pooled connection if the session lock cannot be released", () => {
  assert.match(source, /let releaseError;/);
  assert.match(source, /catch \(error\) \{\s*releaseError = error;\s*\}/);
  assert.match(source, /client\.release\(releaseError\)/);
  assert.doesNotMatch(source, /pg_advisory_unlock\(hashtext\(\$1\)\)[^;]*\.catch\(\(\) => \{\}\)/);
});


test("email OTP destroys a pooled client when PostgreSQL advisory unlock fails", async () => {
  const { createEmailOtpAuthRouter } = require("./email-otp-auth");
  const unlockError = new Error("connection lost during advisory unlock");
  let releasedWith;
  const client = {
    async query(sql) {
      if (sql.includes("SELECT id FROM users")) return { rows: [{ id: 7 }] };
      if (sql.includes("RETURNING id")) return { rows: [{ id: 41 }] };
      if (sql.includes("pg_advisory_unlock")) throw unlockError;
      return { rows: [] };
    },
    release(error) { releasedWith = error; }
  };
  const router = createEmailOtpAuthRouter({
    pool: { query: async () => ({ rows: [] }), connect: async () => client },
    issueToken: () => "unused",
    safeUser: user => user,
    hashSecret: "test-hash-secret-with-at-least-32-characters",
    sendEmail: async () => {},
    checkRateLimit: () => ({ allowed: true })
  });
  const layer = router.stack.find(item => item.route?.path === "/email/request-code");
  const handler = layer.route.stack[0].handle;
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
    setHeader() {}
  };
  await handler({ body: { email: "owner@example.test" } }, response);
  assert.equal(response.statusCode, 202);
  assert.equal(releasedWith, unlockError);
});

test("email OTP delivery failures return the same generic response as unknown accounts", () => {
  assert.match(source, /catch \(error\) \{[\s\S]*?Email OTP delivery failed:[\s\S]*?return res\.status\(202\)\.json\(\{/);
  assert.doesNotMatch(source, /AUTH_OTP_DELIVERY_UNAVAILABLE/);
});
