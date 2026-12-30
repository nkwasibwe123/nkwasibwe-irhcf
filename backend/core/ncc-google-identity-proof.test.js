"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createNccGoogleIdentityProof, createNccRecoveryIdentityVerifier } = require("./ncc-google-identity-proof");

function fixture({ linked = true } = {}) {
  const state = crypto.randomBytes(32).toString("base64url");
  const nonce = crypto.randomBytes(32).toString("base64url");
  const calls = [];
  const pool = {
    async query(sql, params) {
      calls.push({ sql, params });
      if (sql.includes("SELECT id FROM ncc_device_recovery_requests")) return { rows: [{ id: "request-1" }] };
      if (sql.includes("UPDATE ncc_google_reauth_transactions")) return { rows: [{ recovery_request_id: "request-1", protected_context: "encrypted" }] };
      if (sql.includes("SELECT 1 FROM oauth_provider_identities")) return { rows: linked ? [{ ok: 1 }] : [] };
      if (sql.includes("SELECT 1 FROM ncc_device_recovery_requests")) return { rows: [{ ok: 1 }] };
      return { rows: [] };
    }
  };
  const service = createNccGoogleIdentityProof({
    pool,
    encryptPayload: async value => { calls.push({ encrypted: value }); return "encrypted"; },
    decryptPayload: async () => ({ nonce, codeVerifier: "v".repeat(48), redirectUri: "https://example.test/ncc/google/callback" }),
    createAuthorizationRequest: () => ({ url: "https://accounts.google.test/authorize", state, nonce, codeVerifier: "v".repeat(48) }),
    exchangeAuthorizationCode: async input => { calls.push({ exchange: input }); return { id_token: "signed-token" }; },
    verifyIdToken: async (token, options) => {
      calls.push({ token, options });
      return { provider: "google", subject: "google-subject-1", email: "user@example.test", emailVerified: true };
    },
    redirectUri: "https://example.test/ncc/google/callback"
  });
  return { service, calls, state };
}

test("starts a Google proof transaction bound to the user's pending recovery", async () => {
  const { service, calls } = fixture();
  const result = await service.begin({ userId: 9, recoveryRequestId: "request-1" });
  assert.equal(result.authorizationUrl, "https://accounts.google.test/authorize");
  assert.equal(calls.some(call => call.encrypted?.codeVerifier), true);
  assert.equal(calls.some(call => call.sql?.includes("INSERT INTO ncc_google_reauth_transactions")), true);
});

test("accepts only a verified Google subject already linked to the same user", async () => {
  const { service, calls, state } = fixture();
  const result = await service.complete({ userId: 9, transactionId: "tx-1", state, code: "authorization-code" });
  assert.equal(result.verified, true);
  assert.equal(result.proof.subject, "google-subject-1");
  assert.equal(calls.some(call => call.options?.nonce), true);
  assert.equal(calls.some(call => call.sql?.includes("UPDATE ncc_google_reauth_transactions")), true);
});

test("rejects an unlinked Google identity", async () => {
  const { service, state } = fixture({ linked: false });
  await assert.rejects(
    service.complete({ userId: 9, transactionId: "tx-1", state, code: "authorization-code" }),
    error => error.code === "NCC_OAUTH_IDENTITY_NOT_LINKED"
  );
});

test("rejects an invalid callback before claiming a transaction", async () => {
  const { service, calls, state } = fixture();
  await assert.rejects(
    service.complete({ userId: 0, transactionId: "tx-1", state, code: "authorization-code" }),
    error => error.code === "NCC_OAUTH_CALLBACK_INVALID"
  );
  assert.equal(calls.some(call => call.sql?.includes("UPDATE ncc_google_reauth_transactions")), false);
});

test("requires HTTPS callback outside localhost", () => {
  assert.throws(() => createNccGoogleIdentityProof({
    pool: { query() {} }, encryptPayload() {}, decryptPayload() {},
    createAuthorizationRequest() {}, exchangeAuthorizationCode() {}, verifyIdToken() {},
    redirectUri: "http://example.test/callback"
  }), /HTTPS/);
});

test("recovery verifier binds Google proof to the exact recovery request", async () => {
  const calls = [];
  const verifier = createNccRecoveryIdentityVerifier({
    passwordVerifier: { async verifyIdentityProof() { return false; } },
    googleProof: { async complete(input) {
      calls.push(input);
      return { verified: true, recoveryRequestId: "request-1" };
    } }
  });
  assert.equal(await verifier.verifyIdentityProof({
    userId: 9, recoveryRequestId: "request-1",
    proof: { method: "google", transactionId: "tx", state: "s".repeat(32), code: "code" }
  }), true);
  assert.equal(await verifier.verifyIdentityProof({
    userId: 9, recoveryRequestId: "request-2",
    proof: { method: "google", transactionId: "tx", state: "s".repeat(32), code: "code" }
  }), false);
  assert.equal(calls.length, 2);
});

test("recovery verifier rejects client-supplied verified booleans", async () => {
  const verifier = createNccRecoveryIdentityVerifier({
    passwordVerifier: { async verifyIdentityProof() { return false; } },
    googleProof: { async complete() { throw new Error("must not run"); } }
  });
  assert.equal(await verifier.verifyIdentityProof({
    userId: 9, recoveryRequestId: "request-1",
    proof: { method: "google", verified: true, subject: "forged" }
  }), false);
});
