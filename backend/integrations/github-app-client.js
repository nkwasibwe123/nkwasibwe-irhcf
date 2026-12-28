"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs/promises");

const API_ROOT = "https://api.github.com";
const API_VERSION = "2022-11-28";
const DEFAULT_REPOSITORY = "nkwasibwe123/nkwasibwe-irhcf";

function clean(value, max = 200) {
  return String(value ?? "").trim().slice(0, max);
}

function readConfig(env = process.env) {
  const appId = clean(env.GITHUB_APP_ID, 40);
  const installationId = clean(env.GITHUB_APP_INSTALLATION_ID, 40);
  const repository = clean(env.GITHUB_APP_REPOSITORY || DEFAULT_REPOSITORY, 200);
  const privateKeyPath = clean(env.GITHUB_APP_PRIVATE_KEY_PATH, 1000);
  const validRepository = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository);
  return {
    configured: /^\d+$/.test(appId) && /^\d+$/.test(installationId) &&
      Boolean(privateKeyPath) && validRepository,
    appId,
    installationId,
    repository,
    privateKeyPath
  };
}

function createAppJwt({ appId, privateKey, now = Date.now() }) {
  if (!/^\d+$/.test(String(appId || ""))) throw new Error("GitHub App ID is invalid.");
  if (typeof privateKey !== "string" || !privateKey.includes("BEGIN RSA PRIVATE KEY")) {
    throw new Error("GitHub App private key is missing or invalid.");
  }
  const issuedAt = Math.floor(now / 1000) - 60;
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({
    iat: issuedAt,
    exp: issuedAt + 9 * 60,
    iss: String(appId)
  })).toString("base64url");
  const unsigned = header + "." + payload;
  const signature = crypto.sign("RSA-SHA256", Buffer.from(unsigned), privateKey).toString("base64url");
  return unsigned + "." + signature;
}

function createGitHubAppClient({
  env = process.env,
  fetchImpl = globalThis.fetch,
  now = () => Date.now(),
  privateKey: injectedPrivateKey = null
} = {}) {
  const config = readConfig(env);
  let cachedToken = null;
  let cachedUntil = 0;
  let cachedPermissions = null;

  async function loadPrivateKey() {
    if (typeof injectedPrivateKey === "string" && injectedPrivateKey) return injectedPrivateKey;
    if (!config.privateKeyPath) throw new Error("GitHub App private-key Secret File is not configured.");
    return fs.readFile(config.privateKeyPath, "utf8");
  }

  async function installationToken() {
    if (!config.configured) {
      throw Object.assign(new Error("GitHub App integration is not configured."), { code: "GITHUB_APP_NOT_CONFIGURED" });
    }
    if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable.");
    if (cachedToken && now() < cachedUntil - 60_000) return cachedToken;
    const key = await loadPrivateKey();
    const jwt = createAppJwt({ appId: config.appId, privateKey: key, now: now() });
    const response = await fetchImpl(
      API_ROOT + "/app/installations/" + encodeURIComponent(config.installationId) + "/access_tokens",
      {
        method: "POST",
        headers: {
          authorization: "Bearer " + jwt,
          accept: "application/vnd.github+json",
          "content-type": "application/json",
          "x-github-api-version": API_VERSION
        },
        body: "{}",
        redirect: "error"
      }
    );
    if (!response?.ok) {
      throw Object.assign(new Error("GitHub App token exchange failed with HTTP " + (response?.status || "unknown") + "."), {
        code: "GITHUB_APP_TOKEN_EXCHANGE_FAILED"
      });
    }
    const body = await response.json();
    if (typeof body?.token !== "string" || !body.token || !body.expires_at) {
      throw Object.assign(new Error("GitHub returned an invalid installation token response."), { code: "GITHUB_APP_TOKEN_INVALID" });
    }
    const expiry = Date.parse(body.expires_at);
    if (!Number.isFinite(expiry) || expiry <= now()) {
      throw Object.assign(new Error("GitHub returned an expired installation token."), { code: "GITHUB_APP_TOKEN_EXPIRED" });
    }
    cachedToken = body.token;
    cachedUntil = expiry;
    cachedPermissions = body.permissions && typeof body.permissions === "object" ? body.permissions : null;
    return cachedToken;
  }

  async function request(path, { method = "GET", body } = {}) {
    const repositoryPath = "/repos/" + config.repository;
    if (String(path) !== repositoryPath && !String(path).startsWith(repositoryPath + "/")) {
      throw Object.assign(new Error("GitHub App client is restricted to its configured repository."), {
        code: "GITHUB_APP_REPOSITORY_FORBIDDEN"
      });
    }
    const token = await installationToken();
    const response = await fetchImpl(API_ROOT + path, {
      method,
      headers: {
        authorization: "Bearer " + token,
        accept: "application/vnd.github+json",
        "content-type": "application/json",
        "x-github-api-version": API_VERSION
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error"
    });
    if (!response?.ok) {
      throw Object.assign(new Error("GitHub repository request failed with HTTP " + (response?.status || "unknown") + "."), {
        code: "GITHUB_APP_API_ERROR", status: response?.status || null
      });
    }
    if (response.status === 204) return null;
    return response.json();
  }

  return Object.freeze({
    getStatus() {
      return {
        configured: config.configured,
        repository: config.repository,
        appIdConfigured: Boolean(config.appId),
        installationIdConfigured: Boolean(config.installationId),
        privateKeySecretFileConfigured: Boolean(config.privateKeyPath)
      };
    },
    getInstallationToken: installationToken,
    async getRepository() {
      return request("/repos/" + config.repository);
    },
    async getBranchRef({ branch } = {}) {
      const safeBranch = clean(branch, 120);
      if (!/^[A-Za-z0-9._/-]+$/.test(safeBranch) || safeBranch.includes("..")) throw new Error("Branch name is invalid.");
      return request("/repos/" + config.repository + "/git/ref/heads/" + encodeURIComponent(safeBranch));
    },
    async getFile({ path, ref } = {}) {
      const safePath = clean(path, 240);
      const safeRef = clean(ref, 120);
      if (!safePath || safePath.startsWith("/") || safePath.split("/").some(part => !part || part === "." || part === ".." || part.startsWith(".") || /^(\.env|.*\.(pem|key|p12|pfx))$/i.test(part)) || !safeRef || !/^[A-Za-z0-9._/-]+$/.test(safeRef) || safeRef.includes("..")) throw new Error("File path or Git reference is invalid.");
      const pathPart = safePath.split("/").map(encodeURIComponent).join("/");
      try { return await request("/repos/" + config.repository + "/contents/" + pathPart + "?ref=" + encodeURIComponent(safeRef)); }
      catch (error) { if (error?.status === 404) return null; throw error; }
    },
    async verifyInstallation() {
      await installationToken();
      const repository = await request("/repos/" + config.repository);
      const permissions = cachedPermissions || {};
      const required = { contents: "write", pull_requests: "write", metadata: "read" };
      const rank = { none: 0, read: 1, write: 2, admin: 3 };
      const missingPermissions = Object.entries(required)
        .filter(([name, level]) => (rank[String(permissions[name] || "none").toLowerCase()] || 0) < rank[level])
        .map(([name, level]) => ({ permission: name, required: level }));
      if (missingPermissions.length) {
        throw Object.assign(new Error("GitHub App installation is missing required repository permissions."), {
          code: "GITHUB_APP_PERMISSIONS_INSUFFICIENT",
          missingPermissions
        });
      }
      return {
        verified: true,
        repository: repository?.full_name || config.repository,
        permissions: { contents: permissions.contents, pull_requests: permissions.pull_requests, metadata: permissions.metadata }
      };
    },
    async createBranch({ branch, fromSha }) {
      const safeBranch = clean(branch, 120);
      if (!/^[A-Za-z0-9._/-]+$/.test(safeBranch) || safeBranch.includes("..") || !/^[a-f0-9]{40}$/i.test(String(fromSha || ""))) {
        throw new Error("Branch name or source commit is invalid.");
      }
      return request("/repos/" + config.repository + "/git/refs", {
        method: "POST", body: { ref: "refs/heads/" + safeBranch, sha: fromSha }
      });
    },
    async putFile({ branch, path, content, message, sha = null }) {
      const safeBranch = clean(branch, 120);
      const safePath = clean(path, 240);
      const safeMessage = clean(message, 200);
      const source = String(content ?? "");
      if (!/^[A-Za-z0-9._/-]+$/.test(safeBranch) || safeBranch.includes("..") ||
          !safePath || safePath.startsWith("/") || safePath.split("/").some(part =>
            !part || part === "." || part === ".." || part.startsWith(".") ||
            /^(\.env|.*\.(pem|key|p12|pfx))$/i.test(part)) ||
          !safeMessage || Buffer.byteLength(source, "utf8") > 256 * 1024 ||
          (sha !== null && !/^[a-f0-9]{40}$/i.test(String(sha)))) {
        throw new Error("Candidate file path, branch, message, size or SHA is invalid.");
      }
      const allowedRoots = ["backend/", "public/", "scripts/", "sandbox-runner/"];
      const allowedRootFiles = new Set(["package.json", "README.md", "server.js", "app.js", "index.html"]);
      if (!allowedRoots.some(root => safePath.startsWith(root)) && !allowedRootFiles.has(safePath)) {
        throw Object.assign(new Error("Candidate file is outside approved repository source roots."), { code: "GITHUB_APP_PATH_FORBIDDEN" });
      }
      const payload = { message: safeMessage, content: Buffer.from(source, "utf8").toString("base64"), branch: safeBranch };
      if (sha) payload.sha = sha;
      return request("/repos/" + config.repository + "/contents/" + safePath.split("/").map(encodeURIComponent).join("/"), {
        method: "PUT", body: payload
      });
    },
    async createPullRequest({ title, head, base = "main", body = "" }) {
      const safeTitle = clean(title, 200);
      const safeHead = clean(head, 120);
      const safeBase = clean(base, 120);
      if (!safeTitle || !/^[A-Za-z0-9._/-]+$/.test(safeHead) || !/^[A-Za-z0-9._/-]+$/.test(safeBase)) {
        throw new Error("Pull request title or branch is invalid.");
      }
      return request("/repos/" + config.repository + "/pulls", {
        method: "POST",
        body: { title: safeTitle, head: safeHead, base: safeBase, body: clean(body, 10000), draft: true }
      });
    }
  });
}

module.exports = { API_ROOT, DEFAULT_REPOSITORY, readConfig, createAppJwt, createGitHubAppClient };
