"use strict";

const crypto = require("node:crypto");

function stateDigest(value) {
  if (typeof value !== "string" || value.length < 32 || value.length > 4096) {
    throw Object.assign(new Error("OAuth state is invalid."), { code: "NCC_OAUTH_STATE_INVALID" });
  }
  return crypto.createHash("sha256").update(value, "utf8").digest("hex");
}

function createNccGoogleIdentityProof({
  pool, encryptPayload, decryptPayload, createAuthorizationRequest,
  exchangeAuthorizationCode, verifyIdToken, redirectUri, now = () => Date.now()
} = {}) {
  if (!pool?.query || typeof encryptPayload !== "function" || typeof decryptPayload !== "function" ||
      typeof createAuthorizationRequest !== "function" || typeof exchangeAuthorizationCode !== "function" ||
      typeof verifyIdToken !== "function") {
    throw new TypeError("NCC Google identity proof requires database, encryption, and OIDC adapters.");
  }
  let callbackUrl;
  try { callbackUrl = new URL(String(redirectUri || "")); }
  catch { throw new TypeError("A valid Google recovery callback URL is required."); }
  if (callbackUrl.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(callbackUrl.hostname)) {
    throw new TypeError("Google recovery callback must use HTTPS.");
  }

  async function ensureSchema() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS ncc_google_reauth_transactions (
        id UUID PRIMARY KEY,
        user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        recovery_request_id UUID NOT NULL REFERENCES ncc_device_recovery_requests(id) ON DELETE CASCADE,
        state_hash CHAR(64) NOT NULL UNIQUE,
        protected_context TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
      );
      CREATE INDEX IF NOT EXISTS idx_ncc_google_reauth_expiry
        ON ncc_google_reauth_transactions(expires_at) WHERE consumed_at IS NULL;
    `);
  }

  async function begin({ userId, recoveryRequestId } = {}) {
    const uid = Number(userId);
    if (!Number.isSafeInteger(uid) || uid < 1 || typeof recoveryRequestId !== "string") {
      throw Object.assign(new Error("Recovery identity request is invalid."), { code: "NCC_OAUTH_REQUEST_INVALID" });
    }
    const pending = await pool.query(
      `SELECT id FROM ncc_device_recovery_requests
       WHERE id=$1 AND user_id=$2 AND completed_at IS NULL AND cancelled_at IS NULL
         AND expires_at>CURRENT_TIMESTAMP`,
      [recoveryRequestId, uid]
    );
    if (!pending.rows?.length) throw Object.assign(new Error("Recovery request is unavailable."), { code: "NCC_OAUTH_REQUEST_INVALID" });

    const request = createAuthorizationRequest({ scopes: ["openid", "email", "profile"], prompt: "select_account" });
    const transactionId = crypto.randomUUID();
    const protectedContext = await encryptPayload({
      nonce: request.nonce,
      codeVerifier: request.codeVerifier,
      redirectUri: callbackUrl.toString()
    });
    if (typeof protectedContext !== "string" || !protectedContext || protectedContext.length > 16384) {
      throw new Error("OAuth recovery context encryption failed.");
    }
    await pool.query(
      `INSERT INTO ncc_google_reauth_transactions
       (id,user_id,recovery_request_id,state_hash,protected_context,expires_at)
       VALUES($1,$2,$3,$4,$5,$6)`,
      [transactionId, uid, recoveryRequestId, stateDigest(request.state), protectedContext,
        new Date(now() + 10 * 60 * 1000)]
    );
    return Object.freeze({ authorizationUrl: request.url, transactionId, expiresInSeconds: 600 });
  }

  async function complete({ userId, transactionId, state, code } = {}) {
    const uid = Number(userId);
    if (!Number.isSafeInteger(uid) || uid < 1 || typeof transactionId !== "string" ||
        typeof code !== "string" || !code || code.length > 4096) {
      throw Object.assign(new Error("OAuth recovery callback is invalid."), { code: "NCC_OAUTH_CALLBACK_INVALID" });
    }
    const claimed = await pool.query(
      `UPDATE ncc_google_reauth_transactions
       SET consumed_at=CURRENT_TIMESTAMP
       WHERE id=$1 AND user_id=$2 AND state_hash=$3
         AND consumed_at IS NULL AND expires_at>CURRENT_TIMESTAMP
       RETURNING recovery_request_id,protected_context`,
      [transactionId, uid, stateDigest(state)]
    );
    const row = claimed.rows?.[0];
    if (!row) throw Object.assign(new Error("OAuth recovery transaction is invalid or already used."), { code: "NCC_OAUTH_TRANSACTION_UNAVAILABLE" });
    const context = await decryptPayload(row.protected_context);
    if (!context || typeof context.nonce !== "string" ||
        typeof context.codeVerifier !== "string" || typeof context.redirectUri !== "string" ||
        context.redirectUri !== callbackUrl.toString()) {
      throw Object.assign(new Error("OAuth recovery context is invalid."), { code: "NCC_OAUTH_CONTEXT_INVALID" });
    }
    const tokens = await exchangeAuthorizationCode({
      code, codeVerifier: context.codeVerifier, redirectUri: context.redirectUri
    });
    const identity = await verifyIdToken(tokens.id_token, { nonce: context.nonce });
    if (!identity || identity.provider !== "google" || typeof identity.subject !== "string" ||
        !identity.subject || identity.emailVerified !== true) {
      throw Object.assign(new Error("Google identity is invalid."), { code: "NCC_OAUTH_IDENTITY_INVALID" });
    }
    const linked = await pool.query(
      `SELECT 1 FROM oauth_provider_identities
       WHERE user_id=$1 AND provider='google' AND provider_subject=$2 AND revoked_at IS NULL
       LIMIT 1`,
      [uid, identity.subject]
    );
    if (!linked.rows?.length) {
      throw Object.assign(new Error("Google identity is not linked to this IRHCF account."), { code: "NCC_OAUTH_IDENTITY_NOT_LINKED" });
    }
    const pending = await pool.query(
      `SELECT 1 FROM ncc_device_recovery_requests
       WHERE id=$1 AND user_id=$2 AND completed_at IS NULL AND cancelled_at IS NULL
         AND expires_at>CURRENT_TIMESTAMP`,
      [row.recovery_request_id, uid]
    );
    if (!pending.rows?.length) throw Object.assign(new Error("Recovery request is no longer active."), { code: "NCC_OAUTH_REQUEST_INVALID" });
    return Object.freeze({
      method: "google",
      verified: true,
      recoveryRequestId: row.recovery_request_id,
      proof: Object.freeze({ provider: "google", subject: identity.subject })
    });
  }

  return Object.freeze({ ensureSchema, begin, complete });
}

function createNccRecoveryIdentityVerifier({ passwordVerifier, googleProof } = {}) {
  if (!passwordVerifier || typeof passwordVerifier.verifyIdentityProof !== "function" ||
      !googleProof || typeof googleProof.complete !== "function") {
    throw new TypeError("Password and Google proof verifiers are required.");
  }
  async function verifyIdentityProof({ userId, recoveryRequestId, proof } = {}) {
    if (!proof || typeof proof !== "object" || Array.isArray(proof)) return false;
    if (proof.method === "password") {
      return passwordVerifier.verifyIdentityProof({ userId, proof });
    }
    if (proof.method !== "google" || typeof proof.transactionId !== "string" ||
        typeof proof.state !== "string" || typeof proof.code !== "string") return false;
    try {
      const verified = await googleProof.complete({
        userId, transactionId: proof.transactionId, state: proof.state, code: proof.code
      });
      return verified?.verified === true &&
        verified.recoveryRequestId === recoveryRequestId;
    } catch {
      return false;
    }
  }
  return Object.freeze({ verifyIdentityProof });
}

module.exports = {
  createNccGoogleIdentityProof, createNccRecoveryIdentityVerifier, stateDigest
};
