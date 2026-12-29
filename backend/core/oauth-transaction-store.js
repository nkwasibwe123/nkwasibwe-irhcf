"use strict";

const crypto = require("node:crypto");

const PROVIDERS = new Set(["google", "facebook", "telegram", "apple", "microsoft"]);
const INTENTS = new Set(["sign_in", "link_account"]);
const DEFAULT_TTL_MS = 10 * 60 * 1000;
const MAX_TTL_MS = 10 * 60 * 1000;

function digestState(state) {
  if (typeof state !== "string" || state.length < 32 || state.length > 2048) {
    throw Object.assign(new Error("OAuth state is invalid."), { code: "OAUTH_STATE_INVALID" });
  }
  return crypto.createHash("sha256").update(state, "utf8").digest("hex");
}

function validateRedirectUri(value) {
  let url;
  try { url = new URL(String(value || "")); }
  catch { throw Object.assign(new Error("OAuth redirect URI is invalid."), { code: "OAUTH_REDIRECT_INVALID" }); }
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw Object.assign(new Error("OAuth redirect URI must use HTTPS."), { code: "OAUTH_REDIRECT_INVALID" });
  }
  return url.toString();
}

function validateProvider(provider) {
  if (!PROVIDERS.has(provider)) {
    throw Object.assign(new Error("OAuth provider is unsupported."), { code: "OAUTH_PROVIDER_UNSUPPORTED" });
  }
}

function validateIntent(intent) {
  if (!INTENTS.has(intent)) {
    throw Object.assign(new Error("OAuth intent is unsupported."), { code: "OAUTH_INTENT_UNSUPPORTED" });
  }
}

function createOAuthTransactionStore({ pool, encryptPayload, decryptPayload, now = () => Date.now() } = {}) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("OAuth transaction storage requires PostgreSQL.");
  if (typeof encryptPayload !== "function" || typeof decryptPayload !== "function") {
    throw new TypeError("OAuth transaction storage requires authenticated encryption adapters.");
  }

  async function ensureSchema() {
    await pool.query(`
      CREATE TABLE IF NOT EXISTS oauth_login_transactions (
        id BIGSERIAL PRIMARY KEY,
        provider TEXT NOT NULL CHECK (provider IN ('google','facebook','telegram','apple','microsoft')),
        intent TEXT NOT NULL CHECK (intent IN ('sign_in','link_account')),
        user_id INTEGER REFERENCES users(id) ON DELETE CASCADE,
        state_hash CHAR(64) NOT NULL UNIQUE,
        protected_context TEXT NOT NULL,
        redirect_uri TEXT NOT NULL,
        expires_at TIMESTAMPTZ NOT NULL,
        consumed_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
        CHECK ((intent = 'sign_in' AND user_id IS NULL) OR (intent = 'link_account' AND user_id IS NOT NULL))
      );
      CREATE INDEX IF NOT EXISTS idx_oauth_login_transactions_expiry
        ON oauth_login_transactions (expires_at) WHERE consumed_at IS NULL;
      CREATE INDEX IF NOT EXISTS idx_oauth_login_transactions_user
        ON oauth_login_transactions (user_id, created_at DESC) WHERE user_id IS NOT NULL;
    `);
  }

  async function create({
    provider, intent = "sign_in", userId = null, state, nonce, codeVerifier,
    redirectUri, ttlMs = DEFAULT_TTL_MS
  } = {}) {
    validateProvider(provider);
    validateIntent(intent);
    if (intent === "sign_in" && userId !== null) throw new TypeError("Sign-in transactions cannot be bound to an existing user.");
    if (intent === "link_account" && (!Number.isSafeInteger(Number(userId)) || Number(userId) < 1)) {
      throw new TypeError("Account-link transactions require the authenticated user ID.");
    }
    if (typeof nonce !== "string" || nonce.length < 32 || nonce.length > 256) throw new TypeError("OAuth nonce is invalid.");
    if (typeof codeVerifier !== "string" || !/^[A-Za-z0-9_-]{43,128}$/.test(codeVerifier)) {
      throw new TypeError("OAuth PKCE verifier is invalid.");
    }
    const safeRedirect = validateRedirectUri(redirectUri);
    const ttl = Math.max(30_000, Math.min(MAX_TTL_MS, Number(ttlMs) || DEFAULT_TTL_MS));
    const expiresAt = new Date(now() + ttl);
    const protectedContext = await encryptPayload({ nonce, codeVerifier });
    if (typeof protectedContext !== "string" || !protectedContext || protectedContext.length > 16_384) {
      throw new Error("OAuth transaction context encryption failed.");
    }
    await pool.query(
      `INSERT INTO oauth_login_transactions
        (provider,intent,user_id,state_hash,protected_context,redirect_uri,expires_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7)`,
      [provider, intent, userId === null ? null : Number(userId), digestState(state), protectedContext, safeRedirect, expiresAt]
    );
    return { expiresAt: expiresAt.toISOString() };
  }

  async function consume({ provider, intent = "sign_in", state } = {}) {
    validateProvider(provider);
    validateIntent(intent);
    const stateHash = digestState(state);
    // A single conditional UPDATE is the atomic one-time claim. Concurrent
    // callbacks cannot both receive the same transaction row.
    const result = await pool.query(
      `UPDATE oauth_login_transactions
       SET consumed_at = CURRENT_TIMESTAMP
       WHERE state_hash = $1 AND provider = $2 AND intent = $3
         AND consumed_at IS NULL AND expires_at > CURRENT_TIMESTAMP
       RETURNING provider,intent,user_id,protected_context,redirect_uri,expires_at`,
      [stateHash, provider, intent]
    );
    const row = result.rows?.[0];
    if (!row) throw Object.assign(new Error("OAuth transaction is invalid, expired, or already used."), { code: "OAUTH_TRANSACTION_UNAVAILABLE" });
    let context;
    try { context = await decryptPayload(row.protected_context); }
    catch { throw Object.assign(new Error("OAuth transaction context could not be decrypted."), { code: "OAUTH_CONTEXT_INVALID" }); }
    if (!context || typeof context.nonce !== "string" || typeof context.codeVerifier !== "string" ||
        !/^[A-Za-z0-9_-]{43,128}$/.test(context.codeVerifier)) {
      throw Object.assign(new Error("OAuth transaction context is malformed."), { code: "OAUTH_CONTEXT_INVALID" });
    }
    return {
      provider: row.provider,
      intent: row.intent,
      userId: row.user_id === null ? null : Number(row.user_id),
      nonce: context.nonce,
      codeVerifier: context.codeVerifier,
      redirectUri: row.redirect_uri,
      expiresAt: new Date(row.expires_at).toISOString()
    };
  }

  async function pruneExpired() {
    const result = await pool.query(
      `DELETE FROM oauth_login_transactions
       WHERE (expires_at <= CURRENT_TIMESTAMP OR consumed_at IS NOT NULL)
         AND created_at < CURRENT_TIMESTAMP - INTERVAL '24 hours'`
    );
    return Number(result.rowCount || 0);
  }

  return Object.freeze({ ensureSchema, create, consume, pruneExpired });
}

module.exports = { createOAuthTransactionStore, digestState, validateRedirectUri };
