"use strict";

const crypto = require("node:crypto");
const { parsePrivateIPv4Cidr, allocateOverlayAddress } = require("./n-internet-overlay-addresses");
const { buildWireGuardPeerPlan } = require("./n-internet-wireguard-planner");

const NODE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const USER_ID = /^[1-9][0-9]{0,9}$/;
const NODE_NAME = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/;
const ALLOWED_CAPABILITIES = new Set([
  "local_cache", "private_dns", "worker", "lan_service_discovery"
]);

function ownerId(value) {
  const normalized = String(value || "").trim();
  if (!USER_ID.test(normalized)) throw new TypeError("A verified positive database owner ID is required");
  return normalized;
}

function validatePublicKey(value) {
  if (typeof value !== "string" || !/^[A-Za-z0-9+/]{43}=$/.test(value)) return false;
  try {
    const decoded = Buffer.from(value, "base64");
    return decoded.length === 32 && decoded.toString("base64") === value;
  } catch {
    return false;
  }
}

function nodeLivenessState(lastSeenAt, currentTime = new Date()) {
  if (!lastSeenAt) return "never_seen";
  const timestamp = new Date(lastSeenAt).getTime();
  const current = currentTime instanceof Date ? currentTime.getTime() : new Date(currentTime).getTime();
  if (!Number.isFinite(timestamp) || !Number.isFinite(current)) return "unknown";
  return current - timestamp <= 120_000 ? "recent_api_heartbeat" : "stale_api_heartbeat";
}

function validateCapabilities(value) {
  if (!Array.isArray(value) || value.length > ALLOWED_CAPABILITIES.size) {
    throw new TypeError("capabilities must be an array of supported values");
  }
  const unique = [...new Set(value)];
  if (unique.length !== value.length || unique.some(item => !ALLOWED_CAPABILITIES.has(item))) {
    throw new TypeError("capabilities contains an unsupported or duplicate value");
  }
  return unique;
}

function createNInternetNodeRegistry(pool, options = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL pool is required");
  }
  const configuredOwnerId = ownerId(options.ownerUserId);
  const now = typeof options.now === "function" ? options.now : () => new Date();
  let schemaPromise = null;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = (async () => {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS n_internet_enrollment_tokens (
            token_hash CHAR(64) PRIMARY KEY,
            owner_user_id BIGINT NOT NULL,
            expires_at TIMESTAMPTZ NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            used_at TIMESTAMPTZ
          )
        `);
        await pool.query(`
          CREATE TABLE IF NOT EXISTS n_internet_nodes (
            node_id UUID PRIMARY KEY,
            owner_user_id BIGINT NOT NULL,
            node_name VARCHAR(80) NOT NULL,
            wireguard_public_key CHAR(44) NOT NULL UNIQUE,
            capabilities JSONB NOT NULL DEFAULT '[]'::jsonb,
            state TEXT NOT NULL CHECK (state IN ('pending','active','revoked')),
            enrollment_token_hash CHAR(64) NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
            approved_at TIMESTAMPTZ,
            revoked_at TIMESTAMPTZ,
            node_auth_token_hash CHAR(64) UNIQUE,
            last_seen_at TIMESTAMPTZ,
            overlay_ip INET UNIQUE
          )
        `);
        await pool.query("ALTER TABLE n_internet_nodes ADD COLUMN IF NOT EXISTS node_auth_token_hash CHAR(64)");
        await pool.query("ALTER TABLE n_internet_nodes ADD COLUMN IF NOT EXISTS last_seen_at TIMESTAMPTZ");
        await pool.query("ALTER TABLE n_internet_nodes ADD COLUMN IF NOT EXISTS overlay_ip INET");
        await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_n_internet_nodes_auth_token_hash ON n_internet_nodes(node_auth_token_hash) WHERE node_auth_token_hash IS NOT NULL");
        await pool.query("CREATE UNIQUE INDEX IF NOT EXISTS idx_n_internet_nodes_overlay_ip ON n_internet_nodes(overlay_ip) WHERE overlay_ip IS NOT NULL");
        await pool.query(`
          CREATE TABLE IF NOT EXISTS n_internet_node_events (
            event_id BIGSERIAL PRIMARY KEY,
            owner_user_id BIGINT NOT NULL,
            node_id UUID,
            actor_user_id BIGINT NOT NULL,
            event_type TEXT NOT NULL,
            details JSONB NOT NULL DEFAULT '{}'::jsonb,
            created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
          )
        `);
        await pool.query("CREATE INDEX IF NOT EXISTS idx_n_internet_nodes_owner_state ON n_internet_nodes(owner_user_id,state)");
        await pool.query("CREATE INDEX IF NOT EXISTS idx_n_internet_node_events_owner_event ON n_internet_node_events(owner_user_id,event_id DESC)");
      })().catch(error => {
        schemaPromise = null;
        throw error;
      });
    }
    return schemaPromise;
  }

  function requireOwner(actorId) {
    if (String(actorId || "") !== configuredOwnerId) {
      throw Object.assign(new Error("Only the verified platform owner may manage N-Internet nodes."), { code:"N_INTERNET_OWNER_REQUIRED" });
    }
  }

  async function issueEnrollmentToken(input = {}, actorId) {
    requireOwner(actorId);
    const ttlMinutes = Number(input.ttlMinutes ?? 60);
    if (!Number.isInteger(ttlMinutes) || ttlMinutes < 5 || ttlMinutes > 1440) {
      throw new RangeError("Enrollment token lifetime must be between 5 and 1440 minutes");
    }
    await ensureSchema();
    const token = crypto.randomBytes(32).toString("base64url");
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const expiresAt = new Date(now().getTime() + ttlMinutes * 60_000).toISOString();
    await pool.query(
      "INSERT INTO n_internet_enrollment_tokens(token_hash,owner_user_id,expires_at) VALUES($1,$2,$3)",
      [tokenHash, Number(configuredOwnerId), expiresAt]
    );
    await pool.query(
      "INSERT INTO n_internet_node_events(owner_user_id,node_id,actor_user_id,event_type,details) VALUES($1,NULL,$2,'enrollment_token_issued',$3::jsonb)",
      [Number(configuredOwnerId), Number(configuredOwnerId), JSON.stringify({ expiresAt, ttlMinutes })]
    );
    return Object.freeze({ token, expiresAt, ttlMinutes });
  }

  async function enrollNode(input = {}, actorId) {
    requireOwner(actorId);
    const token = typeof input.token === "string" ? input.token.trim() : "";
    const nodeName = typeof input.nodeName === "string" ? input.nodeName.trim() : "";
    const publicKey = typeof input.publicKey === "string" ? input.publicKey.trim() : "";
    if (!/^[A-Za-z0-9_-]{40,60}$/.test(token)) throw new TypeError("A valid one-time enrollment token is required");
    if (!NODE_NAME.test(nodeName)) throw new TypeError("nodeName must be 1-80 safe characters");
    if (!validatePublicKey(publicKey)) throw new TypeError("A valid 32-byte WireGuard public key is required");
    const capabilities = validateCapabilities(input.capabilities || []);
    await ensureSchema();
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const nodeId = crypto.randomUUID();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const tokenResult = await client.query(
        "SELECT token_hash FROM n_internet_enrollment_tokens WHERE token_hash=$1 AND owner_user_id=$2 AND used_at IS NULL AND expires_at>NOW() FOR UPDATE",
        [tokenHash, Number(configuredOwnerId)]
      );
      if (!tokenResult.rows?.length) {
        const error = new Error("Enrollment token is invalid, expired, or already used.");
        error.code = "N_INTERNET_ENROLLMENT_TOKEN_INVALID";
        throw error;
      }
      const inserted = await client.query(
        "INSERT INTO n_internet_nodes(node_id,owner_user_id,node_name,wireguard_public_key,capabilities,state,enrollment_token_hash) VALUES($1,$2,$3,$4,$5::jsonb,'pending',$6) RETURNING node_id,node_name,wireguard_public_key,capabilities,state,created_at",
        [nodeId, Number(configuredOwnerId), nodeName, publicKey, JSON.stringify(capabilities), tokenHash]
      );
      await client.query(
        "UPDATE n_internet_enrollment_tokens SET used_at=NOW() WHERE token_hash=$1 AND used_at IS NULL",
        [tokenHash]
      );
      await client.query(
        "INSERT INTO n_internet_node_events(owner_user_id,node_id,actor_user_id,event_type,details) VALUES($1,$2,$3,'node_enrolled',$4::jsonb)",
        [Number(configuredOwnerId), nodeId, Number(configuredOwnerId), JSON.stringify({ nodeName, capabilities })]
      );
      await client.query("COMMIT");
      return inserted.rows[0];
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      if (error?.code === "23505") {
        throw Object.assign(new Error("This WireGuard public key is already registered."), { code:"N_INTERNET_NODE_KEY_ALREADY_REGISTERED" });
      }
      throw error;
    } finally {
      client.release();
    }
  }

  async function listNodes(actorId) {
    requireOwner(actorId);
    await ensureSchema();
    const result = await pool.query(
      "SELECT node_id,node_name,wireguard_public_key,capabilities,state,created_at,approved_at,revoked_at,last_seen_at,host(overlay_ip) AS overlay_ip FROM n_internet_nodes WHERE owner_user_id=$1 ORDER BY created_at DESC LIMIT 200",
      [Number(configuredOwnerId)]
    );
    return (result.rows || []).map(node => ({
      ...node,
      livenessState:nodeLivenessState(node.last_seen_at,now())
    }));
  }

  async function assignOverlayAddress(nodeIdValue, actorId) {
    requireOwner(actorId);
    const nodeId = typeof nodeIdValue === "string" ? nodeIdValue.trim() : "";
    if (!NODE_ID.test(nodeId)) throw new TypeError("nodeId must be a valid UUID");
    const cidr = String(options.overlayCidr || "").trim();
    if (!cidr) {
      throw Object.assign(new Error("N_INTERNET_WIREGUARD_CIDR is not configured."), { code:"N_INTERNET_OVERLAY_CIDR_NOT_CONFIGURED" });
    }
    const range = parsePrivateIPv4Cidr(cidr);
    if (!range) throw new TypeError("N_INTERNET_WIREGUARD_CIDR must be an RFC1918 IPv4 subnet from /16 through /29");
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", ["n-internet-overlay:" + configuredOwnerId]);
      const nodeResult = await client.query(
        "SELECT node_id,node_name,state,host(overlay_ip) AS overlay_ip FROM n_internet_nodes WHERE node_id=$1 AND owner_user_id=$2 FOR UPDATE",
        [nodeId,Number(configuredOwnerId)]
      );
      if (!nodeResult.rows?.length) {
        await client.query("ROLLBACK");
        return null;
      }
      const node = nodeResult.rows[0];
      if (node.state !== "active") {
        throw Object.assign(new Error("Only an owner-approved active node can receive an overlay address."), { code:"N_INTERNET_NODE_NOT_ACTIVE" });
      }
      if (node.overlay_ip) {
        await client.query("COMMIT");
        return node;
      }
      const usedResult = await client.query(
        "SELECT host(overlay_ip) AS overlay_ip FROM n_internet_nodes WHERE owner_user_id=$1 AND overlay_ip IS NOT NULL FOR UPDATE",
        [Number(configuredOwnerId)]
      );
      const overlayIp = allocateOverlayAddress(range,(usedResult.rows||[]).map(row=>row.overlay_ip));
      const updated = await client.query(
        "UPDATE n_internet_nodes SET overlay_ip=$3::inet WHERE node_id=$1 AND owner_user_id=$2 AND state='active' AND overlay_ip IS NULL RETURNING node_id,node_name,state,host(overlay_ip) AS overlay_ip",
        [nodeId,Number(configuredOwnerId),overlayIp]
      );
      if (!updated.rows?.length) throw new Error("Overlay address assignment did not update the active node.");
      await client.query(
        "INSERT INTO n_internet_node_events(owner_user_id,node_id,actor_user_id,event_type,details) VALUES($1,$2,$3,'node_overlay_address_assigned',$4::jsonb)",
        [Number(configuredOwnerId),nodeId,Number(configuredOwnerId),JSON.stringify({ overlayIp, cidr:range.cidr })]
      );
      await client.query("COMMIT");
      return updated.rows[0];
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function authenticateNodeCredential(nodeIdValue, tokenValue) {
    const nodeId = typeof nodeIdValue === "string" ? nodeIdValue.trim() : "";
    const token = typeof tokenValue === "string" ? tokenValue.trim() : "";
    if (!NODE_ID.test(nodeId) || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
    await ensureSchema();
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const result = await pool.query(
      "SELECT node_id,node_name,state FROM n_internet_nodes WHERE node_id=$1 AND owner_user_id=$2 AND state='active' AND node_auth_token_hash=$3",
      [nodeId, Number(configuredOwnerId), tokenHash]
    );
    return result.rows?.[0] || null;
  }

  async function heartbeatNode(nodeIdValue, tokenValue) {
    const nodeId = typeof nodeIdValue === "string" ? nodeIdValue.trim() : "";
    const token = typeof tokenValue === "string" ? tokenValue.trim() : "";
    if (!NODE_ID.test(nodeId) || !/^[A-Za-z0-9_-]{40,60}$/.test(token)) return null;
    await ensureSchema();
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    const result = await pool.query(
      "UPDATE n_internet_nodes SET last_seen_at=CASE WHEN last_seen_at IS NULL OR last_seen_at<NOW()-INTERVAL '30 seconds' THEN NOW() ELSE last_seen_at END WHERE node_id=$1 AND state='active' AND node_auth_token_hash=$2 RETURNING node_id,state,last_seen_at",
      [nodeId,tokenHash]
    );
    return result.rows?.[0] || null;
  }

  async function getWireGuardPlan(actorId) {
    requireOwner(actorId);
    await ensureSchema();
    const result = await pool.query(
      "SELECT node_id,node_name,wireguard_public_key,state,host(overlay_ip) AS overlay_ip FROM n_internet_nodes WHERE owner_user_id=$1 AND state='active' ORDER BY created_at ASC LIMIT 200",
      [Number(configuredOwnerId)]
    );
    return buildWireGuardPeerPlan({
      cidr:options.overlayCidr,
      serverPublicKey:options.wireGuardServerPublicKey,
      endpoint:options.wireGuardEndpoint,
      nodes:result.rows||[]
    });
  }

  async function listEvents(actorId, limit = 50) {
    requireOwner(actorId);
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      throw new RangeError("limit must be between 1 and 100");
    }
    await ensureSchema();
    const result = await pool.query(
      "SELECT event_id,node_id,actor_user_id,event_type,details,created_at FROM n_internet_node_events WHERE owner_user_id=$1 ORDER BY event_id DESC LIMIT $2",
      [Number(configuredOwnerId),limit]
    );
    return result.rows || [];
  }

  async function setNodeState(nodeIdValue, actorId, nextState) {
    requireOwner(actorId);
    const nodeId = typeof nodeIdValue === "string" ? nodeIdValue.trim() : "";
    if (!NODE_ID.test(nodeId)) throw new TypeError("nodeId must be a valid UUID");
    await ensureSchema();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const nodeAuthToken = nextState === "active" ? crypto.randomBytes(32).toString("base64url") : null;
      const nodeAuthTokenHash = nodeAuthToken ? crypto.createHash("sha256").update(nodeAuthToken).digest("hex") : null;
      const update = nextState === "active"
        ? "UPDATE n_internet_nodes SET state='active',approved_at=NOW(),node_auth_token_hash=$3 WHERE node_id=$1 AND owner_user_id=$2 AND state='pending' RETURNING node_id,node_name,state,approved_at,last_seen_at"
        : "UPDATE n_internet_nodes SET state='revoked',revoked_at=NOW(),node_auth_token_hash=NULL WHERE node_id=$1 AND owner_user_id=$2 AND state IN ('pending','active') RETURNING node_id,node_name,state,revoked_at,last_seen_at";
      const result = await client.query(update, nextState === "active"
        ? [nodeId, Number(configuredOwnerId), nodeAuthTokenHash]
        : [nodeId, Number(configuredOwnerId)]);
      if (!result.rows?.length) {
        await client.query("ROLLBACK");
        return null;
      }
      await client.query(
        "INSERT INTO n_internet_node_events(owner_user_id,node_id,actor_user_id,event_type,details) VALUES($1,$2,$3,$4,$5::jsonb)",
        [Number(configuredOwnerId), nodeId, Number(configuredOwnerId), nextState === "active" ? "node_approved" : "node_revoked", "{}"]
      );
      await client.query("COMMIT");
      return nextState === "active"
        ? { node:result.rows[0], nodeAuthToken }
        : { node:result.rows[0], nodeAuthToken:null };
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  return Object.freeze({
    ensureSchema,
    issueEnrollmentToken,
    enrollNode,
    listNodes,
    heartbeatNode,
    authenticateNodeCredential,
    assignOverlayAddress,
    getWireGuardPlan,
    listEvents,
    approveNode: (nodeId, actorId) => setNodeState(nodeId, actorId, "active"),
    revokeNode: (nodeId, actorId) => setNodeState(nodeId, actorId, "revoked")
  });
}

module.exports = { createNInternetNodeRegistry, validatePublicKey, validateCapabilities, nodeLivenessState };
