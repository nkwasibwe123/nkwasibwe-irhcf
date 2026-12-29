"use strict";

const ACTIONS = Object.freeze(["read","create","update","delete","send","publish","run_authorized_test","manage_project"]);
const SCOPES = Object.freeze(["self","selected_project","selected_files","selected_account","selected_device"]);
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

function id(value, field) {
  if (typeof value !== "string" || !ID.test(value.trim())) throw new TypeError(field + " must be a valid identifier");
  return value.trim();
}
function values(input, allowed, field) {
  if (!Array.isArray(input) || input.length < 1 || input.length > 20) throw new TypeError(field + " must contain 1 to 20 values");
  const result = [...new Set(input.map(value => {
    if (typeof value !== "string" || !allowed.includes(value)) throw new TypeError("Unsupported " + field + " value");
    return value;
  }))];
  return result;
}
function jsonObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new TypeError("details must be an object");
  return JSON.stringify(value);
}

/**
 * PostgreSQL is the source of truth for owner consent. Actor identity must
 * come from the host's verified authentication middleware, never request JSON.
 * The caller must display the exact grant scope and obtain owner approval
 * before calling issueGrant().
 */
function createPostgresConsentRepository(pool, options = {}) {
  if (!pool || typeof pool.connect !== "function") throw new TypeError("A PostgreSQL pool with connect() is required");
  const ownerId = id(String(options.ownerId ?? ""), "ownerId");
  const maxDurationMs = Number.isSafeInteger(options.maxDurationMs) ? options.maxDurationMs : 30 * 86400000;
  const now = typeof options.now === "function" ? options.now : () => new Date();
  let schemaPromise;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = (async () => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["hand_of_god_consent_schema_v1"]);
          await client.query(`
            CREATE TABLE IF NOT EXISTS hand_of_god_consent_grants (
              grant_id TEXT PRIMARY KEY,
              requester_id TEXT NOT NULL,
              resource TEXT NOT NULL,
              actions JSONB NOT NULL,
              scopes JSONB NOT NULL,
              target_ids JSONB NOT NULL,
              approved_by TEXT NOT NULL,
              created_at TIMESTAMPTZ NOT NULL,
              expires_at TIMESTAMPTZ NOT NULL,
              state TEXT NOT NULL CHECK (state IN ('active','revoked','expired')),
              revoked_at TIMESTAMPTZ,
              revoked_reason TEXT
            )
          `);
          await client.query("CREATE INDEX IF NOT EXISTS idx_hog_consent_active_expiry ON hand_of_god_consent_grants (state, expires_at)");
          await client.query(`
            CREATE TABLE IF NOT EXISTS hand_of_god_consent_events (
              event_id BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
              grant_id TEXT NOT NULL,
              actor_id TEXT NOT NULL,
              event_type TEXT NOT NULL,
              occurred_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
              details JSONB NOT NULL DEFAULT '{}'::jsonb
            )
          `);
          await client.query("CREATE INDEX IF NOT EXISTS idx_hog_consent_events_grant ON hand_of_god_consent_events (grant_id, event_id)");
          await client.query("COMMIT");
        } catch (error) {
          try { await client.query("ROLLBACK"); } catch {}
          throw error;
        } finally { client.release(); }
      })().catch(error => { schemaPromise = null; throw error; });
    }
    return schemaPromise;
  }

  async function event(client, grantId, actorId, eventType, details = {}) {
    await client.query(
      "INSERT INTO hand_of_god_consent_events (grant_id,actor_id,event_type,occurred_at,details) VALUES ($1,$2,$3,$4,$5::jsonb)",
      [grantId, actorId, eventType, now().toISOString(), jsonObject(details)]
    );
  }

  async function issueGrant(input = {}, authenticatedActorId) {
    const actorId = id(String(authenticatedActorId ?? ""), "authenticatedActorId");
    if (actorId !== ownerId) throw new Error("Only the authenticated owner may issue consent grants");
    const grantId = id(input.grantId, "grantId");
    const requesterId = id(input.requesterId, "requesterId");
    const resource = id(input.resource, "resource");
    const actions = values(input.actions, ACTIONS, "actions");
    const scopes = values(input.scopes, SCOPES, "scopes");
    if (scopes.includes("self") && scopes.length > 1) throw new Error("The self scope cannot be combined with other scopes");
    if (!Array.isArray(input.targetIds) || input.targetIds.length < 1 || input.targetIds.length > 50) throw new TypeError("targetIds must contain 1 to 50 explicit identifiers");
    const targetIds = input.targetIds.map(value => id(value, "targetId"));
    if (new Set(targetIds).size !== targetIds.length) throw new Error("targetIds contains duplicates");
    const createdAt = now();
    const expiresAt = new Date(input.expiresAt);
    const duration = expiresAt.getTime() - createdAt.getTime();
    if (!Number.isFinite(duration) || duration <= 0 || duration > maxDurationMs) throw new RangeError("Grant expiry must be in the future and within the maximum duration");
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query(
        `INSERT INTO hand_of_god_consent_grants
         (grant_id,requester_id,resource,actions,scopes,target_ids,approved_by,created_at,expires_at,state)
         VALUES ($1,$2,$3,$4::jsonb,$5::jsonb,$6::jsonb,$7,$8,$9,'active')
         RETURNING grant_id,requester_id,resource,actions,scopes,target_ids,approved_by,created_at,expires_at,state`,
        [grantId,requesterId,resource,JSON.stringify(actions),JSON.stringify(scopes),JSON.stringify(targetIds),ownerId,createdAt.toISOString(),expiresAt.toISOString()]
      );
      if (!result.rows?.[0]) throw new Error("Consent grant was not persisted");
      await event(client, grantId, ownerId, "grant_issued", { requesterId, resource, actions, scopes, targetIds, expiresAt: expiresAt.toISOString() });
      await client.query("COMMIT");
      return result.rows[0];
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }

  async function revokeGrant(grantIdValue, authenticatedActorId, reason = "") {
    const grantId = id(grantIdValue, "grantId");
    const actorId = id(String(authenticatedActorId ?? ""), "authenticatedActorId");
    if (actorId !== ownerId) throw new Error("Only the authenticated owner may revoke consent grants");
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("SELECT state FROM hand_of_god_consent_grants WHERE grant_id=$1 FOR UPDATE", [grantId]);
      if (!result.rows?.[0] || result.rows[0].state !== "active") {
        await client.query("COMMIT");
        return false;
      }
      await client.query(
        "UPDATE hand_of_god_consent_grants SET state='revoked',revoked_at=$2,revoked_reason=$3 WHERE grant_id=$1",
        [grantId,now().toISOString(),String(reason).slice(0,300)]
      );
      await event(client, grantId, ownerId, "grant_revoked", { reason: String(reason).slice(0,300) });
      await client.query("COMMIT");
      return true;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }

  async function authorize(input = {}) {
    const grantId = id(input.grantId, "grantId");
    const requesterId = id(input.requesterId, "requesterId");
    const resource = id(input.resource, "resource");
    const targetId = id(input.targetId, "targetId");
    const action = input.action;
    const scope = values([input.scope], SCOPES, "scope")[0];
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const result = await client.query("SELECT * FROM hand_of_god_consent_grants WHERE grant_id=$1 FOR UPDATE", [grantId]);
      const grant = result.rows?.[0];
      let decision;
      if (!grant) decision = { allowed:false, reason:"grant_not_found" };
      else if (grant.state !== "active") decision = { allowed:false, reason:"grant_not_active" };
      else if (new Date(grant.expires_at).getTime() <= now().getTime()) {
        await client.query("UPDATE hand_of_god_consent_grants SET state='expired' WHERE grant_id=$1 AND state='active'", [grantId]);
        await event(client, grantId, ownerId, "grant_expired");
        decision = { allowed:false, reason:"grant_expired" };
      } else if (grant.requester_id !== requesterId || grant.resource !== resource ||
        !Array.isArray(grant.actions) || !grant.actions.includes(action) ||
        !Array.isArray(grant.scopes) || !grant.scopes.includes(scope) ||
        !Array.isArray(grant.target_ids) || !grant.target_ids.includes(targetId)) {
        decision = { allowed:false, reason:"scope_mismatch" };
      } else decision = { allowed:true, grantId, expiresAt:new Date(grant.expires_at).toISOString() };
      await event(client, grantId, requesterId, decision.allowed ? "authorization_granted" : "authorization_denied",
        { reason:decision.reason || null, resource, action:String(action || "").slice(0,80), scope, targetId });
      await client.query("COMMIT");
      return Object.freeze(decision);
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }

  async function getGrant(grantIdValue) {
    const grantId = id(grantIdValue, "grantId");
    await ensureSchema();
    const result = await pool.query("SELECT * FROM hand_of_god_consent_grants WHERE grant_id=$1", [grantId]);
    return result.rows?.[0] || null;
  }
  async function listGrants() {
    await ensureSchema();
    const result = await pool.query("SELECT * FROM hand_of_god_consent_grants ORDER BY created_at DESC,grant_id");
    return result.rows || [];
  }
  async function listEvents(grantIdValue, afterEventId = 0, limit = 100) {
    const grantId = id(grantIdValue, "grantId");
    if (!Number.isSafeInteger(afterEventId) || afterEventId < 0) throw new RangeError("afterEventId must be non-negative");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be between 1 and 100");
    await ensureSchema();
    const result = await pool.query(
      "SELECT event_id,grant_id,actor_id,event_type,occurred_at,details FROM hand_of_god_consent_events WHERE grant_id=$1 AND event_id>$2 ORDER BY event_id LIMIT $3",
      [grantId,afterEventId,limit]
    );
    return result.rows || [];
  }

  async function listRecentEvents(grantIdValue, limit = 50) {
    const grantId = id(grantIdValue, "grantId");
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new RangeError("limit must be between 1 and 100");
    await ensureSchema();
    const result = await pool.query(
      "SELECT event_id,grant_id,actor_id,event_type,occurred_at,details FROM hand_of_god_consent_events WHERE grant_id=$1 ORDER BY event_id DESC LIMIT $2",
      [grantId,limit]
    );
    return result.rows || [];
  }
  return Object.freeze({ ensureSchema, issueGrant, revokeGrant, authorize, getGrant, listGrants, listEvents, listRecentEvents });
}

module.exports = { ACTIONS, SCOPES, createPostgresConsentRepository };
