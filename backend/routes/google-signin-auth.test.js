"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const crypto = require("node:crypto");

const source = fs.readFileSync(path.join(__dirname, "google-signin-auth.js"), "utf8");

test("Google account linking requires an authenticated server-side identity", () => {
  assert.match(source, /router\.post\("\/google\/link\/start", authenticateToken,/);
  assert.match(source, /intent: "link_account", userId: Number\(req\.user\.id\)/);
  assert.match(source, /typeof authenticateToken !== "function"/);
  assert.match(source, /bcrypt\.compare\(password, passwordHash\)/);
  assert.match(source, /GOOGLE_LINK_REAUTH_REQUIRED/);
  assert.match(source, /GOOGLE_LINK_REAUTH_FAILED/);
});

test("Google account linking binds the verified Google identity to the same email only", () => {
  assert.match(source, /identity\.emailVerified !== true/);
  assert.match(source, /String\(user\.email \|\| ""\)\.trim\(\)\.toLowerCase\(\) !== String\(identity\.email \|\| ""\)\.trim\(\)\.toLowerCase\(\)/);
  assert.match(source, /OAUTH_LINK_EMAIL_MISMATCH/);
  assert.match(source, /Settings → Account & session/);
  assert.match(source, /No accounts were merged/);
});

test("Google identity linking is transactional, unique-conflict safe and audited", () => {
  assert.match(source, /await client\.query\("BEGIN"\)/);
  assert.match(source, /INSERT INTO oauth_provider_identities/);
  assert.match(source, /oauth_identity_linked/);
  assert.match(source, /await client\.query\("COMMIT"\)/);
  assert.match(source, /await client\.query\("ROLLBACK"\)/);
  assert.match(source, /OAUTH_IDENTITY_ALREADY_LINKED/);
});

test("Google account linking never issues a new session or silently merges accounts", () => {
  assert.match(source, /transaction\.intent === "sign_in" \? issueToken\(user\) : undefined/);
  assert.match(source, /transaction\.intent === "link_account" \? "IRHCF_GOOGLE_LINK" : "IRHCF_GOOGLE_SIGNIN"/);
  assert.match(source, /transaction\.intent === "sign_in" \? safeUser\(user\) : undefined/);
});

test("Google link status is authenticated and reveals no provider subject", () => {
  assert.ok(source.includes('router.get("/google/link/status", authenticateToken, async'));
  assert.match(source, /SELECT created_at FROM oauth_provider_identities/);
  assert.ok(source.includes("linked: Boolean(result.rows?.length)"));
  assert.doesNotMatch(source, /SELECT provider_subject FROM oauth_provider_identities/);
});

test("Google link start returns an authorization URL without exposing transaction secrets", async () => {
  const { createGoogleSignInRouter } = require("./google-signin-auth");
  const inserted = [];
  const pool = {
    async query(sql, params) { inserted.push({ sql, params }); return sql.includes("SELECT password_hash") ? { rows: [{ password_hash: "test-hash" }] } : { rows: [] }; },
    async connect() { throw new Error("not expected"); }
  };
  const env = {
    GOOGLE_SIGNIN_CLIENT_ID: "test-client-id",
    GOOGLE_SIGNIN_CLIENT_SECRET: "test-client-secret",
    GOOGLE_SIGNIN_REDIRECT_URI: "https://api.example.test/api/auth/google/callback",
    GOOGLE_OAUTH_STATE_SECRET: "test-state-secret-that-is-at-least-thirty-two-characters",
    IRHCF_OAUTH_CONTEXT_ENCRYPTION_KEY: crypto.randomBytes(32).toString("base64url"),
    GOOGLE_SIGNIN_FRONTEND_ORIGIN: "https://app.example.test"
  };
  const router = createGoogleSignInRouter({
    pool,
    bcrypt: { hash: async () => "unused", compare: async (password, hash) => password === "current-password" && hash === "test-hash" },
    issueToken: () => "unused",
    safeUser: user => user,
    checkRateLimit: () => ({ allowed: true }),
    authenticateToken: (_req, _res, next) => next(),
    env
  });
  const layer = router.stack.find(item => item.route?.path === "/google/link/start");
  assert.ok(layer);
  assert.equal(layer.route.stack[0].handle.name, "authenticateToken");
  const handler = layer.route.stack[1].handle;
  const response = {
    statusCode: 200,
    headers: {},
    setHeader(key, value) { this.headers[key] = value; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; }
  };
  await handler({ user: { id: 42 }, query: {}, body: { password: "current-password" } }, response);
  assert.equal(response.statusCode, 200);
  assert.equal(response.body.success, true);
  assert.match(response.body.authorizationUrl, /^https:\/\/accounts\.google\.com\//);
  assert.equal(inserted.length, 2);
  assert.match(inserted[1].sql, /intent,user_id,state_hash/);
  assert.equal(inserted[1].params[0], "google");
  assert.equal(inserted[1].params[1], "link_account");
  assert.equal(inserted[1].params[2], 42);
  assert.doesNotMatch(JSON.stringify(response.body), /codeVerifier/);
});
