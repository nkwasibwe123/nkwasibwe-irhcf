"use strict";

const crypto = require("node:crypto");

const GITHUB_ISSUER = "https://token.actions.githubusercontent.com";
const GITHUB_JWKS_URL = GITHUB_ISSUER + "/.well-known/jwks";

function decodePart(value, field) {
  try {
    return JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
  } catch {
    throw Object.assign(new Error("GitHub Actions OIDC " + field + " is invalid"), { code: "GITHUB_OIDC_INVALID_TOKEN" });
  }
}

function createGitHubActionsOidcVerifier(options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const audience = String(options.audience || "https://nkwasibwe-irhcf.onrender.com");
  const repository = String(options.repository || "nkwasibwe123/nkwasibwe-irhcf");
  const repositoryOwner = repository.split("/")[0];
  const workflowRef = String(options.workflowRef ||
    repository + "/.github/workflows/continuous-research-watch.yml@refs/heads/main");
  let cachedKeys = null;
  let cachedUntil = 0;
  let refreshPromise = null;

  async function getKeys() {
    if (cachedKeys && now() < cachedUntil) return cachedKeys;
    if (refreshPromise) return refreshPromise;
    refreshPromise = (async () => {
      if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable for GitHub OIDC verification");
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const response = await fetchImpl(GITHUB_JWKS_URL, {
          method: "GET",
          headers: { accept: "application/json" },
          redirect: "error",
          signal: controller.signal
        });
        if (!response?.ok) throw new Error("GitHub OIDC signing-key service returned HTTP " + (response?.status || "unknown"));
        const data = await response.json();
        if (!Array.isArray(data?.keys) || data.keys.length < 1 || data.keys.length > 20) {
          throw new Error("GitHub OIDC signing-key set is invalid");
        }
        cachedKeys = data.keys;
        cachedUntil = now() + 10 * 60 * 1000;
        return cachedKeys;
      } finally {
        clearTimeout(timer);
        refreshPromise = null;
      }
    })();
    return refreshPromise;
  }

  async function verify(token) {
    if (typeof token !== "string" || token.length < 100 || token.length > 12000) {
      throw Object.assign(new Error("GitHub Actions OIDC token is missing or malformed"), { code: "GITHUB_OIDC_INVALID_TOKEN" });
    }
    const parts = token.split(".");
    if (parts.length !== 3) throw Object.assign(new Error("GitHub Actions OIDC token is malformed"), { code: "GITHUB_OIDC_INVALID_TOKEN" });
    const header = decodePart(parts[0], "header");
    const claims = decodePart(parts[1], "claims");
    if (header.alg !== "RS256" || typeof header.kid !== "string" || !header.kid) {
      throw Object.assign(new Error("GitHub Actions OIDC signing algorithm is not accepted"), { code: "GITHUB_OIDC_INVALID_TOKEN" });
    }
    const keys = await getKeys();
    let jwk = keys.find(key => key.kid === header.kid && key.kty === "RSA" &&
      (key.use === undefined || key.use === "sig") && (key.alg === undefined || key.alg === "RS256"));
    if (!jwk) {
      cachedKeys = null;
      const refreshed = await getKeys();
      jwk = refreshed.find(key => key.kid === header.kid && key.kty === "RSA" &&
        (key.use === undefined || key.use === "sig") && (key.alg === undefined || key.alg === "RS256"));
    }
    if (!jwk) throw Object.assign(new Error("GitHub Actions OIDC signing key was not found"), { code: "GITHUB_OIDC_KEY_NOT_FOUND" });
    const publicKey = crypto.createPublicKey({ key: jwk, format: "jwk" });
    const signed = parts[0] + "." + parts[1];
    const signature = Buffer.from(parts[2], "base64url");
    if (!crypto.verify("RSA-SHA256", Buffer.from(signed), publicKey, signature)) {
      throw Object.assign(new Error("GitHub Actions OIDC signature is invalid"), { code: "GITHUB_OIDC_INVALID_SIGNATURE" });
    }

    const currentSeconds = Math.floor(now() / 1000);
    const audiences = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== GITHUB_ISSUER ||
        !audiences.includes(audience) ||
        !Number.isFinite(claims.exp) || claims.exp <= currentSeconds ||
        !Number.isFinite(claims.nbf) || claims.nbf > currentSeconds + 60 ||
        claims.repository !== repository ||
        claims.repository_owner !== repositoryOwner ||
        claims.ref !== "refs/heads/main" ||
        !["schedule", "workflow_dispatch", "push"].includes(claims.event_name) ||
        claims.workflow_ref !== workflowRef) {
      throw Object.assign(new Error("GitHub Actions OIDC claims do not match the trusted research workflow"), {
        code: "GITHUB_OIDC_CLAIMS_REJECTED"
      });
    }
    return Object.freeze({
      verified: true,
      repository: claims.repository,
      workflowRef: claims.workflow_ref,
      eventName: claims.event_name,
      runId: String(claims.run_id || ""),
      runAttempt: Number(claims.run_attempt || 1)
    });
  }

  return Object.freeze({ verify, getStatus: () => ({
    configured: true, issuer: GITHUB_ISSUER, audience, repository, workflowRef
  }) });
}

module.exports = { GITHUB_ISSUER, GITHUB_JWKS_URL, createGitHubActionsOidcVerifier };
