"use strict";

function createNInternetGatewayMeterStore(pool) {
  if (!pool || typeof pool.query !== "function") throw new TypeError("A PostgreSQL-compatible pool with query() is required.");
  let schemaPromise = null;
  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = pool.query(`
        CREATE TABLE IF NOT EXISTS n_internet_gateway_meter_reconciliations (
          gateway_id VARCHAR(128) NOT NULL,
          provider_id VARCHAR(64) NOT NULL,
          session_id VARCHAR(128) NOT NULL,
          provider_sequence BIGINT NOT NULL CHECK (provider_sequence > 0),
          gateway_sequence BIGINT NOT NULL CHECK (gateway_sequence > 0),
          captured_at TIMESTAMPTZ NOT NULL,
          gateway_captured_at TIMESTAMPTZ NOT NULL,
          gateway_rx_bytes BIGINT NOT NULL CHECK (gateway_rx_bytes >= 0),
          gateway_tx_bytes BIGINT NOT NULL CHECK (gateway_tx_bytes >= 0),
          provider_consumed_bytes BIGINT NOT NULL CHECK (provider_consumed_bytes >= 0),
          reconciled_bytes BIGINT NOT NULL CHECK (reconciled_bytes >= 0),
          recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (gateway_id, provider_id, session_id, provider_sequence),
          CHECK (gateway_rx_bytes + gateway_tx_bytes = provider_consumed_bytes),
          CHECK (reconciled_bytes = provider_consumed_bytes)
        )
      `).catch(error => { schemaPromise = null; throw error; });
    }
    await schemaPromise;
  }
  async function persistReconciliation(record) {
    if (!record || record.reconciled !== true || !Number.isSafeInteger(record.gatewayTotalBytes) ||
        record.gatewayTotalBytes !== record.providerConsumedBytes) {
      throw new TypeError("Only exactly reconciled gateway/provider records may be persisted.");
    }
    await ensureSchema();
    const result = await pool.query(`
      INSERT INTO n_internet_gateway_meter_reconciliations
        (gateway_id, provider_id, session_id, provider_sequence, gateway_sequence,
         captured_at, gateway_captured_at, gateway_rx_bytes, gateway_tx_bytes,
         provider_consumed_bytes, reconciled_bytes)
      VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)
      ON CONFLICT (gateway_id, provider_id, session_id, provider_sequence) DO NOTHING
      RETURNING gateway_id
    `, [record.gatewayId, record.providerId, record.sessionId, record.providerSequence,
      record.gatewaySequence, record.capturedAt, record.gatewayCapturedAt, record.gatewayRxBytes,
      record.gatewayTxBytes, record.providerConsumedBytes, record.gatewayTotalBytes]);
    return Array.isArray(result?.rows) && result.rows.length === 1;
  }
  return Object.freeze({ ensureSchema, persistReconciliation });
}
module.exports = { createNInternetGatewayMeterStore };
