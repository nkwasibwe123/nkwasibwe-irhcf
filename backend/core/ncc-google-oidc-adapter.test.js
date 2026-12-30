"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNccGoogleOidcAdapters } = require("./ncc-google-oidc-adapter");

const env = {
  GOOGLE_SIGNIN_CLIENT_ID: "client-id",
  GOOGLE_SIGNIN_CLIENT_SECRET: "client-secret",
  GOOGLE_SIGNIN_REDIRECT_URI: "https://irhcf.example/api/ncc/recovery/google/callback",
  GOOGLE_OAUTH_STATE_SECRET: "a".repeat(48)
};

test("requires exact registered Google recovery callback URL", () => {
  assert.throws(() => createNccGoogleOidcAdapters({ env, redirectUri: "https://attacker.example/callback" }),
    error => error.code === "NCC_GOOGLE_REDIRECT_MISMATCH");
});

test("rejects insecure non-local callback URLs", () => {
  assert.throws(() => createNccGoogleOidcAdapters({
    env: { ...env, GOOGLE_SIGNIN_REDIRECT_URI: "http://irhcf.example/callback" }
  }), error => error.code === "NCC_GOOGLE_REDIRECT_INVALID");
});

test("creates authorization request with configured callback and OIDC PKCE", () => {
  const adapters = createNccGoogleOidcAdapters({ env });
  const request = adapters.createAuthorizationRequest();
  const url = new URL(request.url);
  assert.equal(url.searchParams.get("redirect_uri"), env.GOOGLE_SIGNIN_REDIRECT_URI);
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(typeof request.nonce, "string");
  assert.equal(typeof request.codeVerifier, "string");
});

test("exchange adapter refuses callback override mismatch before network access", async () => {
  const adapters = createNccGoogleOidcAdapters({ env, fetchImpl: () => { throw new Error("must not fetch"); } });
  await assert.rejects(
    adapters.exchangeAuthorizationCode({ code: "code", codeVerifier: "A".repeat(48), redirectUri: "https://evil.example" }),
    error => error.code === "NCC_GOOGLE_REDIRECT_MISMATCH"
  );
});
