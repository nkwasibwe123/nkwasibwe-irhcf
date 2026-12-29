"use strict";

const crypto = require("node:crypto");

function hashOAuthState(state) {
  if (typeof state !== "string" || state.length < 32 || state.length > 2048) {
    throw Object.assign(new Error("OAuth state is invalid."), { code: "OAUTH_STATE_INVALID" });
  }
  return crypto.createHash("sha256").update(state, "utf8").digest("hex");
}

function createOAuthStateClaimer({ pool } = {}) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("OAuth state claiming requires a PostgreSQL query interface.");
  }

  async function claim(state) {
    const stateHash = hashOAuthState(state);
    // The conditional UPDATE is the one-time claim. PostgreSQL serializes
    // competing updates, so only one callback can receive the stored row.
    const result = await pool.query(
      `UPDATE oauth_states
       SET consumed_at = CURRENT_TIMESTAMP
       WHERE state_hash = $1
         AND consumed_at IS NULL
         AND expires_at > CURRENT_TIMESTAMP
       RETURNING user_id, platform, scopes, redirect_uri, expires_at`,
      [stateHash]
    );
    return result.rows?.[0] || null;
  }

  return Object.freeze({ claim });
}

module.exports = { createOAuthStateClaimer, hashOAuthState };
