"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createOAuthTransactionStore, digestState, validateRedirectUri } = require("./oauth-transaction-store");

const state = crypto.randomBytes(32).toString("base64url");
const nonce = crypto.randomBytes(32).toString("base64url");
const codeVerifier = crypto.randomBytes(48).toString("base64url");

function fixture() {
  const rows = new Map();
  const calls = [];
  const pool = {
    async query(sql, params = []) {
      calls.push({ sql, params });
      if (/INSERT INTO oauth_login_transactions/.test(sql)) {
        rows.set(params[3], {
          provider: params[0], intent: params[1], user_id: params[2],
          state_hash: params[3], protected_context: params[4],
          redirect_uri: params[5], expires_at: params[6], consumed_at: null
        });
        return { rowCount: 1, rows: [] };
      }
      if (/UPDATE oauth_login_transactions/.test(sql)) {
        const row = rows.get(params[0]);
        if (!row || row.provider !== params[1] || row.intent !== params[2] || row.consumed_at) {
          return { rowCount: 0, rows: [] };
        }
        row.consumed_at = new Date();
        return { rowCount: 1, rows: [row] };
      }
      if (/DELETE FROM oauth_login_transactions/.test(sql)) return { rowCount: 0, rows: [] };
      return { rowCount: 0, rows: [] };
    }
  };
  const store = createOAuthTransactionStore({
    pool,
    encryptPayload: async value => Buffer.from(JSON.stringify(value)).toString("base64url"),
    decryptPayload: async value => JSON.parse(Buffer.from(value, "base64url").toString("utf8"))
  });
  return { store, rows, calls };
}

test("state is stored only as a SHA-256 digest", () => {
  assert.equal(digestState(state), crypto.createHash("sha256").update(state).digest("hex"));
  assert.notEqual(digestState(state), state);
  assert.throws(() => digestState("short"), { code: "OAUTH_STATE_INVALID" });
});

test("redirect URIs require HTTPS except loopback development", () => {
  assert.equal(validateRedirectUri("https://app.example.com/auth/google/callback"), "https://app.example.com/auth/google/callback");
  assert.match(validateRedirectUri("http://localhost:3000/callback"), /^http:/);
  assert.throws(() => validateRedirectUri("http://evil.example/callback"), { code: "OAUTH_REDIRECT_INVALID" });
});

test("creates and atomically consumes a provider-bound sign-in transaction once", async () => {
  const { store, rows, calls } = fixture();
  await store.create({ provider: "google", state, nonce, codeVerifier, redirectUri: "https://app.example.com/auth/google/callback" });
  assert.equal(rows.size, 1);
  const stored = [...rows.values()][0];
  assert.equal(stored.state_hash, digestState(state));
  assert.equal(stored.protected_context.includes(nonce), false);
  assert.equal(stored.protected_context.includes(codeVerifier), false);
  const consumed = await store.consume({ provider: "google", state });
  assert.equal(consumed.nonce, nonce);
  assert.equal(consumed.codeVerifier, codeVerifier);
  assert.equal(consumed.userId, null);
  await assert.rejects(store.consume({ provider: "google", state }), { code: "OAUTH_TRANSACTION_UNAVAILABLE" });
  assert.equal(calls.filter(call => /UPDATE oauth_login_transactions/.test(call.sql)).length, 2);
});

test("does not allow a transaction to be consumed under another provider or intent", async () => {
  const { store } = fixture();
  await store.create({ provider: "google", state, nonce, codeVerifier, redirectUri: "https://app.example.com/callback" });
  await assert.rejects(store.consume({ provider: "facebook", state }), { code: "OAUTH_TRANSACTION_UNAVAILABLE" });
  await assert.rejects(store.consume({ provider: "google", intent: "link_account", state }), { code: "OAUTH_TRANSACTION_UNAVAILABLE" });
});

test("account linking requires a user ID and remains bound to that user", async () => {
  const { store } = fixture();
  await assert.rejects(store.create({ provider: "google", intent: "link_account", state, nonce, codeVerifier, redirectUri: "https://app.example.com/callback" }), /authenticated user ID/);
  await store.create({ provider: "google", intent: "link_account", userId: 42, state, nonce, codeVerifier, redirectUri: "https://app.example.com/callback" });
  const consumed = await store.consume({ provider: "google", intent: "link_account", state });
  assert.equal(consumed.userId, 42);
});

test("rejects invalid PKCE verifier and unsupported providers", async () => {
  const { store } = fixture();
  await assert.rejects(store.create({ provider: "unknown", state, nonce, codeVerifier, redirectUri: "https://app.example.com/callback" }), { code: "OAUTH_PROVIDER_UNSUPPORTED" });
  await assert.rejects(store.create({ provider: "google", state, nonce, codeVerifier: "weak", redirectUri: "https://app.example.com/callback" }), /PKCE verifier/);
});
