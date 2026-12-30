"use strict";

const crypto = require("node:crypto");

const AUTH_ENDPOINT = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_ENDPOINT = "https://oauth2.googleapis.com/token";
const JWKS_ENDPOINT = "https://www.googleapis.com/oauth2/v3/certs";
const ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const STATE_MAX_AGE_MS = 10 * 60 * 1000;
const TOKEN_MAX_AGE_SECONDS = 60 * 60;
const FETCH_TIMEOUT_MS = 5000;
let jwksCache = { expiresAt: 0, keys: [] };

function required(env, name) {
  const value = String(env?.[name] || "").trim();
  if (!value) throw Object.assign(new Error(name + " is not configured."), { code: "GOOGLE_OIDC_NOT_CONFIGURED" });
  return value;
}

function stateSecret(env = process.env) {
  const value = required(env, "GOOGLE_OAUTH_STATE_SECRET");
  if (value.length < 32) throw Object.assign(new Error("Google OAuth state secret must contain at least 32 characters."), { code: "GOOGLE_OIDC_STATE_SECRET_WEAK" });
  return value;
}

function signState(payload, secret) {
  const encoded = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const signature = crypto.createHmac("sha256", secret).update(encoded).digest("base64url");
  return encoded + "." + signature;
}

function verifyAuthorizationState(state, secret, { now = Date.now(), maxAgeMs = STATE_MAX_AGE_MS } = {}) {
  if (typeof state !== "string" || state.length > 2048) throw Object.assign(new Error("Google OAuth state is invalid."), { code: "GOOGLE_OIDC_STATE_INVALID" });
  const parts = state.split(".");
  if (parts.length !== 2 || !/^[A-Za-z0-9_-]+$/.test(parts[0]) || !/^[A-Za-z0-9_-]+$/.test(parts[1])) {
    throw Object.assign(new Error("Google OAuth state is invalid."), { code: "GOOGLE_OIDC_STATE_INVALID" });
  }
  const expected = crypto.createHmac("sha256", secret).update(parts[0]).digest();
  const supplied = Buffer.from(parts[1], "base64url");
  if (supplied.length !== expected.length || !crypto.timingSafeEqual(supplied, expected)) {
    throw Object.assign(new Error("Google OAuth state signature is invalid."), { code: "GOOGLE_OIDC_STATE_INVALID" });
  }
  let payload;
  try { payload = JSON.parse(Buffer.from(parts[0], "base64url").toString("utf8")); }
  catch { throw Object.assign(new Error("Google OAuth state payload is invalid."), { code: "GOOGLE_OIDC_STATE_INVALID" }); }
  if (!payload || typeof payload.nonce !== "string" || payload.nonce.length < 32 ||
      !Number.isSafeInteger(payload.iat) || payload.iat > now + 60_000 || now - payload.iat > maxAgeMs) {
    throw Object.assign(new Error("Google OAuth state has expired or is malformed."), { code: "GOOGLE_OIDC_STATE_EXPIRED" });
  }
  return { nonce: payload.nonce, issuedAt: payload.iat };
}

function createAuthorizationRequest({ env = process.env, now = Date.now(), scopes = ["openid", "email", "profile"], redirectUri: redirectUriOverride } = {}) {
  const clientId = required(env, "GOOGLE_SIGNIN_CLIENT_ID");
  const redirectUri = String(redirectUriOverride || required(env, "GOOGLE_SIGNIN_REDIRECT_URI")).trim();
  const secret = stateSecret(env);
  if (!Array.isArray(scopes) || !scopes.includes("openid") || scopes.some(scope => typeof scope !== "string" || !scope.trim())) {
    throw new TypeError("Google OIDC scopes must include openid.");
  }
  let redirect;
  try { redirect = new URL(redirectUri); } catch { throw new Error("Google OAuth redirect URI is invalid."); }
  if (redirect.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(redirect.hostname)) {
    throw new Error("Google OAuth redirect URI must use HTTPS.");
  }
  const nonce = crypto.randomBytes(32).toString("base64url");
  const codeVerifier = crypto.randomBytes(48).toString("base64url");
  const codeChallenge = crypto.createHash("sha256").update(codeVerifier).digest("base64url");
  const state = signState({ nonce, iat: now, jti: crypto.randomUUID() }, secret);
  const url = new URL(AUTH_ENDPOINT);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", [...new Set(scopes)].join(" "));
  url.searchParams.set("state", state);
  url.searchParams.set("nonce", nonce);
  url.searchParams.set("code_challenge", codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("prompt", "select_account");
  return { url: url.toString(), state, nonce, codeVerifier, issuedAt: now };
}

async function requestJson(url, options, fetchImpl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const response = await fetchImpl(url, { ...options, redirect: "error", signal: controller.signal });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error("Google identity provider request failed.");
      error.code = "GOOGLE_OIDC_PROVIDER_ERROR";
      error.status = response.status;
      // Provider diagnostics are restricted to short, non-secret OAuth error fields.
      if (typeof payload.error === "string") error.providerError = payload.error.slice(0, 100);
      if (typeof payload.error_description === "string") {
        error.providerErrorDescription = payload.error_description.replace(/[\u0000-\u001f\u007f]/g, " ").slice(0, 200);
      }
      throw error;
    }
    return payload;
  } catch (error) {
    if (error?.name === "AbortError") throw Object.assign(new Error("Google identity provider request timed out."), { code: "GOOGLE_OIDC_TIMEOUT" });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function exchangeAuthorizationCode({ code, codeVerifier, env = process.env, fetchImpl = globalThis.fetch, redirectUri: redirectUriOverride } = {}) {
  if (typeof code !== "string" || !code || code.length > 4096) throw new TypeError("Google authorization code is required.");
  if (typeof codeVerifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(codeVerifier)) throw new TypeError("A valid PKCE code verifier is required.");
  if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable.");
  const body = new URLSearchParams({
    code,
    client_id: required(env, "GOOGLE_SIGNIN_CLIENT_ID"),
    client_secret: required(env, "GOOGLE_SIGNIN_CLIENT_SECRET"),
    redirect_uri: String(redirectUriOverride || required(env, "GOOGLE_SIGNIN_REDIRECT_URI")).trim(),
    code_verifier: codeVerifier,
    grant_type: "authorization_code"
  });
  const payload = await requestJson(TOKEN_ENDPOINT, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", accept: "application/json" },
    body
  }, fetchImpl);
  if (typeof payload.id_token !== "string" || !payload.id_token) {
    throw Object.assign(new Error("Google did not return an OpenID Connect identity token."), { code: "GOOGLE_OIDC_ID_TOKEN_MISSING" });
  }
  return payload;
}

async function getSigningKey(kid, { fetchImpl = globalThis.fetch, now = Date.now(), forceRefresh = false } = {}) {
  if (typeof fetchImpl !== "function") throw new Error("Fetch is unavailable.");
  if (!forceRefresh && jwksCache.expiresAt > now) {
    const cached = jwksCache.keys.find(key => key.kid === kid && key.kty === "RSA" && key.use === "sig");
    if (cached) return cached;
  }
  const payload = await requestJson(JWKS_ENDPOINT, {
    method: "GET",
    headers: { accept: "application/json" }
  }, fetchImpl);
  if (!Array.isArray(payload.keys) || payload.keys.length < 1 || payload.keys.length > 100) {
    throw Object.assign(new Error("Google signing key set is invalid."), { code: "GOOGLE_OIDC_JWKS_INVALID" });
  }
  jwksCache = { expiresAt: now + 5 * 60 * 1000, keys: payload.keys };
  const key = payload.keys.find(item => item.kid === kid && item.kty === "RSA" && item.use === "sig" && (!item.alg || item.alg === "RS256"));
  if (!key) throw Object.assign(new Error("Google signing key was not found."), { code: "GOOGLE_OIDC_SIGNING_KEY_UNKNOWN" });
  return key;
}

function decodeJwtPart(value) {
  try { return JSON.parse(Buffer.from(value, "base64url").toString("utf8")); }
  catch { throw Object.assign(new Error("Google identity token is malformed."), { code: "GOOGLE_OIDC_TOKEN_INVALID" }); }
}

async function verifyIdToken(idToken, {
  clientId = process.env.GOOGLE_SIGNIN_CLIENT_ID,
  nonce,
  fetchImpl = globalThis.fetch,
  now = Math.floor(Date.now() / 1000)
} = {}) {
  if (typeof idToken !== "string" || idToken.length > 16_384) throw Object.assign(new Error("Google identity token is invalid."), { code: "GOOGLE_OIDC_TOKEN_INVALID" });
  const parts = idToken.split(".");
  if (parts.length !== 3) throw Object.assign(new Error("Google identity token is malformed."), { code: "GOOGLE_OIDC_TOKEN_INVALID" });
  const header = decodeJwtPart(parts[0]);
  const claims = decodeJwtPart(parts[1]);
  if (header.alg !== "RS256" || typeof header.kid !== "string" || header.crit || header.zip) {
    throw Object.assign(new Error("Google identity token uses an unsupported signing algorithm."), { code: "GOOGLE_OIDC_ALGORITHM_INVALID" });
  }
  const key = await getSigningKey(header.kid, { fetchImpl, now: now * 1000 });
  let publicKey;
  try { publicKey = crypto.createPublicKey({ key, format: "jwk" }); }
  catch { throw Object.assign(new Error("Google signing key is invalid."), { code: "GOOGLE_OIDC_JWKS_INVALID" }); }
  const validSignature = crypto.verify("RSA-SHA256", Buffer.from(parts[0] + "." + parts[1]), publicKey, Buffer.from(parts[2], "base64url"));
  if (!validSignature) throw Object.assign(new Error("Google identity token signature is invalid."), { code: "GOOGLE_OIDC_SIGNATURE_INVALID" });
  if (!ISSUERS.has(claims.iss) || typeof clientId !== "string" || !clientId ||
      !(claims.aud === clientId || (Array.isArray(claims.aud) && claims.aud.includes(clientId))) ||
      (claims.azp !== undefined && claims.azp !== clientId) ||
      (Array.isArray(claims.aud) && claims.aud.length > 1 && claims.azp !== clientId)) {
    throw Object.assign(new Error("Google identity token issuer or audience is invalid."), { code: "GOOGLE_OIDC_CLAIMS_INVALID" });
  }
  if (!Number.isFinite(claims.exp) || claims.exp <= now ||
      !Number.isFinite(claims.iat) || claims.iat > now + 60 || now - claims.iat > TOKEN_MAX_AGE_SECONDS ||
      typeof claims.sub !== "string" || !claims.sub || claims.sub.length > 255 ||
      typeof claims.email !== "string" || claims.email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(claims.email) ||
      typeof nonce !== "string" || !nonce || claims.nonce !== nonce ||
      !(claims.email_verified === true || claims.email_verified === "true")) {
    throw Object.assign(new Error("Google identity token claims failed validation."), { code: "GOOGLE_OIDC_CLAIMS_INVALID" });
  }
  return {
    provider: "google",
    subject: claims.sub,
    email: typeof claims.email === "string" ? claims.email.toLowerCase() : null,
    emailVerified: true,
    name: typeof claims.name === "string" ? claims.name.slice(0, 200) : null,
    picture: typeof claims.picture === "string" ? claims.picture.slice(0, 2048) : null
  };
}

function resetJwksCacheForTests() {
  jwksCache = { expiresAt: 0, keys: [] };
}

module.exports = {
  AUTH_ENDPOINT, TOKEN_ENDPOINT, JWKS_ENDPOINT, STATE_MAX_AGE_MS,
  createAuthorizationRequest, verifyAuthorizationState, exchangeAuthorizationCode,
  verifyIdToken, resetJwksCacheForTests
};
