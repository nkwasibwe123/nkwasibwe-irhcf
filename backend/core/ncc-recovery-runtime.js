"use strict";

const { createNativeKeyring } = require("./native-keyring");
const { createNativeRecoveryCodeVault } = require("./native-recovery-code-vault");
const { createNativeOAuthContextCipher } = require("./native-oauth-context-cipher");
const { createNccIdentityProofVerifier } = require("./ncc-identity-proof");
const { createNccGoogleOidcAdapters } = require("./ncc-google-oidc-adapter");
const {
  createNccGoogleIdentityProof,
  createNccRecoveryIdentityVerifier
} = require("./ncc-google-identity-proof");
const { createNccVerifiedDeviceRecovery } = require("./ncc-verified-device-recovery");
const { createNccDeviceRecoveryRouter } = require("../routes/ncc-device-recovery-routes");
const { ensureNccDeviceProofSchema } = require("./ncc-device-proof");

const REQUIRED_ENV = Object.freeze([
  "IRHCF_CREDENTIALS_KEY",
  "GOOGLE_SIGNIN_CLIENT_ID",
  "GOOGLE_SIGNIN_CLIENT_SECRET",
  "GOOGLE_OAUTH_STATE_SECRET",
  "NCC_GOOGLE_RECOVERY_REDIRECT_URI",
  "NCC_GOOGLE_RECOVERY_FRONTEND_ORIGIN"
]);

function missingConfiguration(env) {
  return REQUIRED_ENV.filter(name => typeof env?.[name] !== "string" || !env[name].trim());
}

function createNccRecoveryRuntime({
  pool,
  bcrypt,
  authenticateToken,
  checkRateLimit,
  env = process.env,
  fetchImpl = globalThis.fetch
} = {}) {
  const missing = missingConfiguration(env);
  if (missing.length) {
    return Object.freeze({
      enabled: false,
      missingConfiguration: Object.freeze(missing),
      router: null,
      ensureSchema: async () => false
    });
  }
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("NCC recovery requires the PostgreSQL pool.");
  }
  if (!bcrypt || typeof bcrypt.compare !== "function") {
    throw new TypeError("NCC recovery requires the password verifier.");
  }
  if (typeof authenticateToken !== "function" || typeof checkRateLimit !== "function") {
    throw new TypeError("NCC recovery requires authentication and rate limiting.");
  }
  if (Buffer.byteLength(env.IRHCF_CREDENTIALS_KEY, "utf8") < 32) {
    throw Object.assign(new Error("Native IRHCF root key is too short."), { code: "NCC_RECOVERY_KEY_INVALID" });
  }
  if (env.GOOGLE_OAUTH_STATE_SECRET.length < 32) {
    throw Object.assign(new Error("Google OAuth state secret is too short."), { code: "NCC_RECOVERY_OAUTH_SECRET_INVALID" });
  }

  const keyring = createNativeKeyring({ rootSecret: env.IRHCF_CREDENTIALS_KEY });
  const recoveryCodeVault = createNativeRecoveryCodeVault({ pool, keyring });
  const contextCipher = createNativeOAuthContextCipher({ keyring });
  const passwordVerifier = createNccIdentityProofVerifier({ pool, bcrypt });
  const oidc = createNccGoogleOidcAdapters({ env, fetchImpl });
  const googleProof = createNccGoogleIdentityProof({
    pool,
    encryptPayload: contextCipher.encryptPayload,
    decryptPayload: contextCipher.decryptPayload,
    createAuthorizationRequest: options => oidc.createAuthorizationRequest(options),
    exchangeAuthorizationCode: options => oidc.exchangeAuthorizationCode(options),
    verifyIdToken: (token, options) => oidc.verifyIdToken(token, options),
    redirectUri: oidc.redirectUri
  });
  const identityVerifier = createNccRecoveryIdentityVerifier({ passwordVerifier, googleProof });
  const recovery = createNccVerifiedDeviceRecovery({
    pool,
    recoveryCodeVault,
    verifyIdentityProof: input => identityVerifier.verifyIdentityProof(input)
  });
  const router = createNccDeviceRecoveryRouter({
    recovery,
    recoveryCodeVault,
    googleProof,
    googleRecoveryFrontendOrigin: env.NCC_GOOGLE_RECOVERY_FRONTEND_ORIGIN,
    authenticateToken,
    checkRateLimit
  });

  let initialized = false;
  async function ensureSchema() {
    if (initialized) return true;
    // The caller must run ensureNccCardSchema(pool) first because recovery
    // references ncc_device_bindings. Keep foreign-key dependencies ordered.
    await ensureNccDeviceProofSchema(pool);
    await recoveryCodeVault.ensureSchema();
    await recovery.ensureSchema();
    await googleProof.ensureSchema();
    initialized = true;
    return true;
  }

  return Object.freeze({
    enabled: true,
    missingConfiguration: Object.freeze([]),
    router,
    ensureSchema,
    keyring,
    recoveryCodeVault,
    contextCipher,
    googleProof,
    recovery
  });
}

module.exports = { createNccRecoveryRuntime, REQUIRED_ENV, missingConfiguration };
