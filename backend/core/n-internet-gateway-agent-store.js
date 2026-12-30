"use strict";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const MAX_BYTES = Number.MAX_SAFE_INTEGER;

function createNInternetGatewayAgentStore(pool, options = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL pool with query() and connect() is required.");
  }
  const now = typeof options.now === "function" ? options.now : () => Date.now();
  const maxAgeMs = Number.isSafeInteger(options.maxAgeMs) ? options.maxAgeMs : 5 * 60 * 1000;
  if (maxAgeMs < 1000 || maxAgeMs > 15 * 60 * 1000) throw new TypeError("maxAgeMs must be between 1 and 15 minutes.");
  let schemaPromise = null;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = pool.query(`
        CREATE TABLE IF NOT EXISTS n_internet_gateway_agent_meters (
          gateway_id UUID NOT NULL,
          session_id VARCHAR(128) NOT NULL,
          sequence BIGINT NOT NULL CHECK (sequence > 0),
          captured_at TIMESTAMPTZ NOT NULL,
          rx_bytes BIGINT NOT NULL CHECK (rx_bytes >= 0),
          tx_bytes BIGINT NOT NULL CHECK (tx_bytes >= 0),
          recorded_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (gateway_id, session_id, sequence)
        )
      `).catch(error => { schemaPromise = null; throw error; });
    }
    await schemaPromise;
  }

  async function record(input = {}) {
    const gatewayId = String(input.gatewayId || "").trim();
    const sessionId = String(input.sessionId || "").trim();
    const capturedAt = input.capturedAt;
    const current = now();
    const capturedMs = typeof capturedAt === "string" ? Date.parse(capturedAt) : NaN;
    if (!UUID.test(gatewayId) || !SAFE_ID.test(sessionId) ||
        !Number.isSafeInteger(input.sequence) || input.sequence < 1 ||
        !Number.isSafeInteger(input.rxBytes) || input.rxBytes < 0 || input.rxBytes > MAX_BYTES ||
        !Number.isSafeInteger(input.txBytes) || input.txBytes < 0 || input.txBytes > MAX_BYTES ||
        !Number.isSafeInteger(input.rxBytes + input.txBytes) ||
        !Number.isSafeInteger(current) || !Number.isFinite(capturedMs) ||
        capturedMs > current || current - capturedMs > maxAgeMs) {
      throw new TypeError("Gateway meter fields are invalid, stale, future-dated, or exceed safe byte limits.");
    }
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`n-internet-gateway-meter:${gatewayId}:${sessionId}`]);
      const latest = await client.query(
        "SELECT MAX(sequence)::bigint AS sequence FROM n_internet_gateway_agent_meters WHERE gateway_id=$1 AND session_id=$2",
        [gatewayId, sessionId]
      );
      const previous = latest.rows?.[0]?.sequence == null ? 0 : Number(latest.rows[0].sequence);
      if (!Number.isSafeInteger(previous) || input.sequence <= previous) {
        const error = new Error("Gateway meter sequence must strictly increase for each session.");
        error.code = "N_INTERNET_GATEWAY_METER_REPLAY";
        throw error;
      }
      const inserted = await client.query(
        "INSERT INTO n_internet_gateway_agent_meters(gateway_id,session_id,sequence,captured_at,rx_bytes,tx_bytes) VALUES($1,$2,$3,$4,$5,$6) RETURNING gateway_id,session_id,sequence,captured_at,rx_bytes,tx_bytes,recorded_at",
        [gatewayId, sessionId, input.sequence, new Date(capturedMs).toISOString(), input.rxBytes, input.txBytes]
      );
      await client.query("COMMIT");
      const row = inserted.rows?.[0];
      if (!row) throw new Error("Gateway meter record was not returned after insert.");
      return Object.freeze({
        gatewayId: row.gateway_id, sessionId: row.session_id, sequence: Number(row.sequence),
        capturedAt: row.captured_at, rxBytes: Number(row.rx_bytes), txBytes: Number(row.tx_bytes),
        totalBytes: input.rxBytes + input.txBytes, recordedAt: row.recorded_at,
        providerReconciled: false
      });
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze({ ensureSchema, record });
}

module.exports = { createNInternetGatewayAgentStore };
