"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  AUTH_ENDPOINT, TOKEN_ENDPOINT, createAuthorizationRequest, verifyAuthorizationState,
  exchangeAuthorizationCode, verifyIdToken, resetJwksCacheForTests
} = require("./google-oidc");

const env = {
  GOOGLE_SIGNIN_CLIENT_ID: "client-id.apps.googleusercontent.com",
  GOOGLE_SIGNIN_CLIENT_SECRET: "test-client-secret",
  GOOGLE_SIGNIN_REDIRECT_URI: "https://api.example.test/auth/google/callback",
  GOOGLE_OAUTH_STATE_SECRET: "a-test-state-secret-that-is-longer-than-32-characters"
};

function b64(value) {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function makeToken(privateKey, claims, header = { alg: "RS256", kid: "test-key", typ: "JWT" }) {
  const input = b64(header) + "." + b64(claims);
  const signature = crypto.sign("RSA-SHA256", Buffer.from(input), privateKey).toString("base64url");
  return input + "." + signature;
}

function identityClaims(overrides = {}) {
  const now = 1_800_000_000;
  return {
    iss: "https://accounts.google.com",
    aud: env.GOOGLE_SIGNIN_CLIENT_ID,
    sub: "google-user-123",
    email: "person@example.test",
    email_verified: true,
    name: "Example User",
    nonce: "expected-nonce",
    iat: now,
    exp: now + 3600,
    ...overrides
  };
}

test("authorization request uses signed state, nonce and S256 PKCE", () => {
  const result = createAuthorizationRequest({ env, now: 1_800_000_000_000 });
  const url = new URL(result.url);
  assert.equal(url.origin + url.pathname, AUTH_ENDPOINT);
  assert.equal(url.searchParams.get("client_id"), env.GOOGLE_SIGNIN_CLIENT_ID);
  assert.equal(url.searchParams.get("redirect_uri"), env.GOOGLE_SIGNIN_REDIRECT_URI);
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.equal(url.searchParams.get("nonce"), result.nonce);
  const expectedChallenge = crypto.createHash("sha256").update(result.codeVerifier).digest("base64url");
  assert.equal(url.searchParams.get("code_challenge"), expectedChallenge);
  assert.equal(verifyAuthorizationState(result.state, env.GOOGLE_OAUTH_STATE_SECRET, { now: 1_800_000_001_000 }).nonce, result.nonce);
});

test("authorization request can use a dedicated recovery callback without changing sign-in defaults", () => {
  const recoveryUri = "https://api.example.test/ncc/recovery/google/callback";
  const result = createAuthorizationRequest({ env, redirectUri: recoveryUri });
  assert.equal(new URL(result.url).searchParams.get("redirect_uri"), recoveryUri);
  const normal = createAuthorizationRequest({ env });
  assert.equal(new URL(normal.url).searchParams.get("redirect_uri"), env.GOOGLE_SIGNIN_REDIRECT_URI);
});

test("token exchange can use a dedicated callback without changing sign-in defaults", async () => {
  const recoveryUri = "https://api.example.test/ncc/recovery/google/callback";
  let body;
  await exchangeAuthorizationCode({
    code: "recovery-code", codeVerifier: "b".repeat(43), env, redirectUri: recoveryUri,
    fetchImpl: async (_url, options) => {
      body = new URLSearchParams(options.body);
      return { ok: true, json: async () => ({ id_token: "recovery-id-token" }) };
    }
  });
  assert.equal(body.get("redirect_uri"), recoveryUri);
  let normalBody;
  await exchangeAuthorizationCode({
    code: "signin-code", codeVerifier: "c".repeat(43), env,
    fetchImpl: async (_url, options) => {
      normalBody = new URLSearchParams(options.body);
      return { ok: true, json: async () => ({ id_token: "signin-id-token" }) };
    }
  });
  assert.equal(normalBody.get("redirect_uri"), env.GOOGLE_SIGNIN_REDIRECT_URI);
});
test("authorization state rejects tampering, weak secrets and expiry", () => {
  const result = createAuthorizationRequest({ env, now: 1_800_000_000_000 });
  assert.throws(() => verifyAuthorizationState(result.state + "x", env.GOOGLE_OAUTH_STATE_SECRET, { now: 1_800_000_000_001 }), error => error.code === "GOOGLE_OIDC_STATE_INVALID");
  assert.throws(() => verifyAuthorizationState(result.state, env.GOOGLE_OAUTH_STATE_SECRET, { now: 1_800_000_700_000 }), error => error.code === "GOOGLE_OIDC_STATE_EXPIRED");
  assert.throws(() => createAuthorizationRequest({ env: { ...env, GOOGLE_OAUTH_STATE_SECRET: "short" } }), error => error.code === "GOOGLE_OIDC_STATE_SECRET_WEAK");
});

test("authorization request refuses insecure non-local redirect URIs", () => {
  assert.throws(() => createAuthorizationRequest({ env: { ...env, GOOGLE_SIGNIN_REDIRECT_URI: "http://api.example.test/callback" } }), /must use HTTPS/);
});

test("authorization code exchange requires PKCE and sends the exact redirect URI", async () => {
  let sent;
  const result = await exchangeAuthorizationCode({
    code: "one-time-code",
    codeVerifier: "a".repeat(43),
    env,
    fetchImpl: async (url, options) => {
      sent = { url, options, body: new URLSearchParams(options.body) };
      return { ok: true, json: async () => ({ id_token: "signed.jwt.token", access_token: "access" }) };
    }
  });
  assert.equal(sent.url, TOKEN_ENDPOINT);
  assert.equal(sent.body.get("code_verifier"), "a".repeat(43));
  assert.equal(sent.body.get("redirect_uri"), env.GOOGLE_SIGNIN_REDIRECT_URI);
  assert.equal(result.id_token, "signed.jwt.token");
  await assert.rejects(exchangeAuthorizationCode({ code: "code", env, fetchImpl: async () => { throw new Error("must not fetch"); } }), /PKCE code verifier/);
});

test("token exchange exposes only bounded safe Google provider error details", async () => {
  await assert.rejects(
    exchangeAuthorizationCode({
      code: "one-time-code",
      codeVerifier: "a".repeat(43),
      env,
      fetchImpl: async () => ({
        ok: false,
        status: 401,
        json: async () => ({
          error: "invalid_client",
          error_description: "The OAuth client was not found."
        })
      })
    }),
    error => {
      assert.equal(error.code, "GOOGLE_OIDC_PROVIDER_ERROR");
      assert.equal(error.status, 401);
      assert.equal(error.providerError, "invalid_client");
      assert.equal(error.providerErrorDescription, "The OAuth client was not found.");
      assert.equal(error.message, "Google identity provider request failed.");
      return true;
    }
  );
});

test("Google identity token validates RS256 signature, issuer, audience, nonce and email verification", async () => {
  resetJwksCacheForTests();
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  const now = 1_800_000_000;
  const token = makeToken(privateKey, identityClaims(), { alg: "RS256", kid: "test-key", typ: "JWT" });
  let calls = 0;
  const identity = await verifyIdToken(token, {
    clientId: env.GOOGLE_SIGNIN_CLIENT_ID,
    nonce: "expected-nonce",
    now,
    fetchImpl: async url => {
      calls += 1;
      assert.equal(url, "https://www.googleapis.com/oauth2/v3/certs");
      return { ok: true, json: async () => ({ keys: [{ ...jwk, kid: "test-key", use: "sig", alg: "RS256" }] }) };
    }
  });
  assert.deepEqual(identity, {
    provider: "google", subject: "google-user-123", email: "person@example.test",
    emailVerified: true, name: "Example User", picture: null
  });
  assert.equal(calls, 1);
});

test("Google identity token rejects wrong nonce, audience, expiry and unverified email", async () => {
  resetJwksCacheForTests();
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  const now = 1_800_000_000;
  const fetchImpl = async () => ({ ok: true, json: async () => ({ keys: [{ ...jwk, kid: "test-key", use: "sig", alg: "RS256" }] }) });
  for (const claims of [
    identityClaims({ nonce: "other" }),
    identityClaims({ aud: "attacker-client" }),
    identityClaims({ azp: "attacker-client" }),
    identityClaims({ exp: now - 1 }),
    identityClaims({ email_verified: false }),
    identityClaims({ email: "not-an-email" })
  ]) {
    resetJwksCacheForTests();
    const token = makeToken(privateKey, claims);
    await assert.rejects(
      verifyIdToken(token, { clientId: env.GOOGLE_SIGNIN_CLIENT_ID, nonce: "expected-nonce", now, fetchImpl }),
      error => error.code === "GOOGLE_OIDC_CLAIMS_INVALID"
    );
  }
});

test("Google identity token rejects tampered signatures and unsupported algorithms", async () => {
  resetJwksCacheForTests();
  const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  const jwk = publicKey.export({ format: "jwk" });
  const now = 1_800_000_000;
  const fetchImpl = async () => ({ ok: true, json: async () => ({ keys: [{ ...jwk, kid: "test-key", use: "sig", alg: "RS256" }] }) });
  const valid = makeToken(privateKey, identityClaims());
  const parts = valid.split(".");
  const tampered = parts[0] + "." + b64(identityClaims({ name: "Tampered" })) + "." + parts[2];
  await assert.rejects(
    verifyIdToken(tampered, { clientId: env.GOOGLE_SIGNIN_CLIENT_ID, nonce: "expected-nonce", now, fetchImpl }),
    error => error.code === "GOOGLE_OIDC_SIGNATURE_INVALID"
  );
  const wrongAlg = makeToken(privateKey, identityClaims(), { alg: "none", kid: "test-key" });
  await assert.rejects(
    verifyIdToken(wrongAlg, { clientId: env.GOOGLE_SIGNIN_CLIENT_ID, nonce: "expected-nonce", now, fetchImpl }),
    error => error.code === "GOOGLE_OIDC_ALGORITHM_INVALID"
  );
});
