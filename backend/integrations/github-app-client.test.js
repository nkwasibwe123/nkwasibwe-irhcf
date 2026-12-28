"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const {
  readConfig, createAppJwt, createGitHubAppClient
} = require("./github-app-client");

function fixture() {
  const pair = crypto.generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" }
  });
  const env = {
    GITHUB_APP_ID: "6431398",
    GITHUB_APP_INSTALLATION_ID: "198499087",
    GITHUB_APP_REPOSITORY: "nkwasibwe123/nkwasibwe-irhcf",
    GITHUB_APP_PRIVATE_KEY_PATH: "/run/secrets/github-app.pem"
  };
  return { env, privateKey: pair.privateKey };
}

test("GitHub App configuration fails closed until every required setting exists", () => {
  assert.equal(readConfig({}).configured, false);
  const { env } = fixture();
  assert.equal(readConfig(env).configured, true);
  delete env.GITHUB_APP_PRIVATE_KEY_PATH;
  assert.equal(readConfig(env).configured, false);
});

test("App JWT is RS256 signed and short lived", () => {
  const { env, privateKey } = fixture();
  const token = createAppJwt({ appId: env.GITHUB_APP_ID, privateKey, now: 1_800_000_000_000 });
  const [header, payload, signature] = token.split(".");
  assert.equal(JSON.parse(Buffer.from(header, "base64url").toString()).alg, "RS256");
  const claims = JSON.parse(Buffer.from(payload, "base64url").toString());
  assert.equal(claims.iss, env.GITHUB_APP_ID);
  assert.equal(claims.exp - claims.iat, 540);
  assert.ok(signature.length > 100);
});

test("installation token is cached and repository access is restricted", async () => {
  const { env, privateKey } = fixture();
  let calls = 0;
  const fetchImpl = async (url, options) => {
    calls += 1;
    if (url.includes("/access_tokens")) {
      assert.equal(options.method, "POST");
      return { ok: true, status: 201, json: async () => ({
        token: "test-installation-token",
        expires_at: new Date(1_800_000_600_000).toISOString(),
        permissions: { contents: "write", pull_requests: "write", metadata: "read" }
      }) };
    }
    assert.equal(options.headers.authorization, "Bearer test-installation-token");
    return { ok: true, status: 200, json: async () => ({ full_name: "nkwasibwe123/nkwasibwe-irhcf" }) };
  };
  const client = createGitHubAppClient({
    env, privateKey, fetchImpl, now: () => 1_800_000_000_000
  });
  const token1 = await client.getInstallationToken();
  const token2 = await client.getInstallationToken();
  assert.equal(token1, token2);
  assert.equal(calls, 1);
  const repository = await client.getRepository();
  assert.equal(repository.full_name, env.GITHUB_APP_REPOSITORY);
  const verification = await client.verifyInstallation();
  assert.equal(verification.verified, true);
  assert.equal(verification.permissions.contents, "write");
  const created = await client.createBranch({ branch: "test/branch", fromSha: "a".repeat(40) });
  assert.equal(created.full_name, "nkwasibwe123/nkwasibwe-irhcf");
  assert.equal(calls, 4);
  await assert.rejects(
    () => client.createBranch({ branch: "../escape", fromSha: "a".repeat(40) }),
    /invalid/
  );
  assert.equal(client.getStatus().configured, true);
});

test("missing configuration never attempts a network request", async () => {
  let calls = 0;
  const client = createGitHubAppClient({ env: {}, fetchImpl: async () => { calls += 1; } });
  await assert.rejects(client.getInstallationToken(), { code: "GITHUB_APP_NOT_CONFIGURED" });
  assert.equal(calls, 0);
});

test("reads only safe Git references and returns null for missing candidate files", async () => {
  const { env, privateKey } = fixture();
  const calls = [];
  const fetchImpl = async (url, options) => {
    calls.push(url);
    if (url.includes("/access_tokens")) {
      return { ok: true, status: 201, json: async () => ({
        token: "test-token",
        expires_at: new Date(1_800_000_600_000).toISOString(),
        permissions: { contents: "write", pull_requests: "write", metadata: "read" }
      }) };
    }
    if (url.includes("/git/ref/heads/main")) {
      return { ok: true, status: 200, json: async () => ({ object: { sha: "a".repeat(40) } }) };
    }
    if (url.includes("/contents/backend/core/existing.js")) {
      return { ok: true, status: 200, json: async () => ({
        sha: "b".repeat(40), content: Buffer.from("module.exports = 1;").toString("base64")
      }) };
    }
    if (url.includes("/contents/backend/core/new.js")) {
      return { ok: false, status: 404, json: async () => ({}) };
    }
    throw new Error("Unexpected GitHub API URL: " + url);
  };
  const client = createGitHubAppClient({ env, privateKey, fetchImpl, now: () => 1_800_000_000_000 });
  const ref = await client.getBranchRef({ branch: "main" });
  assert.equal(ref.object.sha, "a".repeat(40));
  const existing = await client.getFile({ path: "backend/core/existing.js", ref: "main" });
  assert.equal(existing.sha, "b".repeat(40));
  const missing = await client.getFile({ path: "backend/core/new.js", ref: "main" });
  assert.equal(missing, null);
  await assert.rejects(() => client.getFile({ path: "../secret", ref: "main" }), /invalid/);
  assert.equal(calls.length, 4);
});
