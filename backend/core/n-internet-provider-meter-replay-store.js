"use strict";

function createNInternetProviderMeterReplayStore(pool) {
  if (!pool || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL-compatible pool with query() is required.");
  }
  let schemaPromise = null;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = pool.query(`
        CREATE TABLE IF NOT EXISTS n_internet_provider_meter_claims (
          provider_id VARCHAR(64) NOT NULL,
          source_id VARCHAR(128) NOT NULL,
          sequence BIGINT NOT NULL CHECK (sequence > 0),
          captured_at TIMESTAMPTZ NOT NULL,
          claimed_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (provider_id, source_id, sequence)
        )
      `).catch(error => {
        schemaPromise = null;
        throw error;
      });
    }
    await schemaPromise;
  }

  async function claimSnapshot({ providerId, sourceId, sequence, capturedAt } = {}) {
    if (typeof providerId !== "string" || !/^[a-z0-9][a-z0-9._-]{1,63}$/.test(providerId) ||
        typeof sourceId !== "string" || !/^[A-Za-z0-9._:-]{1,128}$/.test(sourceId) ||
        !Number.isSafeInteger(sequence) || sequence < 1 ||
        typeof capturedAt !== "string" || !Number.isFinite(Date.parse(capturedAt))) {
      throw new TypeError("Provider meter replay claim is invalid.");
    }
    await ensureSchema();
    const result = await pool.query(`
      INSERT INTO n_internet_provider_meter_claims
        (provider_id, source_id, sequence, captured_at)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (provider_id, source_id, sequence) DO NOTHING
      RETURNING provider_id
    `, [providerId, sourceId, sequence, capturedAt]);
    return Array.isArray(result?.rows) && result.rows.length === 1;
  }

  return Object.freeze({ ensureSchema, claimSnapshot });
}

module.exports = { createNInternetProviderMeterReplayStore };
