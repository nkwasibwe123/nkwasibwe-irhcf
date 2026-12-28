"use strict";

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const USER_ID = /^[1-9][0-9]{0,9}$/;

function validId(value, field) {
  if (typeof value !== "string" || !ID.test(value.trim())) {
    throw new TypeError(field + " must be a valid identifier");
  }
  return value.trim();
}

/**
 * Durable mapping between an authenticated IRHCF user and one logical HAND OF GOD
 * agent. JWT authentication remains the identity proof; this mapping only grants
 * the mapped agent's task-scoped workflow permissions. It never grants shell,
 * network, provider, or external-system access.
 */
function createPostgresAgentIdentityRepository(pool, options = {}) {
  if (!pool || typeof pool.connect !== "function" || typeof pool.query !== "function") {
    throw new TypeError("A PostgreSQL pool is required");
  }
  const ownerId = String(options.ownerId || "");
  if (!USER_ID.test(ownerId)) throw new TypeError("ownerId must be a positive IRHCF user ID");
  const now = typeof options.now === "function" ? options.now : () => new Date();
  const maxDurationMs = Number.isSafeInteger(options.maxDurationMs)
    ? options.maxDurationMs : 30 * 86400000;
  let schemaPromise = null;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = (async () => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["hand_of_god_agent_identity_schema_v1"]);
          await client.query(`
            CREATE TABLE IF NOT EXISTS hand_of_god_agent_identities (
              mapping_id TEXT PRIMARY KEY,
              principal_id INTEGER NOT NULL REFERENCES users(id),
              agent_id TEXT NOT NULL,
              bound_by INTEGER NOT NULL REFERENCES users(id),
              created_at TIMESTAMPTZ NOT NULL,
              expires_at TIMESTAMPTZ NOT NULL,
              revoked_at TIMESTAMPTZ,
              revoked_by INTEGER REFERENCES users(id),
              revoked_reason TEXT
            )
          `);
          await client.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_hog_agent_identity_active_principal ON hand_of_god_agent_identities(principal_id) WHERE revoked_at IS NULL");
          await client.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_hog_agent_identity_active_agent ON hand_of_god_agent_identities(agent_id) WHERE revoked_at IS NULL");
          await client.query(`
            CREATE TABLE IF NOT EXISTS hand_of_god_agent_identity_events (
              event_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
              mapping_id TEXT NOT NULL,
              actor_id INTEGER NOT NULL,
              event_type TEXT NOT NULL,
              occurred_at TIMESTAMPTZ NOT NULL,
              details JSONB NOT NULL DEFAULT '{}'::jsonb
            )
          `);
          await client.query("CREATE INDEX IF NOT EXISTS idx_hog_agent_identity_events_mapping ON hand_of_god_agent_identity_events(mapping_id,event_id)");
          await client.query("COMMIT");
        } catch (error) {
          try { await client.query("ROLLBACK"); } catch {}
          throw error;
        } finally { client.release(); }
      })().catch(error => { schemaPromise = null; throw error; });
    }
    return schemaPromise;
  }

  async function bind(input = {}, authenticatedActorId) {
    const actorId = String(authenticatedActorId || "");
    if (!USER_ID.test(actorId)) throw new TypeError("authenticatedActorId must be a positive IRHCF user ID");
    if (actorId !== ownerId) throw new Error("Only the authenticated owner may bind worker identities");
    const mappingId = validId(input.mappingId, "mappingId");
    const principalId = String(input.principalId || "");
    if (!USER_ID.test(principalId)) throw new TypeError("principalId must be a positive IRHCF user ID");
    const agentId = validId(input.agentId, "agentId");
    if (principalId === ownerId) throw new Error("The platform owner account cannot be bound as a worker agent");
    const createdAt = now();
    const expiresAt = new Date(input.expiresAt);
    const duration = expiresAt.getTime() - createdAt.getTime();
    if (!Number.isFinite(duration) || duration <= 0 || duration > maxDurationMs) {
      throw new RangeError("Worker identity expiry must be in the future and within 30 days");
    }
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const principal = await client.query("SELECT id FROM users WHERE id=$1 LIMIT 1", [principalId]);
      if (!principal.rows?.length) throw new Error("Worker principal does not exist");
      const lockKeys = ["principal:" + principalId, "agent:" + agentId].sort();
      for (const lockKey of lockKeys) {
        await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["hand_of_god_agent_identity:" + lockKey]);
      }
      const prior = await client.query(
        "SELECT mapping_id FROM hand_of_god_agent_identities WHERE revoked_at IS NULL AND (principal_id=$1 OR agent_id=$2) FOR UPDATE",
        [principalId, agentId]
      );
      for (const row of prior.rows || []) {
        await client.query(
          "UPDATE hand_of_god_agent_identities SET revoked_at=$2,revoked_by=$3,revoked_reason=$4 WHERE mapping_id=$1 AND revoked_at IS NULL",
          [row.mapping_id, createdAt.toISOString(), ownerId, "Superseded by owner rebinding"]
        );
        await client.query(
          "INSERT INTO hand_of_god_agent_identity_events(mapping_id,actor_id,event_type,occurred_at,details) VALUES($1,$2,$3,$4,$5::jsonb)",
          [row.mapping_id, ownerId, "identity_superseded", createdAt.toISOString(), JSON.stringify({ replacementMappingId:mappingId })]
        );
      }
      const inserted = await client.query(
        `INSERT INTO hand_of_god_agent_identities(mapping_id,principal_id,agent_id,bound_by,created_at,expires_at)
         VALUES($1,$2,$3,$4,$5,$6)
         RETURNING mapping_id,principal_id,agent_id,bound_by,created_at,expires_at,revoked_at`,
        [mappingId, principalId, agentId, ownerId, createdAt.toISOString(), expiresAt.toISOString()]
      );
      if (!inserted.rows?.[0]) throw new Error("Worker identity mapping was not persisted");
      await client.query(
        "INSERT INTO hand_of_god_agent_identity_events(mapping_id,actor_id,event_type,occurred_at,details) VALUES($1,$2,$3,$4,$5::jsonb)",
        [mappingId, ownerId, "identity_bound", createdAt.toISOString(), JSON.stringify({ principalId, agentId, expiresAt:expiresAt.toISOString() })]
      );
      await client.query("COMMIT");
      return inserted.rows[0];
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }

  async function resolveAgentId(principalIdValue) {
    const principalId = String(principalIdValue || "");
    if (!USER_ID.test(principalId)) throw new TypeError("principalId must be a positive IRHCF user ID");
    await ensureSchema();
    const result = await pool.query(
      "SELECT agent_id FROM hand_of_god_agent_identities WHERE principal_id=$1 AND revoked_at IS NULL AND expires_at>$2 ORDER BY created_at DESC LIMIT 1",
      [principalId, now().toISOString()]
    );
    return result.rows?.[0]?.agent_id || null;
  }

  async function revoke(principalIdValue, authenticatedActorId, reason = "Owner revoked") {
    const actorId = String(authenticatedActorId || "");
    if (!USER_ID.test(actorId)) throw new TypeError("authenticatedActorId must be a positive IRHCF user ID");
    if (actorId !== ownerId) throw new Error("Only the authenticated owner may revoke worker identities");
    const principalId = String(principalIdValue || "");
    if (!USER_ID.test(principalId)) throw new TypeError("principalId must be a positive IRHCF user ID");
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        "SELECT mapping_id FROM hand_of_god_agent_identities WHERE principal_id=$1 AND revoked_at IS NULL FOR UPDATE",
        [principalId]
      );
      const revokedAt = now().toISOString();
      for (const row of result.rows || []) {
        await client.query(
          "UPDATE hand_of_god_agent_identities SET revoked_at=$2,revoked_by=$3,revoked_reason=$4 WHERE mapping_id=$1",
          [row.mapping_id, revokedAt, ownerId, String(reason).slice(0,300)]
        );
        await client.query(
          "INSERT INTO hand_of_god_agent_identity_events(mapping_id,actor_id,event_type,occurred_at,details) VALUES($1,$2,$3,$4,$5::jsonb)",
          [row.mapping_id, ownerId, "identity_revoked", revokedAt, JSON.stringify({ reason:String(reason).slice(0,300) })]
        );
      }
      await client.query("COMMIT");
      return (result.rows || []).length;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }

  async function listActive() {
    await ensureSchema();
    const result = await pool.query(
      "SELECT mapping_id,principal_id,agent_id,bound_by,created_at,expires_at FROM hand_of_god_agent_identities WHERE revoked_at IS NULL AND expires_at>$1 ORDER BY created_at DESC LIMIT 500",
      [now().toISOString()]
    );
    return result.rows || [];
  }

  return Object.freeze({ ensureSchema, bind, resolveAgentId, revoke, listActive });
}

module.exports = { createPostgresAgentIdentityRepository };
