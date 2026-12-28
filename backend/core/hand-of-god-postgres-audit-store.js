"use strict";

const { createHash, randomUUID } = require("node:crypto");

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const EVENT = /^[a-z][a-z0-9_]{1,79}$/;
const MAX_DETAILS_BYTES = 64 * 1024;
const REDACT_KEYS = /password|secret|token|authorization|cookie|credential|api.?key|private.?key/i;

function identifier(value, field) {
  if (typeof value !== "string" || !ID.test(value.trim())) throw new TypeError(field + " must be a valid identifier");
  return value.trim();
}
function stable(value, seen = new Set(), depth = 0) {
  if (depth > 32) throw new RangeError("Audit details exceed maximum nesting depth");
  if (Array.isArray(value)) {
    if (seen.has(value)) throw new TypeError("Audit details must not contain cycles");
    seen.add(value);
    const result = value.map(item => stable(item, seen, depth + 1));
    seen.delete(value);
    return result;
  }
  if (value && typeof value === "object") {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw new TypeError("Audit details must use plain JSON objects");
    if (seen.has(value)) throw new TypeError("Audit details must not contain cycles");
    seen.add(value);
    const result = Object.create(null);
    for (const key of Object.keys(value).sort()) {
      result[key] = REDACT_KEYS.test(key) ? "[REDACTED]" : stable(value[key], seen, depth + 1);
    }
    seen.delete(value);
    return result;
  }
  if (typeof value === "string") return value.length > 8000 ? value.slice(0, 8000) : value;
  if (value === null || ["number", "boolean"].includes(typeof value)) {
    if (typeof value === "number" && !Number.isFinite(value)) throw new TypeError("Audit details contain a non-finite number");
    return value;
  }
  throw new TypeError("Audit details must contain JSON-safe values");
}
function canonical(value) {
  return JSON.stringify(value);
}
function digest(value) {
  return createHash("sha256").update(canonical(value)).digest("hex");
}
function normalizeEvent(input = {}) {
  const planId = identifier(input.planId, "planId");
  const actorId = identifier(input.actorId, "actorId");
  if (typeof input.eventType !== "string" || !EVENT.test(input.eventType)) throw new TypeError("eventType is invalid");
  const occurredAt = input.occurredAt === undefined ? new Date().toISOString() : new Date(input.occurredAt).toISOString();
  const details = stable(input.details === undefined ? {} : input.details);
  if (!details || typeof details !== "object" || Array.isArray(details)) throw new TypeError("details must be an object");
  if (Buffer.byteLength(canonical(details), "utf8") > MAX_DETAILS_BYTES) throw new RangeError("Audit details exceed 64 KiB");
  return { eventId: input.eventId ? identifier(input.eventId, "eventId") : randomUUID(), planId, actorId, eventType: input.eventType, occurredAt, details };
}

/**
 * Append-only PostgreSQL audit store. Each plan has a serialized hash chain.
 * Use a dedicated DB role with INSERT/SELECT only; the trigger is defense in
 * depth, not a substitute for restricting database-owner privileges.
 */
function createPostgresAuditStore(pool) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A PostgreSQL pool with connect() is required");
  let schemaPromise;
  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = (async () => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["hand_of_god_audit_schema_v1"]);
          await client.query(`
            CREATE TABLE IF NOT EXISTS hand_of_god_audit_events (
              event_id TEXT PRIMARY KEY,
              plan_id TEXT NOT NULL,
              sequence BIGINT NOT NULL,
              event_type VARCHAR(80) NOT NULL,
              actor_id TEXT NOT NULL,
              occurred_at TIMESTAMPTZ NOT NULL,
              details JSONB NOT NULL,
              previous_hash CHAR(64) NOT NULL,
              event_hash CHAR(64) NOT NULL,
              created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
              CONSTRAINT hand_of_god_audit_plan_sequence_unique UNIQUE (plan_id, sequence)
            )
          `);
          await client.query("CREATE INDEX IF NOT EXISTS idx_hog_audit_plan_sequence ON hand_of_god_audit_events (plan_id, sequence DESC)");
          await client.query(`
            CREATE OR REPLACE FUNCTION hand_of_god_reject_audit_mutation()
            RETURNS trigger AS $$
            BEGIN
              RAISE EXCEPTION 'HAND OF GOD audit events are append-only';
            END;
            $$ LANGUAGE plpgsql
          `);
          await client.query(`
            DO $$
            BEGIN
              IF NOT EXISTS (
                SELECT 1 FROM pg_trigger
                WHERE tgname = 'trg_hog_audit_immutable'
                  AND tgrelid = 'hand_of_god_audit_events'::regclass
                  AND NOT tgisinternal
              ) THEN
                CREATE TRIGGER trg_hog_audit_immutable
                BEFORE UPDATE OR DELETE ON hand_of_god_audit_events
                FOR EACH ROW EXECUTE FUNCTION hand_of_god_reject_audit_mutation();
              END IF;
            END
            $$;
          `);
          await client.query("COMMIT");
        } catch (error) {
          try { await client.query("ROLLBACK"); } catch {}
          throw error;
        } finally {
          client.release();
        }
      })().catch(error => { schemaPromise = null; throw error; });
    }
    return schemaPromise;
  }

  async function append(input) {
    const event = normalizeEvent(input);
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [event.planId]);
      const previous = await client.query(
        "SELECT sequence, event_hash FROM hand_of_god_audit_events WHERE plan_id=$1 ORDER BY sequence DESC LIMIT 1",
        [event.planId]
      );
      const sequence = previous.rows?.[0] ? Number(previous.rows[0].sequence) + 1 : 1;
      if (!Number.isSafeInteger(sequence)) throw new RangeError("Audit sequence exceeded safe integer range");
      const previousHash = previous.rows?.[0]?.event_hash || "0".repeat(64);
      const hashPayload = { eventId: event.eventId, planId: event.planId, sequence, eventType: event.eventType, actorId: event.actorId, occurredAt: event.occurredAt, details: event.details, previousHash };
      const eventHash = digest(hashPayload);
      const inserted = await client.query(
        `INSERT INTO hand_of_god_audit_events
          (event_id, plan_id, sequence, event_type, actor_id, occurred_at, details, previous_hash, event_hash)
         VALUES ($1,$2,$3,$4,$5,$6,$7::jsonb,$8,$9)
         RETURNING event_id, plan_id, sequence, event_type, actor_id, occurred_at, details, previous_hash, event_hash`,
        [event.eventId, event.planId, sequence, event.eventType, event.actorId, event.occurredAt, JSON.stringify(event.details), previousHash, eventHash]
      );
      if (!inserted.rows?.[0]) throw new Error("Audit event was not persisted");
      await client.query("COMMIT");
      return inserted.rows[0];
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }

  async function getCheckpoint(planIdValue) {
    const planId = identifier(planIdValue, "planId");
    await ensureSchema();
    const result = await pool.query(
      "SELECT sequence, event_hash FROM hand_of_god_audit_events WHERE plan_id=$1 ORDER BY sequence DESC LIMIT 1",
      [planId]
    );
    const row = result.rows?.[0];
    return row
      ? Object.freeze({ sequence: Number(row.sequence), hash: row.event_hash })
      : Object.freeze({ sequence: 0, hash: "0".repeat(64) });
  }

  async function list(planIdValue, options = {}) {
    const planId = identifier(planIdValue, "planId");
    const limit = options.limit === undefined ? 100 : options.limit;
    const afterSequence = options.afterSequence === undefined ? 0 : options.afterSequence;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError("limit must be 1..500");
    if (!Number.isSafeInteger(afterSequence) || afterSequence < 0) throw new RangeError("afterSequence must be a non-negative safe integer");
    await ensureSchema();
    const result = await pool.query(
      `SELECT event_id, plan_id, sequence, event_type, actor_id, occurred_at, details, previous_hash, event_hash
       FROM hand_of_god_audit_events WHERE plan_id=$1 AND sequence>$2
       ORDER BY sequence ASC LIMIT $3`,
      [planId, afterSequence, limit]
    );
    return result.rows || [];
  }

  function verifyChain(events, options = {}) {
    if (!Array.isArray(events)) throw new TypeError("events must be an array");
    const previousSequence = options.previousSequence === undefined ? 0 : options.previousSequence;
    const previousHashValue = options.previousHash === undefined ? "0".repeat(64) : options.previousHash;
    if (!Number.isSafeInteger(previousSequence) || previousSequence < 0 || typeof previousHashValue !== "string" || !/^[a-f0-9]{64}$/.test(previousHashValue)) {
      throw new TypeError("Invalid hash-chain checkpoint");
    }
    let previousHash = previousHashValue, expectedSequence = previousSequence + 1;
    for (const row of events) {
      const sequence = Number(row.sequence);
      if (sequence !== expectedSequence || row.previous_hash !== previousHash) return false;
      const payload = {
        eventId: row.event_id, planId: row.plan_id, sequence, eventType: row.event_type,
        actorId: row.actor_id, occurredAt: new Date(row.occurred_at).toISOString(),
        details: stable(row.details), previousHash
      };
      if (digest(payload) !== row.event_hash) return false;
      previousHash = row.event_hash;
      expectedSequence += 1;
    }
    return true;
  }

  return Object.freeze({ append, list, getCheckpoint, verifyChain });
}

module.exports = { createPostgresAuditStore, normalizeEvent };
