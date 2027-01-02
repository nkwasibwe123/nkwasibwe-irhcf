"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeBuildLeaseController } = require("./n-rendering-power-build-lease");

function leasePool(initialGeneration = 0) {
  const statements = [];
  let claimed = false;
  let tokenHash = null;
  let leaseOwner = null;
  const build = { id: "build-1", deployment_id: "deployment-1", status: "queued", source_revision: "main-abc", spec_snapshot: { runtime: "node" }, spec_version_snapshot: 1, attempt_count: 0, lease_generation: initialGeneration };
  const pool = {
    statements,
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes("SELECT b.id, b.deployment_id") && sql.includes("FOR UPDATE OF b SKIP LOCKED")) {
        if (claimed && !(build.status === "building" && !tokenHash)) return { rowCount: 0, rows: [] };
        claimed = true;
        return { rowCount: 1, rows: [{ ...build }] };
      }
      if (sql.includes("UPDATE n_rp_builds") && sql.includes("lease_token_hash=$2")) {
        tokenHash = params[1]; leaseOwner = params[2]; build.status = "building"; build.attempt_count += 1; build.lease_generation = params[4];
        return { rowCount: 1, rows: [{ ...build, status: "building", attempt_count: build.attempt_count, lease_generation: params[4], lease_expires_at: new Date(Date.now() + params[3]).toISOString() }] };
      }
      if (sql.includes("UPDATE n_rp_deployments SET status='building'")) return { rowCount: 1, rows: [{ id: "deployment-1" }] };
      if (sql.includes("SET lease_token_hash=NULL")) { if (params[1] !== leaseOwner || params[2] !== tokenHash) return { rowCount: 0, rows: [] }; tokenHash = null; leaseOwner = null; return { rowCount: 1, rows: [{ id: "build-1" }] }; }
      if (sql.includes("UPDATE n_rp_builds") && sql.includes("lease_expires_at=CURRENT_TIMESTAMP")) return params[1] === leaseOwner && params[2] === tokenHash ? { rowCount: 1, rows: [{ id: "build-1", lease_generation: 1, lease_expires_at: new Date(Date.now() + 30000).toISOString() }] } : { rowCount: 0, rows: [] };
      if (sql.includes("SELECT id, lease_generation FROM n_rp_builds")) return params[1] === leaseOwner && params[2] === tokenHash ? { rowCount: 1, rows: [{ id: "build-1", lease_generation: 1 }] } : { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [] };
    },
    async connect() {
      return {
        query: async (sql, params = []) => {
          if (["BEGIN", "COMMIT", "ROLLBACK"].includes(sql)) { statements.push({ sql, params }); return { rows: [] }; }
          return pool.query(sql, params);
        },
        release() {}
      };
    }
  };
  return pool;
}

test("native build leases use hashed bearer tokens, SKIP LOCKED and bounded attempts", async () => {
  const pool = leasePool();
  const leases = createNativeBuildLeaseController(pool, { leaseTtlMs: 15000, maxAttempts: 4, claimEnabled: true });
  await leases.ensureSchema();
  const schema = pool.statements.map(x => x.sql).join("\n");
  assert.match(schema, /lease_token_hash/);
  assert.match(schema, /attempt_count/);
  assert.match(schema, /lease_generation/);
  assert.match(schema, /DEFAULT 4/);
  assert.match(schema, /WHERE status='building' AND lease_expires_at IS NULL/);
  assert.match(schema, /lease_token_hash=NULL, lease_owner=NULL, lease_expires_at=CURRENT_TIMESTAMP/);

  const claim = await leases.claimNextBuild("worker-a");
  assert.ok(pool.statements.some(x => x.sql.includes("FOR UPDATE OF b SKIP LOCKED")), "claim must use PostgreSQL row locking with SKIP LOCKED");
  const claimQuery = pool.statements.find(x => x.sql.includes("SELECT b.id, b.deployment_id"));
  assert.ok(claimQuery.sql.includes("d.status IN"), "terminal deployments must not be leased");
  assert.ok(claimQuery.sql.indexOf("LIMIT 1") < claimQuery.sql.indexOf("FOR UPDATE OF b SKIP LOCKED"), "PostgreSQL LIMIT must precede the locking clause");
  assert.equal(claim.id, "build-1");
  assert.equal(claim.status, "building");
  assert.equal(claim.workerId, "worker-a");
  assert.ok(claim.leaseToken.length >= 32);
  const claimSql = pool.statements.find(x => x.sql.includes("lease_token_hash=$2"));
  assert.notEqual(claimSql.params[1], claim.leaseToken, "only a SHA-256 token hash is persisted");

  const heartbeat = await leases.heartbeat("build-1", "worker-a", claim.leaseToken);
  assert.equal(heartbeat.id, "build-1");
  await leases.assertLease({ query: pool.query }, "build-1", "worker-a", claim.leaseToken);
  await leases.release("build-1", "worker-a", claim.leaseToken);
  const releaseSql = pool.statements.find(x => x.sql.includes("lease_owner=$2") && x.sql.includes("lease_token_hash=$3"));
  assert.ok(releaseSql, "lease release must be fenced by worker ownership and bearer-token hash");
  assert.match(releaseSql.sql, /lease_expires_at\s*>\s*CURRENT_TIMESTAMP/, "an expired worker must not release a lease");
  await assert.rejects(() => leases.heartbeat("build-1", "worker-b", claim.leaseToken), error => error.code === "N_RP_BUILD_LEASE_LOST");
  const reclaimed = await leases.claimNextBuild("worker-b");
  assert.equal(reclaimed.id, "build-1");
  assert.ok(reclaimed.lease_generation > claim.lease_generation);
  await assert.rejects(() => leases.heartbeat("build-1", "worker-a", claim.leaseToken), error => error.code === "N_RP_BUILD_LEASE_LOST");
});

test("native build lease rejects invalid worker identity and missing tokens", async () => {
  const leases = createNativeBuildLeaseController(leasePool(), { claimEnabled: true });
  await assert.rejects(() => leases.claimNextBuild("x"), error => error.code === "N_RP_INVALID_BUILD_WORKER");
  await assert.rejects(() => leases.heartbeat("build-1", "worker-a", "short"), error => error.code === "N_RP_BUILD_LEASE_INVALID");
});

test("native build claims fail closed unless explicitly enabled", async () => {
  const leases = createNativeBuildLeaseController(leasePool());
  await assert.rejects(() => leases.claimNextBuild("worker-disabled"), error => error.code === "N_RP_BUILD_CLAIM_DISABLED" && error.status === 503);
  assert.equal(leases.claimEnabled, false);
});


test("native build lease generation increments without JavaScript number precision loss", async () => {
  const pool = leasePool("9007199254740992");
  const leases = createNativeBuildLeaseController(pool, { claimEnabled: true });
  const claim = await leases.claimNextBuild("worker-precision");
  assert.equal(claim.lease_generation, "9007199254740993");
});

test("native build lease generation fails closed at PostgreSQL BIGINT exhaustion", async () => {
  const pool = leasePool("9223372036854775807");
  const leases = createNativeBuildLeaseController(pool, { claimEnabled: true });
  await assert.rejects(
    () => leases.claimNextBuild("worker-overflow"),
    error => error.code === "N_RP_BUILD_LEASE_GENERATION_INVALID" && error.status === 409
  );
  assert.equal(pool.statements.some(item => item.sql.includes("lease_token_hash=$2")), false);
});


test("exhausted lease cleanup cannot overwrite a deployment that left the build lifecycle", async () => {
  const statements = [];
  const client = {
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes("SELECT b.id, b.deployment_id") && sql.includes("attempt_count >= b.max_attempts")) {
        return { rowCount: 1, rows: [{ id: "build-expired", deployment_id: "deployment-advanced", service_id: "service-1", attempt_count: 3, max_attempts: 3 }] };
      }
      if (sql.includes("UPDATE n_rp_deployments SET status='failed'")) return { rowCount: 0, rows: [] };
      return { rowCount: 1, rows: [] };
    },
    release() {}
  };
  const pool = {
    async query(sql, params) { return client.query(sql, params); },
    async connect() {
      return { ...client, query: client.query.bind(client) };
    }
  };
  const leases = createNativeBuildLeaseController(pool, { claimEnabled: true });
  await assert.rejects(
    () => leases.failExhaustedBuilds(),
    error => error.code === "N_RP_DEPLOYMENT_STATE_CONFLICT" && error.status === 409
  );
  assert.ok(statements.some(item => item.sql === "ROLLBACK"));
  const guardedUpdate = statements.find(item => item.sql.includes("UPDATE n_rp_deployments SET status='failed'"));
  assert.match(guardedUpdate.sql, /status IN \\('queued','building'\\)/);
});


test("native build claim rejects corrupt persisted attempt counters before issuing a lease", async () => {
  const pool = leasePool();
  const originalQuery = pool.query.bind(pool);
  pool.query = async (sql, params = []) => {
    const result = await originalQuery(sql, params);
    if (sql.includes("SELECT b.id, b.deployment_id") && result.rowCount) {
      result.rows[0].attempt_count = -1;
      result.rows[0].max_attempts = 3;
    }
    return result;
  };
  const leases = createNativeBuildLeaseController(pool, { claimEnabled: true });
  await assert.rejects(
    () => leases.claimNextBuild("worker-corrupt"),
    error => error.code === "N_RP_BUILD_ATTEMPT_BUDGET_INVALID" && error.status === 409
  );
  assert.equal(pool.statements.some(item => item.sql.includes("lease_token_hash=$2")), false);
});

test("native exhausted-build cleanup rejects corrupt attempt counters and rolls back", async () => {
  const statements = [];
  const client = {
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes("SELECT b.id, b.deployment_id") && sql.includes("attempt_count >= b.max_attempts")) {
        return { rowCount: 1, rows: [{ id: "build-corrupt", deployment_id: "deployment-1", service_id: "service-1", attempt_count: 2, max_attempts: 3 }] };
      }
      return { rowCount: 1, rows: [] };
    },
    release() {}
  };
  const pool = {
    async query(sql, params) { return client.query(sql, params); },
    async connect() { return { ...client, query: client.query.bind(client) }; }
  };
  const leases = createNativeBuildLeaseController(pool, { claimEnabled: true });
  await assert.rejects(
    () => leases.failExhaustedBuilds(),
    error => error.code === "N_RP_BUILD_ATTEMPT_BUDGET_INVALID" && error.status === 409
  );
  assert.ok(statements.some(item => item.sql === "ROLLBACK"));
  assert.equal(statements.some(item => item.sql.includes("SET status='failed'")), false);
});
