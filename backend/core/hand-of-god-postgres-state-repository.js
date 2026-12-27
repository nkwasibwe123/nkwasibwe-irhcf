"use strict";

const crypto = require("node:crypto");
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const TYPES = Object.freeze(["department_runtime","collaboration_runtime","parallel_plan","workforce_registry"]);
const MAX_BYTES = 2 * 1024 * 1024;

function identifier(value, field) {
  if (typeof value !== "string" || !ID.test(value.trim())) throw new TypeError(field + " must be a valid identifier");
  return value.trim();
}
function normalizeSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) throw new TypeError("snapshot must be a plain object");
  const seen = new Set();
  function inspect(value, depth) {
    if (depth > 32) throw new RangeError("snapshot nesting exceeds 32 levels");
    if (value === null || typeof value === "string" || typeof value === "boolean") return;
    if (typeof value === "number") { if (!Number.isFinite(value)) throw new TypeError("snapshot contains a non-finite number"); return; }
    if (typeof value !== "object") throw new TypeError("snapshot contains a non-JSON value");
    if (seen.has(value)) throw new TypeError("snapshot contains a cycle");
    const proto = Object.getPrototypeOf(value);
    if (!Array.isArray(value) && proto !== Object.prototype && proto !== null) throw new TypeError("snapshot must contain only plain objects and arrays");
    seen.add(value);
    for (const key of Object.keys(value)) inspect(value[key], depth + 1);
    seen.delete(value);
  }
  inspect(snapshot, 0);
  // PostgreSQL JSONB may reorder object keys; canonicalize recursively so the
  // digest remains stable across save/load and different JS object insertion orders.
  function canonical(value) {
    if (Array.isArray(value)) return value.map(canonical);
    if (value && typeof value === "object") {
      const result = {};
      for (const key of Object.keys(value).sort()) result[key] = canonical(value[key]);
      return result;
    }
    return value;
  }
  const json = JSON.stringify(canonical(snapshot));
  if (Buffer.byteLength(json, "utf8") > MAX_BYTES) throw new RangeError("snapshot exceeds 2 MiB");
  return { json, hash: crypto.createHash("sha256").update(json).digest("hex") };
}

/**
 * Durable aggregate snapshots with optimistic revisions.
 * Runtime-specific serializers/hydrators remain the caller's responsibility.
 * Never restore snapshots until their schemaVersion and integrity have been checked.
 */
function createPostgresStateRepository(pool, options = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A PostgreSQL pool with connect() is required");
  const schemaVersion = Number.isInteger(options.schemaVersion) && options.schemaVersion > 0 ? options.schemaVersion : 1;
  let schemaPromise;
  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = (async () => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["hand_of_god_state_schema_v1"]);
          await client.query(`
            CREATE TABLE IF NOT EXISTS hand_of_god_state_snapshots (
              aggregate_type TEXT NOT NULL,
              aggregate_id TEXT NOT NULL,
              revision BIGINT NOT NULL CHECK (revision > 0),
              schema_version INTEGER NOT NULL CHECK (schema_version > 0),
              snapshot JSONB NOT NULL,
              snapshot_hash TEXT NOT NULL,
              updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
              updated_by TEXT NOT NULL,
              PRIMARY KEY (aggregate_type, aggregate_id)
            )
          `);
          await client.query("CREATE INDEX IF NOT EXISTS idx_hog_state_updated ON hand_of_god_state_snapshots (updated_at DESC)");
          await client.query(`
            CREATE TABLE IF NOT EXISTS hand_of_god_state_events (
              event_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
              aggregate_type TEXT NOT NULL,
              aggregate_id TEXT NOT NULL,
              revision BIGINT NOT NULL,
              event_type TEXT NOT NULL,
              actor_id TEXT NOT NULL,
              occurred_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
              details JSONB NOT NULL DEFAULT '{}'::jsonb,
              UNIQUE (aggregate_type, aggregate_id, revision)
            )
          `);
          await client.query("COMMIT");
        } catch (error) {
          try { await client.query("ROLLBACK"); } catch {}
          throw error;
        } finally { client.release(); }
      })().catch(error => { schemaPromise = null; throw error; });
    }
    return schemaPromise;
  }
  function validateType(type) {
    if (!TYPES.includes(type)) throw new TypeError("Unsupported HAND OF GOD aggregate type");
    return type;
  }
  async function load(type, aggregateId) {
    validateType(type); identifier(aggregateId, "aggregateId");
    await ensureSchema();
    const result = await pool.query(
      "SELECT aggregate_type,aggregate_id,revision,schema_version,snapshot,snapshot_hash,updated_at,updated_by FROM hand_of_god_state_snapshots WHERE aggregate_type=$1 AND aggregate_id=$2",
      [type,aggregateId]
    );
    const row = result.rows?.[0];
    if (!row) return null;
    const normalized = normalizeSnapshot(row.snapshot);
    if (normalized.hash !== row.snapshot_hash) throw new Error("HAND OF GOD snapshot integrity check failed");
    if (Number(row.schema_version) !== schemaVersion) throw new Error("HAND OF GOD snapshot schema version requires an explicit migration");
    return Object.freeze({ ...row, revision:Number(row.revision), schemaVersion:Number(row.schema_version) });
  }
  async function save(input = {}, authenticatedActorId) {
    const type = validateType(input.aggregateType);
    const aggregateId = identifier(input.aggregateId, "aggregateId");
    const actorId = identifier(authenticatedActorId, "authenticatedActorId");
    if (input.expectedRevision !== undefined && (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0)) {
      throw new RangeError("expectedRevision must be a non-negative integer");
    }
    const expected = input.expectedRevision ?? 0;
    const eventType = identifier(input.eventType || "snapshot_saved", "eventType");
    const details = input.details === undefined ? {} : input.details;
    const normalized = normalizeSnapshot(input.snapshot);
    const detailJson = normalizeSnapshot(details).json;
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [type + ":" + aggregateId]);
      const current = await client.query(
        "SELECT revision FROM hand_of_god_state_snapshots WHERE aggregate_type=$1 AND aggregate_id=$2 FOR UPDATE",
        [type,aggregateId]
      );
      const actual = current.rows?.[0] ? Number(current.rows[0].revision) : 0;
      if (actual !== expected) {
        const error = new Error("HAND OF GOD snapshot revision conflict");
        error.code = "STATE_REVISION_CONFLICT";
        error.expectedRevision = expected;
        error.actualRevision = actual;
        throw error;
      }
      const revision = actual + 1;
      await client.query(
        `INSERT INTO hand_of_god_state_snapshots
         (aggregate_type,aggregate_id,revision,schema_version,snapshot,snapshot_hash,updated_by)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)
         ON CONFLICT (aggregate_type,aggregate_id) DO UPDATE SET
          revision=EXCLUDED.revision,schema_version=EXCLUDED.schema_version,snapshot=EXCLUDED.snapshot,
          snapshot_hash=EXCLUDED.snapshot_hash,updated_at=CURRENT_TIMESTAMP,updated_by=EXCLUDED.updated_by`,
        [type,aggregateId,revision,schemaVersion,normalized.json,normalized.hash,actorId]
      );
      await client.query(
        "INSERT INTO hand_of_god_state_events (aggregate_type,aggregate_id,revision,event_type,actor_id,details) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",
        [type,aggregateId,revision,eventType,actorId,detailJson]
      );
      await client.query("COMMIT");
      return Object.freeze({ aggregateType:type, aggregateId, revision, schemaVersion, snapshotHash:normalized.hash, updatedBy:actorId });
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }
  async function saveMany(inputs, authenticatedActorId) {
    if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 32) {
      throw new TypeError("saveMany requires 1 to 32 aggregate snapshots");
    }
    const actorId = identifier(authenticatedActorId, "authenticatedActorId");
    const prepared = inputs.map((input = {}) => {
      const type = validateType(input.aggregateType);
      const aggregateId = identifier(input.aggregateId, "aggregateId");
      const expectedRevision = input.expectedRevision ?? 0;
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
        throw new RangeError("expectedRevision must be a non-negative integer");
      }
      return {
        type, aggregateId, expectedRevision,
        eventType: identifier(input.eventType || "snapshot_saved", "eventType"),
        normalized: normalizeSnapshot(input.snapshot),
        details: normalizeSnapshot(input.details === undefined ? {} : input.details).json
      };
    });
    const keys = prepared.map(item => item.type + ":" + item.aggregateId);
    if (new Set(keys).size !== keys.length) throw new Error("saveMany cannot contain duplicate aggregate identities");
    // Stable lock ordering prevents two multi-aggregate transactions deadlocking.
    prepared.sort((a,b) => (a.type + ":" + a.aggregateId).localeCompare(b.type + ":" + b.aggregateId));
    await ensureSchema();
    const client = await pool.connect();
    const results = [];
    try {
      await client.query("BEGIN");
      for (const item of prepared) {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [item.type + ":" + item.aggregateId]);
      }
      for (const item of prepared) {
        const current = await client.query(
          "SELECT revision FROM hand_of_god_state_snapshots WHERE aggregate_type=$1 AND aggregate_id=$2 FOR UPDATE",
          [item.type,item.aggregateId]
        );
        const actual = current.rows?.[0] ? Number(current.rows[0].revision) : 0;
        if (actual !== item.expectedRevision) {
          const error = new Error("HAND OF GOD snapshot revision conflict");
          error.code = "STATE_REVISION_CONFLICT";
          error.expectedRevision = item.expectedRevision;
          error.actualRevision = actual;
          error.aggregateType = item.type;
          error.aggregateId = item.aggregateId;
          throw error;
        }
        const revision = actual + 1;
        await client.query(
          `INSERT INTO hand_of_god_state_snapshots
           (aggregate_type,aggregate_id,revision,schema_version,snapshot,snapshot_hash,updated_by)
           VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7)
           ON CONFLICT (aggregate_type,aggregate_id) DO UPDATE SET
            revision=EXCLUDED.revision,schema_version=EXCLUDED.schema_version,snapshot=EXCLUDED.snapshot,
            snapshot_hash=EXCLUDED.snapshot_hash,updated_at=CURRENT_TIMESTAMP,updated_by=EXCLUDED.updated_by`,
          [item.type,item.aggregateId,revision,schemaVersion,item.normalized.json,item.normalized.hash,actorId]
        );
        await client.query(
          "INSERT INTO hand_of_god_state_events (aggregate_type,aggregate_id,revision,event_type,actor_id,details) VALUES ($1,$2,$3,$4,$5,$6::jsonb)",
          [item.type,item.aggregateId,revision,item.eventType,actorId,item.details]
        );
        results.push(Object.freeze({
          aggregateType:item.type,aggregateId:item.aggregateId,revision,schemaVersion,
          snapshotHash:item.normalized.hash,updatedBy:actorId
        }));
      }
      await client.query("COMMIT");
      return Object.freeze(results);
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally {
      client.release();
    }
  }
  async function listAggregates(type, options = {}) {
    validateType(type);
    const limit = options.limit === undefined ? 100 : options.limit;
    if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw new RangeError("limit must be 1 to 500");
    const afterAggregateId = options.afterAggregateId === undefined
      ? null : identifier(options.afterAggregateId, "afterAggregateId");
    await ensureSchema();
    const result = await pool.query(
      `SELECT aggregate_type,aggregate_id,revision,schema_version,snapshot,snapshot_hash,updated_at,updated_by
       FROM hand_of_god_state_snapshots
       WHERE aggregate_type=$1 AND ($2::text IS NULL OR aggregate_id>$2)
       ORDER BY aggregate_id ASC LIMIT $3`,
      [type,afterAggregateId,limit]
    );
    return (result.rows || []).map(row => {
      const normalized = normalizeSnapshot(row.snapshot);
      if (normalized.hash !== row.snapshot_hash) throw new Error("HAND OF GOD snapshot integrity check failed");
      if (Number(row.schema_version) !== schemaVersion) throw new Error("HAND OF GOD snapshot schema version requires an explicit migration");
      return Object.freeze({ ...row, revision:Number(row.revision), schemaVersion:Number(row.schema_version) });
    });
  }
  async function listEvents(type, aggregateId, afterRevision = 0) {
    validateType(type); identifier(aggregateId,"aggregateId");
    if (!Number.isSafeInteger(afterRevision) || afterRevision < 0) throw new RangeError("afterRevision must be non-negative");
    await ensureSchema();
    const result = await pool.query(
      "SELECT event_id,aggregate_type,aggregate_id,revision,event_type,actor_id,occurred_at,details FROM hand_of_god_state_events WHERE aggregate_type=$1 AND aggregate_id=$2 AND revision>$3 ORDER BY revision",
      [type,aggregateId,afterRevision]
    );
    return result.rows || [];
  }
  return Object.freeze({ ensureSchema, load, save, saveMany, listAggregates, listEvents, supportedTypes:TYPES });
}
module.exports = { TYPES, MAX_BYTES, createPostgresStateRepository };
