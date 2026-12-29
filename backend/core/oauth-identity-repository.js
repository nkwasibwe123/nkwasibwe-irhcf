"use strict";

const PROVIDERS = new Set(["google", "facebook", "telegram", "apple", "microsoft"]);
const REAUTH_WINDOW_MS = 5 * 60 * 1000;
const MAX_FUTURE_SKEW_MS = 30 * 1000;

function validateIdentity(provider, subject) {
  if (!PROVIDERS.has(provider)) throw Object.assign(new Error("OAuth provider is unsupported."), { code: "OAUTH_PROVIDER_UNSUPPORTED" });
  if (typeof subject !== "string" || !subject.trim() || subject.length > 512 || /[\u0000-\u001f\u007f]/.test(subject)) {
    throw Object.assign(new Error("Provider subject is invalid."), { code: "OAUTH_SUBJECT_INVALID" });
  }
  return subject.trim();
}

function validateUserId(userId) {
  const id = Number(userId);
  if (!Number.isSafeInteger(id) || id < 1) throw Object.assign(new Error("Authenticated user ID is invalid."), { code: "OAUTH_USER_INVALID" });
  return id;
}

function createOAuthIdentityRepository({ pool, now = () => Date.now() } = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("OAuth identity repository requires a PostgreSQL pool.");

  async function resolveSignIn(provider, subject) {
    const externalSubject = validateIdentity(provider, subject);
    const result = await pool.query(
      `SELECT user_id FROM oauth_provider_identities
       WHERE provider = $1 AND provider_subject = $2 AND revoked_at IS NULL`,
      [provider, externalSubject]
    );
    if (!result.rows?.length) return Object.freeze({ status: "account_link_required" });
    return Object.freeze({ status: "linked", userId: Number(result.rows[0].user_id) });
  }

  async function linkIdentity({ provider, subject, userId, reauthenticatedAt } = {}) {
    const externalSubject = validateIdentity(provider, subject);
    const id = validateUserId(userId);
    const reauthMs = new Date(reauthenticatedAt).getTime();
    const age = now() - reauthMs;
    if (!Number.isFinite(reauthMs) || age > REAUTH_WINDOW_MS || age < -MAX_FUTURE_SKEW_MS) {
      throw Object.assign(new Error("Recent re-authentication is required to link an external account."), { code: "OAUTH_REAUTH_REQUIRED" });
    }

    const client = await pool.connect();
    let inTransaction = false;
    try {
      await client.query("BEGIN");
      inTransaction = true;
      // Serialize linking of the same provider subject across concurrent requests.
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))", [provider, externalSubject]);
      const existing = await client.query(
        `SELECT user_id FROM oauth_provider_identities
         WHERE provider = $1 AND provider_subject = $2 AND revoked_at IS NULL
         FOR UPDATE`,
        [provider, externalSubject]
      );
      if (existing.rows?.length) {
        const existingUserId = Number(existing.rows[0].user_id);
        if (existingUserId !== id) {
          throw Object.assign(new Error("This external account is already linked to another account."), { code: "OAUTH_IDENTITY_ALREADY_LINKED" });
        }
        await client.query("COMMIT");
        inTransaction = false;
        return Object.freeze({ status: "already_linked", userId: id });
      }
      await client.query(
        `INSERT INTO oauth_provider_identities (user_id, provider, provider_subject)
         VALUES ($1, $2, $3)`,
        [id, provider, externalSubject]
      );
      await client.query(
        `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
         VALUES ($1, 'oauth_identity_linked', $2, 'oauth_provider_identity', 'success', 'medium', $3::jsonb)`,
        [id, provider, JSON.stringify({ provider, reauthenticated: true })]
      );
      await client.query("COMMIT");
      inTransaction = false;
      return Object.freeze({ status: "linked", userId: id });
    } catch (error) {
      if (inTransaction) {
        try { await client.query("ROLLBACK"); } catch {}
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function revokeIdentity({ provider, subject, userId, reauthenticatedAt } = {}) {
    const externalSubject = validateIdentity(provider, subject);
    const id = validateUserId(userId);
    const reauthMs = new Date(reauthenticatedAt).getTime();
    const age = now() - reauthMs;
    if (!Number.isFinite(reauthMs) || age > REAUTH_WINDOW_MS || age < -MAX_FUTURE_SKEW_MS) {
      throw Object.assign(new Error("Recent re-authentication is required to unlink an external account."), { code: "OAUTH_REAUTH_REQUIRED" });
    }

    const client = await pool.connect();
    let inTransaction = false;
    try {
      await client.query("BEGIN");
      inTransaction = true;
      const result = await client.query(
        `UPDATE oauth_provider_identities
         SET revoked_at = CURRENT_TIMESTAMP, updated_at = CURRENT_TIMESTAMP
         WHERE user_id = $1 AND provider = $2 AND provider_subject = $3 AND revoked_at IS NULL
         RETURNING user_id`,
        [id, provider, externalSubject]
      );
      if (!result.rows?.length) {
        await client.query("COMMIT");
        inTransaction = false;
        return Object.freeze({ status: "not_linked" });
      }
      await client.query(
        `INSERT INTO audit_events (user_id, action, platform, resource, status, risk, metadata)
         VALUES ($1, 'oauth_identity_unlinked', $2, 'oauth_provider_identity', 'success', 'medium', $3::jsonb)`,
        [id, provider, JSON.stringify({ provider, reauthenticated: true })]
      );
      await client.query("COMMIT");
      inTransaction = false;
      return Object.freeze({ status: "unlinked", userId: id });
    } catch (error) {
      if (inTransaction) {
        try { await client.query("ROLLBACK"); } catch {}
      }
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze({ resolveSignIn, linkIdentity, revokeIdentity });
}

module.exports = { createOAuthIdentityRepository, validateIdentity, REAUTH_WINDOW_MS };
