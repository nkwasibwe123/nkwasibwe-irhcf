"use strict";

const crypto = require("node:crypto");

function integer(value, fallback, min, max, name) {
  const result = value === undefined ? fallback : Number(value);
  if (!Number.isSafeInteger(result) || result < min || result > max) throw new RangeError(name + " is outside its allowed range.");
  return result;
}

function sameSecret(left, right) {
  if (typeof left !== "string" || typeof right !== "string") return false;
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

function createNInternetPostgresQueue(pool, options = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new TypeError("A PostgreSQL pool with query() and connect() is required.");
  }
  const ownerId = String(options.ownerId || "");
  if (!/^[A-Za-z0-9._:-]{1,128}$/.test(ownerId)) throw new TypeError("A valid queue ownerId is required.");
  const maxPayloadBytes = integer(options.maxPayloadBytes, 256 * 1024, 1, 4 * 1024 * 1024, "maxPayloadBytes");
  const maxAttempts = integer(options.maxAttempts, 12, 1, 100, "maxAttempts");
  const baseRetryMs = integer(options.baseRetryMs, 1000, 100, 60 * 60 * 1000, "baseRetryMs");
  const maxRetryMs = integer(options.maxRetryMs, 60 * 60 * 1000, baseRetryMs, 24 * 60 * 60 * 1000, "maxRetryMs");
  const leaseMs = integer(options.leaseMs, 60 * 1000, 1000, 60 * 60 * 1000, "leaseMs");
  let schemaPromise = null;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = pool.query(`
        CREATE TABLE IF NOT EXISTS n_internet_sync_queue (
          item_id UUID PRIMARY KEY,
          owner_id VARCHAR(128) NOT NULL,
          idempotency_key VARCHAR(160) NOT NULL,
          operation_type VARCHAR(64) NOT NULL,
          payload JSONB NOT NULL,
          payload_sha256 CHAR(64) NOT NULL,
          state TEXT NOT NULL CHECK (state IN ('pending','leased','conflict','dead','done','discarded')),
          attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          lease_until TIMESTAMPTZ,
          lease_token VARCHAR(64),
          last_error_code VARCHAR(80),
          conflict JSONB,
          UNIQUE(owner_id,idempotency_key)
        )
      `).then(async () => {
        await pool.query("CREATE INDEX IF NOT EXISTS idx_n_internet_sync_queue_claim ON n_internet_sync_queue(owner_id,state,next_attempt_at,created_at)");
        await pool.query("CREATE INDEX IF NOT EXISTS idx_n_internet_sync_queue_lease ON n_internet_sync_queue(owner_id,state,lease_until)");
      }).catch(error => {
        schemaPromise = null;
        throw error;
      });
    }
    return schemaPromise;
  }

  function normalizePayload(payload) {
    const text = JSON.stringify(payload);
    if (text === undefined) throw new TypeError("A JSON-serializable payload is required.");
    if (Buffer.byteLength(text) > maxPayloadBytes) throw new RangeError("Queue payload exceeds the configured limit.");
    return { value:JSON.parse(text), hash:crypto.createHash("sha256").update(text).digest("hex") };
  }

  async function enqueue(input = {}) {
    await ensureSchema();
    const key = String(input.idempotencyKey || "");
    const type = String(input.type || "");
    if (!/^[A-Za-z0-9._:-]{8,160}$/.test(key)) throw new TypeError("A valid idempotencyKey is required.");
    if (!/^[a-z][a-z0-9._-]{1,63}$/.test(type)) throw new TypeError("A valid operation type is required.");
    const payload = normalizePayload(input.payload);
    const id = crypto.randomUUID();
    const inserted = await pool.query(
      "INSERT INTO n_internet_sync_queue(item_id,owner_id,idempotency_key,operation_type,payload,payload_sha256,state) VALUES($1,$2,$3,$4,$5::jsonb,$6,'pending') ON CONFLICT(owner_id,idempotency_key) DO NOTHING RETURNING item_id,state",
      [id,ownerId,key,type,JSON.stringify(payload.value),payload.hash]
    );
    if (inserted.rows?.[0]) return Object.freeze({ id:inserted.rows[0].item_id, state:inserted.rows[0].state, duplicate:false });
    const existing = await pool.query(
      "SELECT item_id,operation_type,payload_sha256,state FROM n_internet_sync_queue WHERE owner_id=$1 AND idempotency_key=$2",
      [ownerId,key]
    );
    const row = existing.rows?.[0];
    if (!row) throw Object.assign(new Error("Queue idempotency conflict could not be reconciled."), { code:"N_INTERNET_QUEUE_RECONCILIATION_REQUIRED" });
    if (row.operation_type !== type || row.payload_sha256.trim() !== payload.hash) {
      throw Object.assign(new Error("Idempotency key was already used with different content."), { code:"N_INTERNET_IDEMPOTENCY_CONFLICT" });
    }
    return Object.freeze({ id:row.item_id, state:row.state, duplicate:true });
  }

  async function claim(limit = 10) {
    await ensureSchema();
    const count = integer(limit,10,1,100,"limit");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const selected = await client.query(
        "SELECT item_id,operation_type,idempotency_key,payload,attempts,state FROM n_internet_sync_queue WHERE owner_id=$1 AND ((state='pending' AND next_attempt_at<=NOW()) OR (state='leased' AND lease_until<=NOW())) ORDER BY created_at,item_id FOR UPDATE SKIP LOCKED LIMIT $2",
        [ownerId,count]
      );
      const claimed = [];
      for (const row of selected.rows || []) {
        const reclaimed = row.state === "leased";
        const attempts = Number(row.attempts) + (reclaimed ? 1 : 0);
        if (reclaimed && attempts >= maxAttempts) {
          await client.query(
            "UPDATE n_internet_sync_queue SET state='dead',attempts=$3,lease_token=NULL,lease_until=NULL,last_error_code='LEASE_EXPIRED_MAX_ATTEMPTS',updated_at=NOW() WHERE item_id=$1 AND owner_id=$2",
            [row.item_id,ownerId,attempts]
          );
          continue;
        }
        const leaseToken = crypto.randomBytes(24).toString("base64url");
        const updated = await client.query(
          "UPDATE n_internet_sync_queue SET state='leased',attempts=$5,lease_token=$3,lease_until=NOW()+($4::bigint*INTERVAL '1 millisecond'),updated_at=NOW() WHERE item_id=$1 AND owner_id=$2 RETURNING lease_until",
          [row.item_id,ownerId,leaseToken,leaseMs,attempts]
        );
        if (updated.rows?.[0]) claimed.push(Object.freeze({
          id:row.item_id,type:row.operation_type,idempotencyKey:row.idempotency_key,
          payload:row.payload,attempts,leaseUntil:new Date(updated.rows[0].lease_until).getTime(),leaseToken
        }));
      }
      await client.query("COMMIT");
      return claimed;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function acknowledge(id, leaseToken) {
    await ensureSchema();
    if (typeof leaseToken !== "string" || !/^[A-Za-z0-9_-]{32,64}$/.test(leaseToken)) return false;
    const result = await pool.query(
      "UPDATE n_internet_sync_queue SET state='done',payload='{}'::jsonb,lease_until=NULL,lease_token=NULL,updated_at=NOW() WHERE item_id=$1 AND owner_id=$2 AND state='leased' AND lease_token=$3 AND lease_until>NOW() RETURNING item_id",
      [id,ownerId,leaseToken]
    );
    return Boolean(result.rows?.length);
  }

  async function retry(id, errorCode = "UPSTREAM_UNAVAILABLE", leaseToken) {
    await ensureSchema();
    if (typeof leaseToken !== "string" || !/^[A-Za-z0-9_-]{32,64}$/.test(leaseToken)) return false;
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const found = await client.query(
        "SELECT attempts FROM n_internet_sync_queue WHERE item_id=$1 AND owner_id=$2 AND state='leased' AND lease_token=$3 AND lease_until>NOW() FOR UPDATE",
        [id,ownerId,leaseToken]
      );
      if (!found.rows?.length) { await client.query("ROLLBACK"); return false; }
      const attempts = Number(found.rows[0].attempts) + 1;
      const delay = Math.min(maxRetryMs,baseRetryMs * (2 ** Math.min(attempts - 1,20)));
      const state = attempts >= maxAttempts ? "dead" : "pending";
      const code = String(errorCode).replace(/[^A-Za-z0-9_.:-]/g,"_").slice(0,80);
      await client.query(
        "UPDATE n_internet_sync_queue SET state=$4,attempts=$5,next_attempt_at=NOW()+($6::bigint*INTERVAL '1 millisecond'),lease_until=NULL,lease_token=NULL,last_error_code=$7,updated_at=NOW() WHERE item_id=$1 AND owner_id=$2 AND lease_token=$3",
        [id,ownerId,leaseToken,state,attempts,delay,code]
      );
      await client.query("COMMIT");
      return true;
    } catch (error) {
      await client.query("ROLLBACK").catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async function markConflict(id, details = {}, leaseToken) {
    await ensureSchema();
    if (typeof leaseToken !== "string" || !/^[A-Za-z0-9_-]{32,64}$/.test(leaseToken)) return false;
    const conflict = {
      code:String(details.code || "VERSION_CONFLICT").slice(0,80),
      serverVersion:details.serverVersion === undefined ? null : String(details.serverVersion).slice(0,160),
      detectedAt:new Date().toISOString()
    };
    const result = await pool.query(
      "UPDATE n_internet_sync_queue SET state='conflict',conflict=$4::jsonb,lease_until=NULL,lease_token=NULL,updated_at=NOW() WHERE item_id=$1 AND owner_id=$2 AND state='leased' AND lease_token=$3 AND lease_until>NOW() RETURNING item_id",
      [id,ownerId,leaseToken,JSON.stringify(conflict)]
    );
    return Boolean(result.rows?.length);
  }

  async function resolveConflict(id, resolution) {
    await ensureSchema();
    if (!resolution || !["retry","discard"].includes(resolution.action)) throw new TypeError("Conflict resolution must explicitly be retry or discard.");
    const state = resolution.action === "retry" ? "pending" : "discarded";
    const result = await pool.query(
      "UPDATE n_internet_sync_queue SET state=$3,conflict=NULL,attempts=CASE WHEN $3='pending' THEN 0 ELSE attempts END,next_attempt_at=NOW(),updated_at=NOW() WHERE item_id=$1 AND owner_id=$2 AND state='conflict' RETURNING item_id",
      [id,ownerId,state]
    );
    return Boolean(result.rows?.length);
  }

  async function status() {
    await ensureSchema();
    const result = await pool.query(
      "SELECT state,COUNT(*)::integer AS count,COALESCE(SUM(pg_column_size(payload)),0)::bigint AS payload_bytes FROM n_internet_sync_queue WHERE owner_id=$1 GROUP BY state",
      [ownerId]
    );
    const counts = { pending:0,leased:0,conflict:0,dead:0,done:0,discarded:0 };
    let total = 0, bytes = 0;
    for (const row of result.rows || []) {
      if (Object.prototype.hasOwnProperty.call(counts,row.state)) counts[row.state] = Number(row.count);
      total += Number(row.count);
      bytes += Number(row.payload_bytes);
    }
    return Object.freeze({ total,counts,payloadBytes:bytes,persistent:"postgresql",multiProcessSafe:true,automaticConflictOverwrite:false });
  }

  return Object.freeze({ initialize:ensureSchema,enqueue,claim,acknowledge,retry,markConflict,resolveConflict,status });
}

module.exports = { createNInternetPostgresQueue };
