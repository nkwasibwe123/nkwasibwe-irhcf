"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNccRecoveryRuntime, REQUIRED_ENV } = require("./ncc-recovery-runtime");

function envFixture() {
  return {
    IRHCF_CREDENTIALS_KEY: "test-only-native-root-secret-32-bytes-minimum",
    GOOGLE_SIGNIN_CLIENT_ID: "client-id-for-tests",
    GOOGLE_SIGNIN_CLIENT_SECRET: "client-secret-for-tests",
    GOOGLE_OAUTH_STATE_SECRET: "test-only-google-state-secret-32-bytes-minimum",
    NCC_GOOGLE_RECOVERY_REDIRECT_URI: "https://api.example.test/api/payments/nkwasibwe-pay/ncc/device-recovery/google/callback",
    NCC_GOOGLE_RECOVERY_FRONTEND_ORIGIN: "https://app.example.test"
  };
}

function fakePool() {
  const calls = [];
  return {
    calls,
    async query(sql, params) {
      calls.push({ sql: String(sql), params });
      return { rows: [] };
    },
    async connect() {
      return { query: async (sql, params) => {
        calls.push({ sql: String(sql), params });
        return { rows: [] };
      }, release() {} };
    }
  };
}

function deps(overrides = {}) {
  return {
    pool: fakePool(),
    bcrypt: { compare: async () => true },
    authenticateToken: (_req, _res, next) => next(),
    checkRateLimit: () => ({ allowed: true }),
    env: envFixture(),
    ...overrides
  };
}

test("disables runtime without required configuration and exposes only missing names", async () => {
  const runtime = createNccRecoveryRuntime({ env: {} });
  assert.equal(runtime.enabled, false);
  assert.deepEqual(runtime.missingConfiguration, REQUIRED_ENV);
  assert.equal(runtime.router, null);
  assert.equal(await runtime.ensureSchema(), false);
});

test("composes native keyring, recovery vault, OAuth proof, recovery service and router", () => {
  const runtime = createNccRecoveryRuntime(deps());
  assert.equal(runtime.enabled, true);
  assert.ok(runtime.router);
  assert.equal(typeof runtime.recoveryCodeVault.issue, "function");
  assert.equal(typeof runtime.googleProof.begin, "function");
  assert.equal(typeof runtime.recovery.complete, "function");
  assert.equal(runtime.keyring.describe().rootSecretExposed, false);
});

test("initializes dependent schemas in order and only once", async () => {
  const pool = fakePool();
  const runtime = createNccRecoveryRuntime(deps({ pool }));
  assert.equal(await runtime.ensureSchema(), true);
  const nonce = pool.calls.findIndex(call => call.sql.includes("CREATE TABLE IF NOT EXISTS ncc_device_request_nonces"));
  const first = pool.calls.findIndex(call => call.sql.includes("CREATE TABLE IF NOT EXISTS irhcf_recovery_codes"));
  const second = pool.calls.findIndex(call => call.sql.includes("CREATE TABLE IF NOT EXISTS ncc_device_recovery_requests"));
  const third = pool.calls.findIndex(call => call.sql.includes("CREATE TABLE IF NOT EXISTS ncc_google_reauth_transactions"));
  assert.ok(nonce >= 0 && first > nonce && second > first && third > second);
  const count = pool.calls.length;
  assert.equal(await runtime.ensureSchema(), true);
  assert.equal(pool.calls.length, count);
});

test("rejects weak native and OAuth state secrets without exposing values", () => {
  const weakRoot = envFixture();
  weakRoot.IRHCF_CREDENTIALS_KEY = "too-short";
  assert.throws(() => createNccRecoveryRuntime(deps({ env: weakRoot })), { code: "NCC_RECOVERY_KEY_INVALID" });
  const weakOAuth = envFixture();
  weakOAuth.GOOGLE_OAUTH_STATE_SECRET = "short";
  assert.throws(() => createNccRecoveryRuntime(deps({ env: weakOAuth })), { code: "NCC_RECOVERY_OAUTH_SECRET_INVALID" });
});

test("rejects invalid Google callback and missing security dependencies", () => {
  const invalidCallback = envFixture();
  invalidCallback.NCC_GOOGLE_RECOVERY_REDIRECT_URI = "http://public.example.test/callback";
  assert.throws(() => createNccRecoveryRuntime(deps({ env: invalidCallback })));
  assert.throws(() => createNccRecoveryRuntime(deps({ bcrypt: null })));
});
