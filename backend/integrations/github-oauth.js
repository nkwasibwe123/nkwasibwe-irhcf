"use strict";

const crypto = require("node:crypto");

const GITHUB_AUTH_ENDPOINT = "https://github.com/login/oauth/authorize";
const GITHUB_TOKEN_ENDPOINT = "https://github.com/login/oauth/access_token";
const GITHUB_API = "https://api.github.com";

function required(value, name) {
  if (typeof value !== "string" || !value.trim()) throw new Error(name + " is not configured.");
  return value.trim();
}

function createState() {
  return crypto.randomBytes(32).toString("hex");
}

function buildAuthorizationUrl({
  clientId = process.env.GITHUB_CLIENT_ID,
  redirectUri = process.env.GITHUB_OAUTH_REDIRECT_URI,
  scopes = ["public_repo", "read:user", "user:email"],
  state = createState()
} = {}) {
  const safeClientId = required(clientId, "GITHUB_CLIENT_ID");
  const safeRedirect = required(redirectUri, "GITHUB_OAUTH_REDIRECT_URI");
  if (!Array.isArray(scopes) || !scopes.length ||
      scopes.some(scope => !["public_repo", "read:user", "user:email", "repo"].includes(scope))) {
    throw new Error("Unsupported GitHub OAuth scope request.");
  }
  const url = new URL(GITHUB_AUTH_ENDPOINT);
  url.searchParams.set("client_id", safeClientId);
  url.searchParams.set("redirect_uri", safeRedirect);
  url.searchParams.set("scope", scopes.join(" "));
  url.searchParams.set("state", state);
  return { url: url.toString(), state, scopes };
}

async function exchangeAuthorizationCode({
  code,
  clientId = process.env.GITHUB_CLIENT_ID,
  clientSecret = process.env.GITHUB_CLIENT_SECRET,
  redirectUri = process.env.GITHUB_OAUTH_REDIRECT_URI,
  fetchImpl = globalThis.fetch
} = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  const body = new URLSearchParams({
    code: required(code, "GitHub authorization code"),
    client_id: required(clientId, "GITHUB_CLIENT_ID"),
    client_secret: required(clientSecret, "GITHUB_CLIENT_SECRET"),
    redirect_uri: required(redirectUri, "GITHUB_OAUTH_REDIRECT_URI")
  });
  const response = await fetchImpl(GITHUB_TOKEN_ENDPOINT, {
    method: "POST",
    headers: {
      Accept: "application/json",
      "Content-Type": "application/x-www-form-urlencoded",
      "User-Agent": "Nkwasibwe-IRHCF"
    },
    body
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || payload.error || !payload.access_token) {
    const error = new Error("GitHub OAuth token exchange failed.");
    error.code = "GITHUB_OAUTH_EXCHANGE_FAILED";
    throw error;
  }
  return payload;
}

async function fetchGitHubUser({ accessToken, fetchImpl = globalThis.fetch } = {}) {
  if (typeof fetchImpl !== "function") throw new TypeError("A fetch implementation is required.");
  const token = required(accessToken, "GitHub access token");
  const response = await fetchImpl(GITHUB_API + "/user", {
    headers: {
      Accept: "application/vnd.github+json",
      Authorization: "Bearer " + token,
      "X-GitHub-Api-Version": "2022-11-28",
      "User-Agent": "Nkwasibwe-IRHCF"
    }
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !Number.isSafeInteger(Number(payload.id)) || !payload.login) {
    const error = new Error("GitHub account identity could not be verified.");
    error.code = "GITHUB_IDENTITY_VERIFICATION_FAILED";
    throw error;
  }
  return { id: String(payload.id), login: String(payload.login), name: String(payload.name || payload.login) };
}

module.exports = {
  GITHUB_AUTH_ENDPOINT,
  GITHUB_TOKEN_ENDPOINT,
  GITHUB_API,
  createState,
  buildAuthorizationUrl,
  exchangeAuthorizationCode,
  fetchGitHubUser
};
