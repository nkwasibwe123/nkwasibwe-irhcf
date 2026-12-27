"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const {
  GITHUB_AUTH_ENDPOINT, GITHUB_TOKEN_ENDPOINT,
  buildAuthorizationUrl, exchangeAuthorizationCode, fetchGitHubUser
} = require("./github-oauth");

test("GitHub OAuth URL binds the configured redirect, explicit scopes and random state", () => {
  const result = buildAuthorizationUrl({
    clientId: "client-id",
    redirectUri: "https://irhcf.example/api/integrations/github/callback",
    scopes: ["public_repo", "read:user", "user:email"],
    state: "random-state"
  });
  const url = new URL(result.url);
  assert.equal(url.origin + url.pathname, GITHUB_AUTH_ENDPOINT);
  assert.equal(url.searchParams.get("client_id"), "client-id");
  assert.equal(url.searchParams.get("redirect_uri"), "https://irhcf.example/api/integrations/github/callback");
  assert.equal(url.searchParams.get("scope"), "public_repo read:user user:email");
  assert.equal(url.searchParams.get("state"), "random-state");
});

test("GitHub OAuth rejects missing config and unsupported scopes", () => {
  assert.throws(() => buildAuthorizationUrl({ clientId: "", redirectUri: "https://x.test/callback" }), /GITHUB_CLIENT_ID/);
  assert.throws(() => buildAuthorizationUrl({
    clientId: "id", redirectUri: "https://x.test/callback", scopes: ["admin:org"]
  }), /Unsupported GitHub OAuth scope/);
});

test("GitHub OAuth exchanges authorization code without exposing token in errors", async () => {
  let called = false;
  const payload = await exchangeAuthorizationCode({
    code: "one-time-code", clientId: "client-id", clientSecret: "secret-value",
    redirectUri: "https://irhcf.example/callback",
    fetchImpl: async (url, options) => {
      called = true;
      assert.equal(url, GITHUB_TOKEN_ENDPOINT);
      assert.equal(options.method, "POST");
      assert.equal(options.headers.Accept, "application/json");
      assert.match(String(options.body), /code=one-time-code/);
      return { ok: true, async json() { return { access_token: "never-log-this", scope: "public_repo" }; } };
    }
  });
  assert.equal(called, true);
  assert.equal(payload.access_token, "never-log-this");
});

test("GitHub OAuth rejects unsuccessful token exchange", async () => {
  await assert.rejects(() => exchangeAuthorizationCode({
    code: "bad-code", clientId: "client-id", clientSecret: "secret",
    redirectUri: "https://irhcf.example/callback",
    fetchImpl: async () => ({ ok: false, async json() { return { error: "bad_verification_code" }; } })
  }), error => error.code === "GITHUB_OAUTH_EXCHANGE_FAILED" && !error.message.includes("secret"));
});

test("GitHub profile lookup returns only the verified account identity", async () => {
  const user = await fetchGitHubUser({
    accessToken: "private-token",
    fetchImpl: async (url, options) => {
      assert.equal(url, "https://api.github.com/user");
      assert.equal(options.headers.Authorization, "Bearer private-token");
      return { ok: true, async json() { return { id: 123, login: "owner", name: "Owner Name", email: "private@example.com" }; } };
    }
  });
  assert.deepEqual(user, { id: "123", login: "owner", name: "Owner Name" });
});
