"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { createGitHubActionsOidcVerifier, GITHUB_ISSUER } = require("./github-actions-oidc");

const NOW = 1798488000000;
const { publicKey, privateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
const jwk = { ...publicKey.export({ format: "jwk" }), kid: "test-key-1", alg: "RS256", use: "sig" };

function makeToken(overrides = {}, signer = privateKey) {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT", kid: "test-key-1" })).toString("base64url");
  const claims = {
    iss: GITHUB_ISSUER,
    aud: "https://nkwasibwe-irhcf.onrender.com",
    sub: "repo:nkwasibwe123/nkwasibwe-irhcf:ref:refs/heads/main",
    repository: "nkwasibwe123/nkwasibwe-irhcf",
    repository_owner: "nkwasibwe123",
    ref: "refs/heads/main",
    event_name: "schedule",
    workflow_ref: "nkwasibwe123/nkwasibwe-irhcf/.github/workflows/continuous-research-watch.yml@refs/heads/main",
    run_id: "123456",
    run_attempt: "1",
    nbf: Math.floor(NOW / 1000) - 10,
    exp: Math.floor(NOW / 1000) + 300,
    ...overrides
  };
  const payload = Buffer.from(JSON.stringify(claims)).toString("base64url");
  const unsigned = header + "." + payload;
  return unsigned + "." + crypto.sign("RSA-SHA256", Buffer.from(unsigned), signer).toString("base64url");
}

function verifier() {
  let fetches = 0;
  const instance = createGitHubActionsOidcVerifier({
    now: () => NOW,
    fetchImpl: async () => {
      fetches += 1;
      return { ok: true, json: async () => ({ keys: [jwk] }) };
    }
  });
  return { instance, getFetches: () => fetches };
}

test("accepts scheduled, manual, and main-push tokens from the trusted research workflow", async () => {
  const { instance, getFetches } = verifier();
  const result = await instance.verify(makeToken());
  assert.equal(result.verified, true);
  assert.equal(result.repository, "nkwasibwe123/nkwasibwe-irhcf");
  assert.equal(result.eventName, "schedule");
  await instance.verify(makeToken({ event_name: "workflow_dispatch" }));
  const push = await instance.verify(makeToken({ event_name: "push" }));
  assert.equal(push.eventName, "push");
  assert.equal(getFetches(), 1);
});

test("rejects tokens from pull requests, other branches, repos, workflows, or audiences", async () => {
  const { instance } = verifier();
  for (const claims of [
    { event_name: "pull_request" },
    { ref: "refs/heads/feature/unsafe" },
    { repository: "attacker/other" },
    { workflow_ref: "attacker/other/.github/workflows/evil.yml@refs/heads/main" },
    { aud: "https://other.example" }
  ]) {
    await assert.rejects(() => instance.verify(makeToken(claims)), error => error.code === "GITHUB_OIDC_CLAIMS_REJECTED");
  }
});

test("rejects invalid signatures and expired tokens", async () => {
  const { instance } = verifier();
  const { privateKey: otherPrivateKey } = crypto.generateKeyPairSync("rsa", { modulusLength: 2048 });
  await assert.rejects(() => instance.verify(makeToken({}, otherPrivateKey)), error => error.code === "GITHUB_OIDC_INVALID_SIGNATURE");
  await assert.rejects(() => instance.verify(makeToken({ exp: Math.floor(NOW / 1000) - 1 })), error => error.code === "GITHUB_OIDC_CLAIMS_REJECTED");
});
