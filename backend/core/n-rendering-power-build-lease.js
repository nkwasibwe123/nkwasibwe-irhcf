"use strict";

const { createHash, randomBytes } = require("node:crypto");

function createNativeBuildLeaseController(pool, options = {}) {
  if (!pool || typeof pool.query !== "function" || typeof pool.connect !== "function") {
    throw new Error("Native build lease controller requires a PostgreSQL pool.");
  }
  const defaultTtlMs = Number.isInteger(options.leaseTtlMs) ? Math.max(5000, Math.min(300000, options.leaseTtlMs)) : 30000;
  const maxAttempts = Number.isInteger(options.maxAttempts) ? Math.max(1, Math.min(20, options.maxAttempts)) : 3;
  const claimEnabled = options.claimEnabled === true;
  const hashToken = token => createHash("sha256").update(String(token)).digest("hex");
  const workerId = value => {
    const id = String(value || "").trim();
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/.test(id)) {
      throw Object.assign(new Error("A valid build worker identity is required."), { status: 400, code: "N_RP_INVALID_BUILD_WORKER" });
    }
    return id;
  };
  async function transaction(fn) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const value = await fn(client);
      await client.query("COMMIT");
      return value;
    } catch (error) {
      try { await client.query("ROLLBACK"); } catch {}
      throw error;
    } finally { client.release(); }
  }
  async function ensureSchema() {
    await pool.query(`
      ALTER TABLE n_rp_builds ADD COLUMN IF NOT EXISTS lease_token_hash TEXT;
      ALTER TABLE n_rp_builds ADD COLUMN IF NOT EXISTS lease_owner TEXT;
      ALTER TABLE n_rp_builds ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ;
      ALTER TABLE n_rp_builds ADD COLUMN IF NOT EXISTS lease_heartbeat_at TIMESTAMPTZ;
      ALTER TABLE n_rp_builds ADD COLUMN IF NOT EXISTS attempt_count INTEGER NOT NULL DEFAULT 0;
      ALTER TABLE n_rp_builds ADD COLUMN IF NOT EXISTS max_attempts INTEGER NOT NULL DEFAULT ${maxAttempts};
      ALTER TABLE n_rp_builds ADD COLUMN IF NOT EXISTS lease_generation BIGINT NOT NULL DEFAULT 0;
      CREATE INDEX IF NOT EXISTS idx_n_rp_builds_lease_queue
        ON n_rp_builds(status, lease_expires_at, created_at);
      UPDATE n_rp_builds
         SET lease_token_hash=NULL, lease_owner=NULL, lease_expires_at=CURRENT_TIMESTAMP,
             lease_heartbeat_at=NULL
       WHERE status='building' AND lease_expires_at IS NULL;
    `);
  }
  async function claimNextBuild(worker, ttlMs = defaultTtlMs) {
    if (!claimEnabled) throw Object.assign(new Error("Native build claims are disabled until an isolated builder execution gate is explicitly enabled."), { status: 503, code: "N_RP_BUILD_CLAIM_DISABLED" });
    const owner = workerId(worker);
    const ttl = Number.isInteger(ttlMs) ? Math.max(5000, Math.min(300000, ttlMs)) : defaultTtlMs;
    const token = randomBytes(32).toString("base64url");
    const tokenHash = hashToken(token);
    return transaction(async client => {
      const selected = await client.query(
        `SELECT b.id, b.deployment_id, b.attempt_count, b.max_attempts, d.service_id, d.revision, b.status, b.source_revision, b.spec_snapshot, b.spec_version_snapshot,
                b.lease_generation
           FROM n_rp_builds b JOIN n_rp_deployments d ON d.id=b.deployment_id
          WHERE d.status IN ('queued','building')
            AND b.attempt_count < b.max_attempts
            AND (b.status='queued' OR (b.status='building' AND b.lease_expires_at <= CURRENT_TIMESTAMP))
          ORDER BY b.created_at, b.id
          LIMIT 1
          FOR UPDATE OF b SKIP LOCKED`
      );
      if (!selected.rowCount) return null;
      const build = selected.rows[0];
      const attemptCount = Number(build.attempt_count);
      const attemptLimit = Number(build.max_attempts);
      if (!Number.isSafeInteger(attemptCount) || attemptCount < 0 ||
          !Number.isSafeInteger(attemptLimit) || attemptLimit < 1 || attemptLimit > 20 ||
          attemptCount >= attemptLimit) {
        throw Object.assign(new Error("Persisted build attempt counters are invalid; refusing to issue a worker lease."), {
          status: 409,
          code: "N_RP_BUILD_ATTEMPT_BUDGET_INVALID"
        });
      }
      let generation;
      try {
        const previousGeneration = BigInt(build.lease_generation ?? 0);
        if (previousGeneration < 0n || previousGeneration >= 9223372036854775807n) {
          throw new Error("lease generation is outside PostgreSQL BIGINT range");
        }
        generation = (previousGeneration + 1n).toString();
      } catch {
        throw Object.assign(new Error("Build lease generation is invalid or exhausted."), {
          status: 409,
          code: "N_RP_BUILD_LEASE_GENERATION_INVALID"
        });
      }
      const updated = await client.query(
        `UPDATE n_rp_builds
            SET status='building', lease_token_hash=$2, lease_owner=$3,
                lease_expires_at=CURRENT_TIMESTAMP + ($4::int * INTERVAL '1 millisecond'),
                lease_heartbeat_at=CURRENT_TIMESTAMP, attempt_count=attempt_count+1,
                lease_generation=$5, updated_at=CURRENT_TIMESTAMP
          WHERE id=$1
          RETURNING id, deployment_id, status, source_revision, spec_snapshot,
                    spec_version_snapshot, attempt_count, lease_generation, lease_expires_at`,
        [build.id, tokenHash, owner, ttl, generation]
      );
      const deployment = await client.query(
        "UPDATE n_rp_deployments SET status='building', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status IN ('queued','building') RETURNING id",
        [build.deployment_id]
      );
      if (!deployment.rowCount) throw Object.assign(new Error("Deployment is not eligible for a build lease."), { status: 409, code: "N_RP_DEPLOYMENT_STATE_CONFLICT" });
      await client.query(
        "UPDATE n_rp_services SET lifecycle_state='building', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$2)",
        [build.service_id, build.deployment_id]
      );
      await client.query(
        "INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,$2,'building','build.lease_claimed',$3::jsonb)",
        [build.id, build.status, JSON.stringify({ workerId: owner, leaseGeneration: generation, attempt: updated.rows[0].attempt_count })]
      );
      await client.query(
        "INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,$2,'building','deployment.build_claimed',$3::jsonb)",
        [build.deployment_id, build.status === "queued" ? "queued" : "building", JSON.stringify({ buildId: build.id, workerId: owner, leaseGeneration: generation })]
      );
      return { ...updated.rows[0], workerId: owner, leaseToken: token };
    });
  }
  async function heartbeat(buildId, worker, token, ttlMs = defaultTtlMs) {
    const owner = workerId(worker);
    if (typeof token !== "string" || token.length < 32) throw Object.assign(new Error("A valid build lease token is required."), { status: 401, code: "N_RP_BUILD_LEASE_INVALID" });
    const ttl = Number.isInteger(ttlMs) ? Math.max(5000, Math.min(300000, ttlMs)) : defaultTtlMs;
    const result = await pool.query(
      `UPDATE n_rp_builds
          SET lease_expires_at=CURRENT_TIMESTAMP + ($4::int * INTERVAL '1 millisecond'),
              lease_heartbeat_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
        WHERE id=$1 AND status='building' AND lease_owner=$2 AND lease_token_hash=$3
          AND lease_expires_at > CURRENT_TIMESTAMP
        RETURNING id, lease_expires_at, lease_generation`,
      [buildId, owner, hashToken(token), ttl]
    );
    if (!result.rowCount) throw Object.assign(new Error("Build lease is expired, revoked or owned by another worker."), { status: 409, code: "N_RP_BUILD_LEASE_LOST" });
    return result.rows[0];
  }
  async function assertLease(client, buildId, worker, token) {
    if (typeof token !== "string" || token.length < 32) throw Object.assign(new Error("A valid build lease token is required."), { status: 401, code: "N_RP_BUILD_LEASE_INVALID" });
    const owner = workerId(worker);
    const result = await client.query(
      "SELECT id, lease_generation FROM n_rp_builds WHERE id=$1 AND status='building' AND lease_owner=$2 AND lease_token_hash=$3 AND lease_expires_at > CURRENT_TIMESTAMP FOR UPDATE",
      [buildId, owner, hashToken(token)]
    );
    if (!result.rowCount) throw Object.assign(new Error("Build lease is expired, revoked or owned by another worker."), { status: 409, code: "N_RP_BUILD_LEASE_LOST" });
    return result.rows[0];
  }
  async function failExhaustedBuilds(limit = 50) {
    const safeLimit = Number.isInteger(limit) ? Math.max(1, Math.min(100, limit)) : 50;
    return transaction(async client => {
      const expired = await client.query(
        `SELECT b.id, b.deployment_id, d.service_id, d.revision, b.attempt_count, b.max_attempts
           FROM n_rp_builds b
           JOIN n_rp_deployments d ON d.id=b.deployment_id
          WHERE d.status IN ('queued','building')
            AND b.status='building' AND b.lease_expires_at <= CURRENT_TIMESTAMP
            AND b.attempt_count >= b.max_attempts
          ORDER BY b.lease_expires_at, b.id
          LIMIT $1
          FOR UPDATE OF b SKIP LOCKED`,
        [safeLimit]
      );
      for (const build of expired.rows) {
        const attemptCount = Number(build.attempt_count);
        const attemptLimit = Number(build.max_attempts);
        if (!Number.isSafeInteger(attemptCount) || attemptCount < 1 ||
            !Number.isSafeInteger(attemptLimit) || attemptLimit < 1 || attemptLimit > 20 ||
            attemptCount < attemptLimit) {
          throw Object.assign(new Error("Persisted exhausted-build attempt counters are invalid; refusing cleanup."), {
            status: 409,
            code: "N_RP_BUILD_ATTEMPT_BUDGET_INVALID"
          });
        }
        await client.query("UPDATE n_rp_builds SET status='failed', lease_token_hash=NULL, lease_owner=NULL, lease_expires_at=NULL, lease_heartbeat_at=NULL, error_code='N_RP_BUILD_ATTEMPTS_EXHAUSTED', error_summary='Build worker lease expired after maximum attempts.', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='building'", [build.id]);
        const deployment = await client.query(
          "UPDATE n_rp_deployments SET status='failed', error_code='N_RP_BUILD_ATTEMPTS_EXHAUSTED', error_summary='Build worker lease expired after maximum attempts.', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status IN ('queued','building') RETURNING id",
          [build.deployment_id]
        );
        if (!deployment.rowCount) {
          throw Object.assign(new Error("Deployment left the build lifecycle while exhausted lease cleanup was running."), {
            status: 409,
            code: "N_RP_DEPLOYMENT_STATE_CONFLICT"
          });
        }
        await client.query("INSERT INTO n_rp_build_events(build_id, from_status, to_status, event_type, metadata) VALUES($1,'building','failed','build.attempts_exhausted',$2::jsonb)", [build.id, JSON.stringify({ attempts: build.attempt_count, maxAttempts: build.max_attempts, reason: "lease_expired" })]);
        await client.query("INSERT INTO n_rp_deployment_events(deployment_id, from_status, to_status, event_type, metadata) VALUES($1,'building','failed','deployment.build_attempts_exhausted',$2::jsonb)", [build.deployment_id, JSON.stringify({ buildId: build.id, attempts: build.attempt_count, maxAttempts: build.max_attempts })]);
        await client.query("UPDATE n_rp_services SET lifecycle_state='failed', updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND NOT EXISTS (SELECT 1 FROM n_rp_deployments current JOIN n_rp_deployments newer ON newer.service_id=current.service_id AND newer.revision>current.revision WHERE current.id=$2)", [build.service_id, build.deployment_id]);
      }
      return { failed: expired.rowCount, buildIds: expired.rows.map(row => row.id) };
    });
  }
  async function release(buildId, worker, token) {
    const owner = workerId(worker);
    if (typeof token !== "string" || token.length < 32) throw Object.assign(new Error("A valid build lease token is required."), { status: 401, code: "N_RP_BUILD_LEASE_INVALID" });
    const result = await pool.query(
      "UPDATE n_rp_builds SET lease_token_hash=NULL, lease_owner=NULL, lease_expires_at=CURRENT_TIMESTAMP, lease_heartbeat_at=NULL, updated_at=CURRENT_TIMESTAMP WHERE id=$1 AND status='building' AND lease_owner=$2 AND lease_token_hash=$3 AND lease_expires_at > CURRENT_TIMESTAMP RETURNING id",
      [buildId, owner, hashToken(token)]
    );
    if (!result.rowCount) throw Object.assign(new Error("Build lease is expired, revoked or owned by another worker."), { status: 409, code: "N_RP_BUILD_LEASE_LOST" });
    return { released: true, buildId };
  }
  return { ensureSchema, claimNextBuild, heartbeat, assertLease, release, failExhaustedBuilds, claimEnabled };
}

module.exports = { createNativeBuildLeaseController };
