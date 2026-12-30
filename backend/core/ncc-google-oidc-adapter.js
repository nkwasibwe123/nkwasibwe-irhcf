"use strict";

const googleOidc = require("../integrations/google-oidc");

function createNccGoogleOidcAdapters({ env = process.env, fetchImpl = globalThis.fetch, redirectUri } = {}) {
  const configuredRedirect = String(env.NCC_GOOGLE_RECOVERY_REDIRECT_URI || "").trim();
  const callback = String(redirectUri || configuredRedirect).trim();
  if (!configuredRedirect || !callback || callback !== configuredRedirect) {
    throw Object.assign(new Error("NCC recovery callback must exactly match GOOGLE_SIGNIN_REDIRECT_URI."), {
      code: "NCC_GOOGLE_REDIRECT_MISMATCH"
    });
  }
  let parsed;
  try { parsed = new URL(callback); } catch {
    throw Object.assign(new Error("NCC recovery callback URL is invalid."), { code: "NCC_GOOGLE_REDIRECT_INVALID" });
  }
  if (parsed.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(parsed.hostname)) {
    throw Object.assign(new Error("NCC recovery callback must use HTTPS."), { code: "NCC_GOOGLE_REDIRECT_INVALID" });
  }

  return Object.freeze({
    redirectUri: callback,
    createAuthorizationRequest(options = {}) {
      return googleOidc.createAuthorizationRequest({ env, ...options, redirectUri: callback });
    },
    async exchangeAuthorizationCode({ code, codeVerifier, redirectUri: requestedRedirect } = {}) {
      if (requestedRedirect !== callback) {
        throw Object.assign(new Error("NCC recovery callback mismatch."), { code: "NCC_GOOGLE_REDIRECT_MISMATCH" });
      }
      return googleOidc.exchangeAuthorizationCode({ code, codeVerifier, env, fetchImpl, redirectUri: callback });
    },
    verifyIdToken(idToken, options = {}) {
      return googleOidc.verifyIdToken(idToken, {
        ...options,
        clientId: env.GOOGLE_SIGNIN_CLIENT_ID,
        fetchImpl
      });
    }
  });
}

module.exports = { createNccGoogleOidcAdapters };
