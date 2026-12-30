"use strict";

function createPostgresProviderQuotaStore(pool) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("PostgreSQL pool is required");
  let schemaPromise;
  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = pool.query(`
        CREATE TABLE IF NOT EXISTS irhcf_provider_quota_state (
          provider TEXT PRIMARY KEY,
          failures INTEGER NOT NULL DEFAULT 0,
          quota_failures INTEGER NOT NULL DEFAULT 0,
          cooldown_until_ms BIGINT NOT NULL DEFAULT 0,
          last_failure_at_ms BIGINT,
          last_success_at_ms BIGINT,
          last_failure_code TEXT,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
        )
      `).catch(error => { schemaPromise = null; throw error; });
    }
    return schemaPromise;
  }
  async function loadAll() {
    await ensureSchema();
    const result = await pool.query(`
      SELECT provider, failures, quota_failures, cooldown_until_ms,
             last_failure_at_ms, last_success_at_ms, last_failure_code
      FROM irhcf_provider_quota_state
    `);
    return (result.rows || []).map(row => ({
      provider: row.provider,
      failures: Number(row.failures) || 0,
      quotaFailures: Number(row.quota_failures) || 0,
      cooldownUntil: Number(row.cooldown_until_ms) || 0,
      lastFailureAt: row.last_failure_at_ms == null ? null : Number(row.last_failure_at_ms),
      lastSuccessAt: row.last_success_at_ms == null ? null : Number(row.last_success_at_ms),
      lastFailureCode: row.last_failure_code || null
    }));
  }
  async function saveState(state) {
    await ensureSchema();
    await pool.query(`
      INSERT INTO irhcf_provider_quota_state
        (provider, failures, quota_failures, cooldown_until_ms,
         last_failure_at_ms, last_success_at_ms, last_failure_code, updated_at)
      VALUES ($1,$2,$3,$4,$5,$6,$7,CURRENT_TIMESTAMP)
      ON CONFLICT (provider) DO UPDATE SET
        failures=EXCLUDED.failures,
        quota_failures=EXCLUDED.quota_failures,
        cooldown_until_ms=EXCLUDED.cooldown_until_ms,
        last_failure_at_ms=EXCLUDED.last_failure_at_ms,
        last_success_at_ms=EXCLUDED.last_success_at_ms,
        last_failure_code=EXCLUDED.last_failure_code,
        updated_at=CURRENT_TIMESTAMP
    `, [state.provider, state.failures, state.quotaFailures, state.cooldownUntil,
      state.lastFailureAt, state.lastSuccessAt, state.lastFailureCode]);
  }
  return Object.freeze({ ensureSchema, loadAll, saveState });
}
module.exports = { createPostgresProviderQuotaStore };
