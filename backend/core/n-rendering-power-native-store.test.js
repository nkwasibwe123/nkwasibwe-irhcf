"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { createNativeNRenderingPowerStore } = require("./n-rendering-power-native-store");
const { createNativeProviderRegistry } = require("./n-rendering-power-native-providers");

function fakePool({ projectExists = true, environmentExists = true } = {}) {
  const statements = [];
  const deployments = [];
  const builds = [];
  const releases = [];
  const pool = {
    statements,
    async query(sql, params = []) {
      statements.push({ sql, params });
      if (sql.includes("SELECT s.id, s.environment_id, s.spec, s.spec_version, p.id AS project_id")) return { rowCount: 1, rows: [{ id: params[0], project_id: "project-1", spec: { name: "service-1", type: "web", runtime: "node" }, spec_version: 1 }] };
      if (sql.includes("SELECT d.artifact_digest, s.spec FROM n_rp_deployments")) {
        const row = deployments.find(d => d.id === params[0]);
        return { rowCount: row ? 1 : 0, rows: row ? [{ artifact_digest: row.artifact_digest, spec: { healthCheckPath: "/health" } }] : [] };
      }
      if (sql.includes("SELECT id, runtime_provider_id, endpoint, artifact_digest FROM n_rp_releases WHERE id=$1 FOR UPDATE")) {
        const row = releases.find(r => r.id === params[0]);
        return { rowCount: row ? 1 : 0, rows: row ? [{ id: row.id, runtime_provider_id: row.runtime_provider_id, endpoint: row.endpoint, artifact_digest: row.artifact_digest }] : [] };
      }
      if (sql.includes("UPDATE n_rp_releases SET status=$3")) {
        const row = releases.find(r => r.id === params[0] && r.status === params[1]);
        if (!row) return { rowCount: 0, rows: [] };
        row.status = params[2]; row.runtime_provider_id = params[3] || row.runtime_provider_id; row.endpoint = params[4] || row.endpoint;
        return { rowCount: 1, rows: [{ ...row }] };
      }
      if (sql.includes("INSERT INTO n_rp_releases")) {
        const row = { id: params[0], deployment_id: params[1], service_id: params[2], artifact_digest: params[3], health_check_path: params[4], status: "queued" };
        releases.push(row); return { rowCount: 1, rows: [row] };
      }
      if (sql.includes("FROM n_rp_releases r JOIN n_rp_deployments d") && sql.includes("WHERE p.owner_user_id=$1 AND d.id=$2")) {
        const row = releases.find(r => r.deployment_id === params[1]); return { rows: row ? [{ ...row }] : [] };
      }
      if (sql.includes("FROM n_rp_release_events ev")) return { rows: [{ to_status: "queued", event_type: "release.queued" }] };
      if (sql.includes("SELECT EXISTS (SELECT 1 FROM n_rp_deployments current")) { const current = deployments.find(d => d.id === params[0]); const hasNewer = current ? deployments.some(d => d.service_id === current.service_id && d.revision > current.revision) : false; return { rows: [{ has_newer: hasNewer }] }; }
      if (sql.includes("FROM n_rp_deployments d LEFT JOIN n_rp_builds b")) {
        const found = deployments.find(d => d.service_id === params[0] && d.idempotency_key === params[1]);
        const build = found && builds.find(b => b.deployment_id === found.id);
        return { rowCount: found ? 1 : 0, rows: found ? [{ ...found, build_id: build?.id, build_status: build?.status, idempotentReplay: true }] : [] };
      }
      if (sql.includes("SELECT COALESCE(MAX(revision)")) return { rows: [{ revision: String(deployments.filter(d => d.service_id === params[0]).length + 1) }] };
      if (sql.includes("INSERT INTO n_rp_builds")) {
        const row = { id: params[0], deployment_id: params[1], source_revision: params[2], spec_snapshot: params[3], spec_version_snapshot: params[4], status: "queued" };
        builds.push(row); return { rowCount: 1, rows: [row] };
      }
      if (sql.includes("SELECT source_revision FROM n_rp_builds")) { const row = builds.find(b => b.id === params[0] && b.status === "building"); return { rowCount: row ? 1 : 0, rows: row ? [{ source_revision: row.source_revision }] : [] }; }
      if (sql.includes("UPDATE n_rp_builds SET status=$3")) {
        const row = builds.find(b => b.id === params[0] && b.status === params[1]);
        if (!row) return { rowCount: 0, rows: [] };
        row.status = params[2]; return { rowCount: 1, rows: [{ id: row.id, deployment_id: row.deployment_id, status: row.status }] };
      }
      if (sql.includes("UPDATE n_rp_builds SET status='succeeded'")) {
        const row = builds.find(b => b.id === params[0] && b.status === "building");
        if (!row) return { rowCount: 0, rows: [] };
        row.status = "succeeded"; return { rowCount: 1, rows: [{ id: row.id, deployment_id: row.deployment_id, status: row.status, artifact_digest: params[2], artifact_reference: params[3], sbom_digest: params[4] }] };
      }
      if (sql.includes("FROM n_rp_builds b JOIN n_rp_deployments d") && sql.includes("WHERE p.owner_user_id=$1 AND d.id=$2")) {
        const row = builds.find(b => b.deployment_id === params[1]);
        return { rows: row ? [{ ...row }] : [] };
      }
      if (sql.includes("SELECT COUNT(*)::int AS count FROM n_rp_builds WHERE status='queued'")) return { rows: [{ count: builds.filter(build => build.status === "queued").length }] };
      if (sql.includes("FROM n_rp_builds b JOIN n_rp_deployments d") && sql.includes("WHERE b.status='queued'")) return { rows: builds.filter(b => b.status === "queued") };
      if (sql.includes("INSERT INTO n_rp_deployments")) {
        const row = { id: params[0], service_id: params[1], revision: params[2], idempotency_key: params[3], source_revision: params[4], spec_version_snapshot: params[5], status: "queued", created_at: new Date().toISOString(), updated_at: new Date().toISOString() };
        deployments.push(row); return { rowCount: 1, rows: [row] };
      }
      if (sql.includes("UPDATE n_rp_deployments SET status=$3")) {
        const row = deployments.find(d => d.id === params[0] && d.status === params[1]);
        if (!row) return { rowCount: 0, rows: [] };
        row.status = params[2]; return { rowCount: 1, rows: [{ id: row.id, service_id: row.service_id, revision: row.revision, status: row.status }] };
      }
      if (sql.includes("UPDATE n_rp_deployments SET status=$2") && sql.includes("status='deploying'")) {
        const row = deployments.find(d => d.id === params[0] && d.status === "deploying");
        if (!row) return { rowCount: 0, rows: [] };
        row.status = params[1]; return { rowCount: 1, rows: [{ id: row.id, service_id: row.service_id }] };
      }
      if (sql.includes("UPDATE n_rp_deployments SET status=$2")) {
        const row = deployments.find(d => d.id === params[0] && ["queued", "building"].includes(d.status));
        if (!row) return { rowCount: 0, rows: [] };
        row.status = params[1]; return { rowCount: 1, rows: [{ id: row.id, service_id: row.service_id, revision: row.revision, status: row.status }] };
      }
      if (sql.includes("UPDATE n_rp_deployments SET status='built'")) {
        const row = deployments.find(d => d.id === params[0] && d.status === "building");
        if (!row) return { rowCount: 0, rows: [] };
        row.status = "built"; row.artifact_digest = params[1]; return { rowCount: 1, rows: [{ id: row.id, service_id: row.service_id }] };
      }
      if (sql.includes("FROM n_rp_deployments d JOIN n_rp_services s") && sql.includes("ORDER BY d.revision DESC")) return { rows: deployments.filter(d => d.service_id === params[1]).map(d => ({ id: d.id, service_id: d.service_id, revision: d.revision, status: d.status })) };
      if (sql.includes("FROM n_rp_deployment_events ev")) return { rows: [] };
      if (sql.includes("FROM n_rp_deployments d JOIN n_rp_services s") && sql.includes("d.id=$2")) return { rows: deployments.filter(d => d.id === params[1]) };
      if (sql.includes("FROM n_rp_projects WHERE id=")) return { rowCount: projectExists ? 1 : 0, rows: projectExists ? [{ id: params[0] }] : [] };
      if (sql.includes("FROM n_rp_environments e JOIN n_rp_projects")) return { rowCount: environmentExists ? 1 : 0, rows: environmentExists ? [{ id: params[0], project_id: "project-1" }] : [] };
      if (sql.includes("SELECT id, slug, name, created_at, updated_at")) return { rows: [{ id: "project-1", slug: "irhcf", name: "IRHCF" }] };
      if (sql.includes("SELECT e.id, e.project_id, e.name")) return { rows: [{ id: "env-1", project_id: params[1], name: "production" }] };
      if (sql.includes("SELECT s.id, s.environment_id")) return { rows: [{ id: "service-1", environment_id: params[1], lifecycle_state: "spec_saved" }] };
      if (sql.includes("INSERT INTO n_rp_projects")) return { rows: [{ id: params[0], slug: params[2], name: params[3] }] };
      if (sql.includes("INSERT INTO n_rp_environments")) return { rows: [{ id: params[0], project_id: params[1], name: params[2] }] };
      if (sql.includes("INSERT INTO n_rp_services")) return { rows: [{ id: params[0], environment_id: params[1], name: params[2], service_type: params[3], runtime: params[4], lifecycle_state: "spec_saved" }] };
      return { rows: [], rowCount: 1 };
    },
    async connect() {
      return {
        query: async (sql, params = []) => {
          if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") { statements.push({ sql, params }); return { rows: [] }; }
          return pool.query(sql, params);
        },
        release() { statements.push({ sql: "RELEASE" }); }
      };
    }
  };
  pool.__builds = builds;
  pool.__deployments = deployments;
  return pool;
}

function testProvenance(builderId, sourceRevision) {
  return { builderId, sourceRevision, keyId: "test-build-key", issuedAt: new Date().toISOString(), signature: "A".repeat(86) };
}

function makeStore(pool, provenanceVerifierEnabled = true) {
  const leases = new Map();
  let counter = 0;
  const controller = {
    async ensureSchema() {},
    async claimNextBuild(workerId) {
      const build = pool.__builds.find(item => item.status === "queued");
      if (!build) return null;
      const deployment = pool.__deployments.find(item => item.id === build.deployment_id);
      if (!deployment || deployment.status !== "queued") return null;
      const leaseToken = "test-lease-token-" + (++counter).toString().padStart(24, "0");
      build.status = "building";
      deployment.status = "building";
      leases.set(build.id, { workerId, leaseToken });
      return { id: build.id, deployment_id: build.deployment_id, status: "building", workerId, leaseToken, lease_generation: counter };
    },
    async assertLease(_client, buildId, workerId, leaseToken) {
      if (typeof leaseToken !== "string" || leaseToken.length < 32) throw Object.assign(new Error("Invalid lease token."), { code: "N_RP_BUILD_LEASE_INVALID" });
      if (typeof workerId !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9._:-]{2,127}$/.test(workerId)) throw Object.assign(new Error("Invalid worker identity."), { code: "N_RP_INVALID_BUILD_WORKER" });
      const current = leases.get(buildId);
      if (!current || current.workerId !== workerId || current.leaseToken !== leaseToken) {
        throw Object.assign(new Error("Build lease lost."), { status: 409, code: "N_RP_BUILD_LEASE_LOST" });
      }
      return { id: buildId };
    },
    async heartbeat(buildId, workerId, leaseToken) {
      await this.assertLease(null, buildId, workerId, leaseToken);
      return { id: buildId };
    },
    async release(buildId, workerId, leaseToken) {
      await this.assertLease(null, buildId, workerId, leaseToken);
      leases.delete(buildId);
      return { released: true, buildId };
    },
    async failExhaustedBuilds() { return { failed: 0, buildIds: [] }; }
  };
  const verifyBuildProvenance = provenanceVerifierEnabled ? Object.assign(() => true, { configured: true }) : undefined;
  return createNativeNRenderingPowerStore(pool, { buildLeaseController: controller, verifyBuildProvenance });
}

test("native store keeps build claims disabled unless explicitly enabled by trusted configuration", async () => {
  const store = createNativeNRenderingPowerStore(fakePool());
  await assert.rejects(
    () => store.claimNextBuild("production-worker"),
    error => error.code === "N_RP_BUILD_CLAIM_DISABLED" && error.status === 503
  );
});

test("native store creates additive owner-scoped schema and indexes", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  await store.ensureSchema();
  const sql = pool.statements.map(x => x.sql).join("\n");
  for (const table of ["n_rp_projects", "n_rp_environments", "n_rp_services", "n_rp_deployments", "n_rp_deployment_events", "n_rp_builds", "n_rp_build_events", "n_rp_audit_events"]) assert.ok(sql.includes(table));
  assert.match(sql, /CREATE TABLE IF NOT EXISTS/);
});

test("native deployment, release and build mutation identifiers are validated before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const hostile = { toString() { throw new Error("coercion must not run"); }, valueOf() { throw new Error("coercion must not run"); } };
  const boxed = new String("resource-1");
  const calls = [
    [() => store.transitionDeployment(hostile, "queued", "cancelled"), "N_RP_INVALID_DEPLOYMENT_ID"],
    [() => store.transitionDeployment(boxed, "queued", "cancelled"), "N_RP_INVALID_DEPLOYMENT_ID"],
    [() => store.transitionRelease(hostile, "queued", "stopped"), "N_RP_INVALID_RELEASE_ID"],
    [() => store.transitionRelease(boxed, "queued", "stopped"), "N_RP_INVALID_RELEASE_ID"],
    [() => store.transitionBuild(hostile, "queued", "cancelled"), "N_RP_INVALID_BUILD_ID"],
    [() => store.transitionBuild(boxed, "queued", "cancelled"), "N_RP_INVALID_BUILD_ID"],
    [() => store.recordBuildArtifact(hostile, null), "N_RP_INVALID_BUILD_ID"],
    [() => store.recordBuildArtifact(boxed, null), "N_RP_INVALID_BUILD_ID"],
    [() => store.cancelBuildRequest("7", hostile), "N_RP_INVALID_DEPLOYMENT_ID"],
    [() => store.cancelBuildRequest("7", boxed), "N_RP_INVALID_DEPLOYMENT_ID"]
  ];
  for (const [call, code] of calls) await assert.rejects(call, error => error.status === 400 && error.code === code);
  assert.equal(pool.statements.length, 0, "invalid deployment/release/build identifiers must be rejected before database access");
});

test("native project and environment identifiers are validated before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const hostile = { toString() { throw new Error("coercion must not run"); }, valueOf() { throw new Error("coercion must not run"); } };
  const boxed = new String("resource-1");
  const calls = [
    [() => store.listAuditEvents("7", hostile), "N_RP_INVALID_PROJECT_ID"],
    [() => store.listAuditEvents("7", boxed), "N_RP_INVALID_PROJECT_ID"],
    [() => store.createEnvironment("7", hostile, { name: "production" }), "N_RP_INVALID_PROJECT_ID"],
    [() => store.listEnvironments("7", hostile), "N_RP_INVALID_PROJECT_ID"],
    [() => store.createService("7", hostile, { name: "api", type: "web", runtime: "node" }), "N_RP_INVALID_ENVIRONMENT_ID"],
    [() => store.listServices("7", hostile), "N_RP_INVALID_ENVIRONMENT_ID"],
    [() => store.getService("7", hostile), "N_RP_INVALID_SERVICE_ID"]
  ];
  for (const [call, code] of calls) await assert.rejects(call, error => error.status === 400 && error.code === code);
  assert.equal(pool.statements.length, 0, "invalid project/environment/service identifiers must be rejected before database access");
});
test("native store persists project, environment and service specification in transactions", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const project = await store.createProject("7", { slug: "irhcf", name: "IRHCF" });
  assert.equal(project.slug, "irhcf");
  const env = await store.createEnvironment("7", project.id, { name: "production" });
  assert.equal(env.name, "production");
  const service = await store.createService("7", env.id, { name: "api", type: "web", runtime: "node" });
  assert.equal(service.lifecycle_state, "spec_saved");
  assert.equal(pool.statements.filter(x => x.sql === "BEGIN").length, 3);
  assert.equal(pool.statements.filter(x => x.sql === "COMMIT").length, 3);
  assert.ok(pool.statements.some(x => x.sql.includes("service.spec_saved")));
});

test("native store rejects invalid identities and prevents cross-owner project access", async () => {
  const pool = fakePool({ projectExists: false });
  const store = makeStore(pool);
  await assert.rejects(() => store.listProjects("not-an-id"), /owner identity is invalid/i);
  await assert.rejects(() => store.createProject("7", { slug: "Bad Slug", name: "bad" }), /valid slug/i);
  await assert.rejects(() => store.createEnvironment("7", "foreign-project", { name: "production" }), error => error.code === "N_RP_PROJECT_NOT_FOUND");
  assert.ok(pool.statements.some(x => x.sql === "ROLLBACK"));
});

test("native store scopes all resource listings by authenticated owner", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  await store.listProjects("9");
  await store.listEnvironments("9", "project-1");
  await store.listServices("9", "env-1");
  const selects = pool.statements.filter(x => x.sql.startsWith("SELECT"));
  assert.equal(selects.length, 3);
  assert.ok(selects.every(x => x.params[0] === 9));
});


test("native deployment requests are durable, sequential and idempotent", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const first = await store.createDeployment("7", "service-1", "request-key-0001", "main-abc123");
  const replay = await store.createDeployment("7", "service-1", "request-key-0001", "main-abc123");
  const second = await store.createDeployment("7", "service-1", "request-key-0002", "main-def456");
  assert.equal(first.revision, 1);
  assert.equal(first.status, "queued");
  assert.equal(first.idempotentReplay, false);
  assert.ok(first.build_id);
  assert.equal(first.build_status, "queued");
  assert.equal(replay.id, first.id);
  assert.equal(replay.idempotentReplay, true);
  assert.equal(replay.build_id, first.build_id);
  assert.equal(second.revision, 2);
  assert.ok(pool.statements.some(x => x.sql.includes("deployment.queued")));
  const deploymentInsert = pool.statements.find(x => x.sql.includes("INSERT INTO n_rp_deployments") && x.sql.includes("spec_version_snapshot"));
  assert.ok(deploymentInsert, "deployment insert must persist spec version snapshot");
  const buildInsert = pool.statements.find(x => x.sql.includes("INSERT INTO n_rp_builds") && x.sql.includes("spec_version_snapshot"));
  assert.ok(buildInsert, "build insert must persist spec version snapshot");
});

test("native deployment state transitions use compare-and-set and reject illegal transitions", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const deployment = await store.createDeployment("7", "service-1", "request-key-0003");
  await assert.rejects(() => store.transitionDeployment(deployment.id, "queued", "building"), error => error.code === "N_RP_INVALID_DEPLOYMENT_TRANSITION");
  const build = await store.getBuild("7", deployment.id);
  const lease = await store.claimNextBuild("unit-worker-1");
  const digest = "sha256:" + "9".repeat(64);
  await store.recordBuildArtifact(build.id, { digest, reference: "registry.local/nkwasibwe/api@" + digest, builderProviderId: "local-builder", provenance: testProvenance("local-builder", null) }, lease);
  const deploying = await store.transitionDeployment(deployment.id, "built", "deploying", { controller: "test" });
  assert.equal(deploying.status, "deploying");
  await assert.rejects(() => store.transitionDeployment(deployment.id, "built", "live"), error => error.code === "N_RP_INVALID_DEPLOYMENT_TRANSITION");
  await assert.rejects(() => store.transitionDeployment(deployment.id, "built", "deploying"), error => error.code === "N_RP_DEPLOYMENT_STATE_CONFLICT");
});

test("native deployment idempotency keys and source revisions are validated", async () => {
  const store = makeStore(fakePool());
  await assert.rejects(() => store.createDeployment("7", "service-1", "short"), error => error.code === "N_RP_INVALID_IDEMPOTENCY_KEY");
  await assert.rejects(() => store.createDeployment("7", "service-1", "valid-key-0001", "bad revision!"), error => error.code === "N_RP_INVALID_SOURCE_REVISION");
});


test("native build queue depth is counted exactly rather than capped by queue listing", async () => {
  const store = makeStore(fakePool());
  const first = await store.createDeployment("7", "service-1", "count-queue-key-001");
  await store.createDeployment("7", "service-1", "count-queue-key-002");
  assert.equal(await store.countQueuedBuilds(), 2);
  const lease = await store.claimNextBuild("queue-counter-worker");
  assert.equal(lease.deployment_id, first.id);
  assert.equal(await store.countQueuedBuilds(), 1);
});

test("native build queue is durable and rejects invalid state transitions and artifact metadata", async () => {
  const store = makeStore(fakePool());
  const deployment = await store.createDeployment("7", "service-1", "build-key-0001", "main-abc123");
  const build = await store.getBuild("7", deployment.id);
  assert.equal(build.status, "queued");
  assert.equal(build.source_revision, "main-abc123");
  assert.equal((await store.listQueuedBuilds()).length, 1);
  await assert.rejects(() => store.transitionBuild(build.id, "queued", "succeeded"), error => error.code === "N_RP_INVALID_BUILD_TRANSITION");
  await assert.rejects(() => store.transitionBuild(build.id, "queued", "building", { worker: "unit-test" }), error => error.code === "N_RP_INVALID_BUILD_TRANSITION");
  const lease = await store.claimNextBuild("unit-worker-2");
  await assert.rejects(() => store.recordBuildArtifact(build.id, { digest: "sha256:bad", reference: "invalid", builderProviderId: "local-builder", provenance: {} }), error => error.code === "N_RP_INVALID_BUILD_ARTIFACT");
  const digest = "sha256:" + "a".repeat(64);
  const result = await store.recordBuildArtifact(build.id, {
    digest,
    reference: "registry.local/nkwasibwe/api@" + digest,
    builderProviderId: "local-builder",
    sbomDigest: "sha256:" + "b".repeat(64),
    provenance: testProvenance("local-builder", "main-abc123")
  }, lease);
  assert.equal(result.status, "succeeded");
  assert.equal(result.artifact_digest, digest);
});


test("native build artifacts reject unserializable provenance metadata without crashing", async () => {
  const store = makeStore(fakePool());
  const deployment = await store.createDeployment("7", "service-1", "build-provenance-cycle-01");
  const build = await store.getBuild("7", deployment.id);
  const lease = await store.claimNextBuild("provenance-cycle-worker");
  const digest = "sha256:" + "d".repeat(64);
  const provenance = testProvenance("local-builder", null);
  provenance.self = provenance;
  await assert.rejects(() => store.recordBuildArtifact(build.id, {
    digest,
    reference: "registry.local/nkwasibwe/api@" + digest,
    builderProviderId: "local-builder",
    provenance
  }, lease), error => error.code === "N_RP_INVALID_BUILD_ARTIFACT");
});

test("native store rejects accessor, symbol and unexpected artifact fields without invoking getters", async () => {
  const store = makeStore(fakePool());
  const deployment = await store.createDeployment("7", "service-1", "build-artifact-shape-01");
  const build = await store.getBuild("7", deployment.id);
  const lease = await store.claimNextBuild("artifact-shape-worker");
  const digest = "sha256:" + "7".repeat(64);
  let getterCalls = 0;
  const accessorArtifact = {
    reference: "registry.local/nkwasibwe/api@" + digest,
    builderProviderId: "local-builder",
    provenance: testProvenance("local-builder", null)
  };
  Object.defineProperty(accessorArtifact, "digest", { enumerable: true, get() { getterCalls += 1; return digest; } });
  await assert.rejects(
    () => store.recordBuildArtifact(build.id, accessorArtifact, lease),
    error => error.code === "N_RP_INVALID_BUILD_ARTIFACT" && error.status === 400
  );
  assert.equal(getterCalls, 0, "artifact getters must never execute");
  const symbolArtifact = {
    digest,
    reference: "registry.local/nkwasibwe/api@" + digest,
    builderProviderId: "local-builder",
    provenance: testProvenance("local-builder", null),
    [Symbol("unexpected")]: "blocked"
  };
  await assert.rejects(
    () => store.recordBuildArtifact(build.id, symbolArtifact, lease),
    error => error.code === "N_RP_INVALID_BUILD_ARTIFACT"
  );
  const extraProvenance = { ...testProvenance("local-builder", null), untrusted: true };
  await assert.rejects(
    () => store.recordBuildArtifact(build.id, {
      digest,
      reference: "registry.local/nkwasibwe/api@" + digest,
      builderProviderId: "local-builder",
      provenance: extraProvenance
    }, lease),
    error => error.code === "N_RP_INVALID_BUILD_ARTIFACT"
  );
});

test("native build artifacts fail closed when signed provenance verification is not configured", async () => {
  const store = makeStore(fakePool(), false);
  const deployment = await store.createDeployment("7", "service-1", "build-provenance-key-01");
  const build = await store.getBuild("7", deployment.id);
  const lease = await store.claimNextBuild("provenance-worker");
  const digest = "sha256:" + "f".repeat(64);
  await assert.rejects(() => store.recordBuildArtifact(build.id, {
    digest,
    reference: "registry.local/nkwasibwe/api@" + digest,
    builderProviderId: "local-builder",
    provenance: testProvenance("local-builder", null)
  }, lease), error => error.code === "N_RP_BUILD_PROVENANCE_VERIFIER_NOT_CONFIGURED" && error.status === 503);
});

test("native build artifacts enforce digest binding, source provenance and secret-free metadata", async () => {
  const store = makeStore(fakePool());
  const deployment = await store.createDeployment("7", "service-1", "build-key-0002", "main-abc123");
  const build = await store.getBuild("7", deployment.id);
  const lease = await store.claimNextBuild("unit-worker-3");
  const digest = "sha256:" + "e".repeat(64);
  await assert.rejects(() => store.recordBuildArtifact(build.id, {
    digest, reference: "registry.local/nkwasibwe/api@sha256:" + "f".repeat(64),
    builderProviderId: "local-builder", provenance: testProvenance("local-builder", "main-abc123")
  }, lease), error => error.code === "N_RP_INVALID_BUILD_ARTIFACT");
  await assert.rejects(() => store.recordBuildArtifact(build.id, {
    digest, reference: "registry.local/nkwasibwe/api@" + digest,
    builderProviderId: "local-builder", provenance: testProvenance("local-builder", "other-commit")
  }, lease), error => error.code === "N_RP_BUILD_PROVENANCE_MISMATCH");
  await assert.rejects(() => store.recordBuildArtifact(build.id, {
    digest, reference: "registry.local/nkwasibwe/api@" + digest,
    builderProviderId: "local-builder", provenance: { ...testProvenance("local-builder", "main-abc123"), apiToken: "must-not-persist" }
  }, lease), error => error.code === "N_RP_INVALID_BUILD_ARTIFACT");
});


test("older deployment revisions cannot be promoted after a newer request exists", async () => {
  const store = makeStore(fakePool());
  const first = await store.createDeployment("7", "service-1", "ordered-key-0001");
  const firstBuild = await store.getBuild("7", first.id);
  const lease = await store.claimNextBuild("unit-worker-4");
  const digest = "sha256:" + "1".repeat(64);
  await store.recordBuildArtifact(firstBuild.id, { digest, reference: "registry.local/nkwasibwe/api@" + digest, builderProviderId: "local-builder", provenance: testProvenance("local-builder", null) }, lease);
  await store.createDeployment("7", "service-1", "ordered-key-0002");
  await assert.rejects(() => store.transitionDeployment(first.id, "built", "deploying"), error => error.code === "N_RP_DEPLOYMENT_SUPERSEDED");
});


test("native build failure transitions require the active lease and atomically revoke it", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const deployment = await store.createDeployment("7", "service-1", "lease-failure-key-001");
  const build = await store.getBuild("7", deployment.id);
  const lease = await store.claimNextBuild("failure-worker");
  await assert.rejects(
    () => store.transitionBuild(build.id, "building", "failed", { reason: "builder_error" }, { workerId: "failure-worker" }),
    error => error.code === "N_RP_BUILD_LEASE_INVALID"
  );
  await assert.rejects(
    () => store.transitionBuild(build.id, "building", "failed", { reason: "builder_error" }, { workerId: "different-worker", leaseToken: lease.leaseToken }),
    error => error.code === "N_RP_BUILD_LEASE_LOST"
  );
  const result = await store.transitionBuild(build.id, "building", "failed", { reason: "builder_error" }, lease);
  assert.equal(result.status, "failed");
  const update = pool.statements.find(entry => entry.sql.includes("UPDATE n_rp_builds SET status=$3"));
  assert.match(update.sql, /lease_token_hash=NULL/);
  assert.match(update.sql, /lease_owner=NULL/);
  assert.match(update.sql, /lease_expires_at=NULL/);
});

test("native release state machine requires provider-issued health attestation bound to exact release", async () => {
  const store = makeStore(fakePool());
  const registry = createNativeProviderRegistry();
  let healthy = true;
  registry.register("runtime", {
    id: "local-runtime", costClass: "zero-cost-local", isolationVerified: true,
    deploy() {}, inspect() {}, stop() {},
    healthCheck: async () => ({ healthy, statusCode: healthy ? 200 : 503, latencyMs: 15 })
  });
  const deployment = await store.createDeployment("7", "service-1", "release-key-0001");
  const build = await store.getBuild("7", deployment.id);
  const lease = await store.claimNextBuild("unit-worker-5");
  const digest = "sha256:" + "8".repeat(64);
  await store.recordBuildArtifact(build.id, { digest, reference: "registry.local/nkwasibwe/api@" + digest, builderProviderId: "local-builder", provenance: testProvenance("local-builder", null) }, lease);
  await store.transitionDeployment(deployment.id, "built", "deploying");
  const release = await store.getRelease("7", deployment.id);
  await assert.rejects(() => store.transitionRelease(release.id, "queued", "starting", { runtimeProviderId: "local-runtime", endpoint: "https://user:pass@host" }), error => error.code === "N_RP_INVALID_RUNTIME_ENDPOINT");
  const starting = await store.transitionRelease(release.id, "queued", "starting", { runtimeProviderId: "local-runtime", endpoint: "http://api.internal:3000" });
  assert.equal(starting.status, "starting");
  await assert.rejects(() => store.transitionRelease(release.id, "starting", "healthy", { healthCheck: { healthy: true, statusCode: 200 } }), error => error.code === "N_RP_INVALID_HEALTH_ATTESTATION");
  healthy = false;
  const failedAttestation = await registry.checkReleaseHealth("local-runtime", { releaseId: release.id, endpoint: starting.endpoint, artifactDigest: digest, healthCheckPath: "/health" });
  await assert.rejects(() => store.transitionRelease(release.id, "starting", "healthy", { healthAttestation: failedAttestation }), error => error.code === "N_RP_HEALTH_STATE_MISMATCH");
  healthy = true;
  const attestation = await registry.checkReleaseHealth("local-runtime", { releaseId: release.id, endpoint: starting.endpoint, artifactDigest: digest, healthCheckPath: "/health" });
  const promoted = await store.transitionRelease(release.id, "starting", "healthy", { healthAttestation: attestation });
  assert.equal(promoted.status, "healthy");
  await assert.rejects(() => store.transitionRelease(release.id, "healthy", "unhealthy", { healthAttestation: attestation }), error => error.code === "N_RP_HEALTH_ATTESTATION_REPLAYED");
});






test("native build completion rejects missing or stale worker leases", async () => {
  const store = makeStore(fakePool());
  const deployment = await store.createDeployment("7", "service-1", "lease-fence-key-001");
  const build = await store.getBuild("7", deployment.id);
  const lease = await store.claimNextBuild("authorized-worker");
  const digest = "sha256:" + "c".repeat(64);
  const artifact = { digest, reference: "registry.local/nkwasibwe/api@" + digest, builderProviderId: "local-builder", provenance: testProvenance("local-builder", null) };
  await assert.rejects(() => store.recordBuildArtifact(build.id, artifact), error => error.code === "N_RP_BUILD_LEASE_INVALID");
  await assert.rejects(() => store.recordBuildArtifact(build.id, artifact, { workerId: "other-worker", leaseToken: lease.leaseToken }), error => error.code === "N_RP_BUILD_LEASE_LOST");
  await store.recordBuildArtifact(build.id, artifact, lease);
});

test("native secret store fails closed when its encryption key is absent", async () => {
  const previous = process.env.N_RP_SECRET_ENCRYPTION_KEY;
  delete process.env.N_RP_SECRET_ENCRYPTION_KEY;
  try {
    const store = makeStore(fakePool());
    await assert.rejects(
      () => store.putServiceSecret("7", "service-1", "API_TOKEN", "must-not-be-stored"),
      error => error.code === "N_RP_SECRET_VAULT_NOT_CONFIGURED" && error.status === 503
    );
  } finally {
    if (previous === undefined) delete process.env.N_RP_SECRET_ENCRYPTION_KEY;
    else process.env.N_RP_SECRET_ENCRYPTION_KEY = previous;
  }
});


test("native read-only lookups reject malformed identifiers before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const hostile = { toString() { throw new Error("coercion must not run"); }, valueOf() { throw new Error("coercion must not run"); } };
  const boxed = new String("service-1");
  const calls = [
    () => store.listServiceSpecRevisions("7", hostile),
    () => store.listServiceSpecRevisions("7", boxed),
    () => store.listDeployments("7", hostile),
    () => store.listDeployments("7", boxed),
    () => store.getDeployment("7", hostile),
    () => store.getBuild("7", hostile),
    () => store.getRelease("7", hostile),
    () => store.listDeploymentEvents("7", hostile),
    () => store.listReleaseEvents("7", hostile),
    () => store.listBuildEvents("7", hostile)
  ];
  for (const call of calls) {
    await assert.rejects(call, error => error.status === 400 && ["N_RP_INVALID_SERVICE_ID", "N_RP_INVALID_DEPLOYMENT_ID"].includes(error.code));
  }
  assert.equal(pool.statements.length, 0, "invalid lookup identifiers must be rejected before database access");
});
test("native build event metadata rejects secrets, unknown fields, nested values and oversized strings", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const deployment = await store.createDeployment("7", "service-1", "build-event-meta-001");
  const build = await store.getBuild("7", deployment.id);
  const before = pool.statements.length;
  for (const metadata of [
    { apiToken: "secret-value" },
    { password: "secret-value" },
    { arbitrary: "not-allowlisted" },
    { source: { nested: "value" } },
    { reason: "Bearer abcdefghijklmnop" },
    { reason: "x".repeat(161) },
    { source: "native-build-worker", errorCode: "E".repeat(200) }
  ]) {
    await assert.rejects(
      () => store.transitionBuild(build.id, "queued", "cancelled", metadata),
      error => error.code === "N_RP_INVALID_BUILD_EVENT_METADATA" && error.status === 400
    );
  }
  assert.equal(pool.statements.length, before, "invalid metadata must be rejected before any database mutation");
});

test("native build event metadata accepts only bounded allowlisted scalar fields", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const deployment = await store.createDeployment("7", "service-1", "build-event-meta-002");
  const build = await store.getBuild("7", deployment.id);
  await store.transitionBuild(build.id, "queued", "cancelled", {
    source: "native-build-worker",
    reason: "owner_requested",
    leaseRevoked: true,
    attempt: 1,
    maxAttempts: 3
  });
  const eventInsert = pool.statements.find(x => x.sql.includes("INSERT INTO n_rp_build_events") && x.params[3] === "build.cancelled");
  assert.ok(eventInsert, "valid event metadata should be persisted");
  assert.equal(eventInsert.params[4], JSON.stringify({
    source: "native-build-worker",
    reason: "owner_requested",
    leaseRevoked: true,
    attempt: 1,
    maxAttempts: 3
  }));
});


test("native store rejects accessor-backed project and environment input without invoking getters", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let projectGetterCalls = 0;
  const project = { name: "Safe project" };
  Object.defineProperty(project, "slug", { enumerable: true, get() { projectGetterCalls++; return "unsafe-project"; } });
  const before = pool.statements.length;
  await assert.rejects(() => store.createProject("7", project), error => error.code === "N_RP_INVALID_PROJECT" && error.status === 400);
  assert.equal(projectGetterCalls, 0);
  assert.equal(pool.statements.length, before, "invalid project input must not reach the database");
  let environmentGetterCalls = 0;
  const environment = {};
  Object.defineProperty(environment, "name", { enumerable: true, get() { environmentGetterCalls++; return "production"; } });
  await assert.rejects(() => store.createEnvironment("7", "project-1", environment), error => error.code === "N_RP_INVALID_ENVIRONMENT" && error.status === 400);
  assert.equal(environmentGetterCalls, 0);
  assert.equal(pool.statements.length, before, "invalid environment input must not reach the database");
});

test("native store rejects unknown project and environment input properties", async () => {
  const store = makeStore(fakePool());
  await assert.rejects(() => store.createProject("7", { slug: "valid-project", name: "Valid", extra: true }), error => error.code === "N_RP_INVALID_PROJECT");
  await assert.rejects(() => store.createEnvironment("7", "project-1", { name: "production", extra: true }), error => error.code === "N_RP_INVALID_ENVIRONMENT");
});


test("native store rejects coercive owner identities without invoking user-controlled hooks", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let coercionCalls = 0;
  const hostileOwner = {
    valueOf() { coercionCalls++; return 7; },
    toString() { coercionCalls++; return "7"; }
  };
  const before = pool.statements.length;
  for (const owner of [hostileOwner, Object.create({ toString() { coercionCalls++; return "7"; } }), " 7", "7.0", "7e0", "0", -1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    await assert.rejects(
      () => store.listProjects(owner),
      error => error.code === "N_RP_INVALID_OWNER" && error.status === 401
    );
  }
  assert.equal(coercionCalls, 0, "owner validation must not execute caller-controlled coercion hooks");
  assert.equal(pool.statements.length, before, "invalid owner identities must be rejected before database access");
  assert.equal((await store.listProjects("7")).length, 0, "canonical decimal owner strings remain supported");
  assert.equal((await store.listProjects(7)).length, 0, "safe integer owner IDs remain supported");
});


test("native deployment creation rejects coercive idempotency keys without invoking hooks", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let coercionCalls = 0;
  const hostileKey = { toString() { coercionCalls++; return "valid-key-0001"; }, valueOf() { coercionCalls++; return "valid-key-0001"; } };
  const before = pool.statements.length;
  for (const key of [hostileKey, new String("valid-key-0001"), 123, "", " short ", "invalid key 0001"]) {
    await assert.rejects(
      () => store.createDeployment("7", "service-1", key),
      error => error.code === "N_RP_INVALID_IDEMPOTENCY_KEY" && error.status === 400
    );
  }
  assert.equal(coercionCalls, 0, "idempotency validation must not execute caller-controlled coercion hooks");
  assert.equal(pool.statements.length, before, "invalid idempotency keys must be rejected before database access");
});


test("native service secrets reject coercive names, values and service IDs before encryption or database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let coercionCalls = 0;
  const hostile = { toString() { coercionCalls++; return "API_TOKEN"; }, valueOf() { coercionCalls++; return "secret"; } };
  const before = pool.statements.length;
  for (const [serviceId, name, value, code] of [
    ["service-1", hostile, "safe-secret", "N_RP_INVALID_SECRET_NAME"],
    ["service-1", "API_TOKEN", hostile, "N_RP_INVALID_SECRET_VALUE"],
    ["service-1", "API_TOKEN", new String("secret"), "N_RP_INVALID_SECRET_VALUE"],
    ["service-1", "API_TOKEN", "", "N_RP_INVALID_SECRET_VALUE"],
    ["service-1", "API_TOKEN", "x".repeat(65537), "N_RP_INVALID_SECRET_VALUE"],
    [{ toString() { coercionCalls++; return "service-1"; } }, "API_TOKEN", "safe-secret", "N_RP_INVALID_SERVICE_ID"],
    ["service-1", "api_token", "safe-secret", "N_RP_INVALID_SECRET_NAME"]
  ]) {
    await assert.rejects(
      () => store.putServiceSecret("7", serviceId, name, value),
      error => error.code === code && error.status === 400
    );
  }
  assert.equal(coercionCalls, 0, "secret input validation must not execute caller-controlled coercion hooks");
  assert.equal(pool.statements.length, before, "invalid secret inputs must be rejected before database access");
});

test("native secret deletion rejects coercive identifiers and names before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const before = pool.statements.length;
  await assert.rejects(() => store.deleteServiceSecret("7", "service-1", new String("API_TOKEN")), error => error.code === "N_RP_INVALID_SECRET_NAME");
  await assert.rejects(() => store.deleteServiceSecret("7", { toString() { throw new Error("must not run"); } }, "API_TOKEN"), error => error.code === "N_RP_INVALID_SERVICE_ID");
  assert.equal(pool.statements.length, before);
});

test("native execution secret retrieval validates service identity before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const before = pool.statements.length;
  await assert.rejects(() => store.getServiceSecretsForExecution({ toString() { throw new Error("must not run"); } }), error => error.code === "N_RP_INVALID_SERVICE_ID");
  assert.equal(pool.statements.length, before);
});


test("native secret values reject actual NUL bytes and allow escaped printable characters", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const before = pool.statements.length;
  await assert.rejects(() => store.putServiceSecret("7", "service-1", "API_TOKEN", "abc\\0def"), error => error.code === "N_RP_INVALID_SECRET_VALUE");
  await assert.rejects(() => store.putServiceSecret("7", "service-1", "API_TOKEN", "abc\\u0000def"), error => error.code === "N_RP_INVALID_SECRET_VALUE");
  assert.equal(pool.statements.length, before);
});

test("native secret listing rejects non-primitive service identifiers before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const before = pool.statements.length;
  await assert.rejects(() => store.listServiceSecretNames("7", new String("service-1")), error => error.code === "N_RP_INVALID_SERVICE_ID");
  assert.equal(pool.statements.length, before);
});


test("native service spec updates reject invalid service identifiers before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let coercionCalls = 0;
  const hostileId = { toString() { coercionCalls++; return "service-1"; } };
  const before = pool.statements.length;
  for (const serviceId of [hostileId, new String("service-1"), "", "has spaces"]) {
    await assert.rejects(
      () => store.updateServiceSpec("7", serviceId, 1, { name: "service-1", type: "web", runtime: "node" }),
      error => error.code === "N_RP_INVALID_SERVICE_ID" && error.status === 400
    );
  }
  assert.equal(coercionCalls, 0);
  assert.equal(pool.statements.length, before, "invalid service identifiers must not reach the database");
});

test("native deployment creation rejects invalid service identifiers before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let coercionCalls = 0;
  const hostileId = { toString() { coercionCalls++; return "service-1"; } };
  const before = pool.statements.length;
  for (const serviceId of [hostileId, new String("service-1"), "", "has spaces"]) {
    await assert.rejects(
      () => store.createDeployment("7", serviceId, "deployment-key-001"),
      error => error.code === "N_RP_INVALID_SERVICE_ID" && error.status === 400
    );
  }
  assert.equal(coercionCalls, 0);
  assert.equal(pool.statements.length, before, "invalid service identifiers must not reach the database");
});


test("native rollback rejects hostile service and target deployment identifiers before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let coercionCalls = 0;
  const hostile = { toString() { coercionCalls++; return "service-1"; } };
  const before = pool.statements.length;
  for (const serviceId of [hostile, new String("service-1"), "", "bad service"]) {
    await assert.rejects(
      () => store.createRollbackDeployment("7", serviceId, "deployment-1", "rollback-key-001"),
      error => error.code === "N_RP_INVALID_SERVICE_ID" && error.status === 400
    );
  }
  for (const targetId of [hostile, new String("deployment-1"), "", "bad target"]) {
    await assert.rejects(
      () => store.createRollbackDeployment("7", "service-1", targetId, "rollback-key-001"),
      error => error.code === "N_RP_INVALID_DEPLOYMENT_ID" && error.status === 400
    );
  }
  assert.equal(coercionCalls, 0);
  assert.equal(pool.statements.length, before, "invalid identifiers must be rejected before database access");
});

test("native rollback rejects non-string idempotency keys without coercion or database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let coercionCalls = 0;
  const hostile = { toString() { coercionCalls++; return "rollback-key-001"; } };
  const before = pool.statements.length;
  for (const key of [hostile, new String("rollback-key-001"), null, 123]) {
    await assert.rejects(
      () => store.createRollbackDeployment("7", "service-1", "deployment-1", key),
      error => error.code === "N_RP_INVALID_IDEMPOTENCY_KEY" && error.status === 400
    );
  }
  assert.equal(coercionCalls, 0);
  assert.equal(pool.statements.length, before, "invalid keys must be rejected before database access");
});

test("native build and release metadata reject accessors, symbols and coercive values before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let getterCalls = 0;
  let coercionCalls = 0;
  const buildAccessor = {};
  Object.defineProperty(buildAccessor, "reason", { enumerable: true, get() { getterCalls++; return "unsafe"; } });
  const buildSymbol = { source: "worker" };
  buildSymbol[Symbol("unexpected")] = "hidden";
  const releaseAccessor = {};
  Object.defineProperty(releaseAccessor, "runtimeProviderId", { enumerable: true, get() { getterCalls++; return "provider-1"; } });
  const releaseCoercion = { runtimeProviderId: { toString() { coercionCalls++; return "provider-1"; } } };
  const before = pool.statements.length;
  await assert.rejects(
    () => store.transitionBuild("build-1", "queued", "cancelled", buildAccessor),
    error => error.code === "N_RP_INVALID_BUILD_EVENT_METADATA" && error.status === 400
  );
  await assert.rejects(
    () => store.transitionBuild("build-1", "queued", "cancelled", buildSymbol),
    error => error.code === "N_RP_INVALID_BUILD_EVENT_METADATA" && error.status === 400
  );
  await assert.rejects(
    () => store.transitionRelease("release-1", "queued", "starting", releaseAccessor),
    error => error.code === "N_RP_INVALID_RELEASE_METADATA" && error.status === 400
  );
  await assert.rejects(
    () => store.transitionRelease("release-1", "queued", "starting", releaseCoercion),
    error => error.code === "N_RP_INVALID_RELEASE_METADATA" && error.status === 400
  );
  assert.equal(getterCalls, 0, "accessor properties must never be invoked");
  assert.equal(coercionCalls, 0, "caller-defined coercion hooks must never be invoked");
  assert.equal(pool.statements.length, before, "invalid metadata must be rejected before database access");
});

test("deployment transition metadata rejects executable JSON hooks and nested accessors before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let getterCalls = 0;
  let jsonHookCalls = 0;
  const toJson = { toJSON() { jsonHookCalls++; return { hidden: true }; } };
  const nested = {};
  Object.defineProperty(nested, "value", { enumerable: true, get() { getterCalls++; return "unsafe"; } });
  const cyclic = {};
  cyclic.self = cyclic;
  const cases = [toJson, { nested }, cyclic, Object.assign(Object.create({ inherited: true }), { reason: "unsafe" })];
  for (const metadata of cases) {
    await assert.rejects(
      () => store.transitionDeployment("deployment-1", "queued", "cancelled", metadata),
      error => error.status === 400 && error.code === "N_RP_INVALID_DEPLOYMENT_EVENT_METADATA"
    );
  }
  assert.equal(getterCalls, 0, "nested accessors must never be invoked");
  assert.equal(jsonHookCalls, 0, "toJSON hooks must never be invoked");
  assert.equal(pool.statements.length, 0, "unsafe metadata must be rejected before transaction/database access");
});

test("build lease inputs reject accessors and coercive worker identities before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let getterCalls = 0;
  const hostile = {};
  Object.defineProperty(hostile, "workerId", { enumerable: true, get() { getterCalls++; return "worker-123"; } });
  Object.defineProperty(hostile, "leaseToken", { enumerable: true, value: "L".repeat(48) });
  const invalid = [
    hostile,
    { workerId: new String("worker-123"), leaseToken: "L".repeat(48) },
    { workerId: "worker-123", leaseToken: "short" },
    Object.assign(Object.create({ inherited: true }), { workerId: "worker-123", leaseToken: "L".repeat(48) })
  ];
  for (const lease of invalid) {
    await assert.rejects(
      () => store.transitionBuild("build-1", "building", "failed", {}, lease),
      error => error.status === 401 && error.code === "N_RP_BUILD_LEASE_INVALID"
    );
  }
  assert.equal(getterCalls, 0, "lease getters must not execute");
  assert.equal(pool.statements.length, 0, "invalid lease input must be rejected before transaction/database access");
});


test("native release and artifact records are snapshotted without invoking proxy get traps", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let getTrapCalls = 0;
  const releaseTarget = { runtimeProviderId: 7 };
  const release = new Proxy(releaseTarget, {
    get() { getTrapCalls++; throw new Error("proxy get trap must not run"); }
  });
  const provenance = {
    builderId: "builder-123",
    sourceRevision: "revision-123",
    keyId: "key-123",
    issuedAt: "2027-01-02T00:00:00.000Z",
    signature: "A".repeat(86)
  };
  const artifactTarget = {
    digest: 7,
    reference: "registry.example/app@sha256:" + "a".repeat(64),
    builderProviderId: "builder-123",
    provenance
  };
  const artifact = new Proxy(artifactTarget, {
    get() { getTrapCalls++; throw new Error("proxy get trap must not run"); }
  });
  const before = pool.statements.length;
  await assert.rejects(
    () => store.transitionRelease("release-1", "queued", "starting", release),
    error => error.code === "N_RP_INVALID_RELEASE_METADATA" && error.status === 400
  );
  await assert.rejects(
    () => store.recordBuildArtifact("build-1", artifact, { workerId: "worker-123", leaseToken: "L".repeat(48) }),
    error => error.code === "N_RP_INVALID_BUILD_ARTIFACT" && error.status === 400
  );
  assert.equal(getTrapCalls, 0, "native store must use own data descriptors rather than proxy get operations");
  assert.equal(pool.statements.length, before, "invalid snapshotted records must be rejected before database access");
});


test("build event metadata snapshots proxy descriptors and cancellation rejects secret-like reasons", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  let getTrapCalls = 0;
  const metadata = new Proxy({ reason: "token=do-not-store" }, {
    get() { getTrapCalls++; throw new Error("proxy get trap must not run"); }
  });
  const before = pool.statements.length;
  await assert.rejects(
    () => store.transitionBuild("build-1", "queued", "cancelled", metadata),
    error => error.code === "N_RP_INVALID_BUILD_EVENT_METADATA" && error.status === 400
  );
  await assert.rejects(
    () => store.cancelBuildRequest("7", "deployment-1", "password=do-not-store"),
    error => error.code === "N_RP_INVALID_BUILD_EVENT_METADATA" && error.status === 400
  );
  assert.equal(getTrapCalls, 0, "metadata validation must use own descriptors, not proxy get operations");
  assert.equal(pool.statements.length, before, "unsafe build metadata must be rejected before database access");
});

test("build cancellation reasons reject secret-like, control-character and oversized values before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const invalidReasons = [
    { toString() { throw new Error("coercion must not run"); } },
    "token=example-secret-value",
    "password:example-secret-value",
    "Bearer example-secret-value",
    "credential:example-secret-value",
    "line one\nline two",
    "line one\tline two",
    "line one\u0085line two",
    "x".repeat(121)
  ];
  for (const reason of invalidReasons) {
    await assert.rejects(
      store.cancelBuildRequest("7", "deployment-1", reason),
      error => error.status === 400 && error.code === "N_RP_INVALID_BUILD_EVENT_METADATA"
    );
  }
  assert.equal(pool.statements.length, 0, "unsafe cancellation reasons must be rejected before database access");
});


test("native release metadata bounds endpoints and rejects control characters before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const invalid = [
    { runtimeProviderId: "provider-123", endpoint: "https://runtime.example/" + "a".repeat(2048) },
    { runtimeProviderId: "provider-123", endpoint: "https://runtime.example/\nhealth" },
    { runtimeProviderId: "provider-123", reason: "operator\n supplied reason" },
    { runtimeProviderId: "provider-123", reason: "token=private-value" },
    { runtimeProviderId: "provider-123", reason: "x".repeat(201) }
  ];
  for (const metadata of invalid) {
    await assert.rejects(
      () => store.transitionRelease("release-1", "queued", "starting", metadata),
      error => error.status === 400 && (
        error.code === "N_RP_INVALID_RELEASE_METADATA" ||
        error.code === "N_RP_INVALID_RELEASE_REASON"
      )
    );
  }
  assert.equal(pool.statements.length, 0, "oversized or unsafe release metadata must be rejected before database access");
});


test("native release endpoint and reason reject oversized and non-printable metadata before database access", async () => {
  const pool = fakePool();
  const store = makeStore(pool);
  const invalid = [
    { runtimeProviderId: "provider-123", endpoint: "https://runtime.example/" + "a".repeat(2048) },
    { runtimeProviderId: "provider-123", endpoint: "https://runtime.example/\u0009health" },
    { runtimeProviderId: "provider-123", endpoint: "https://runtime.example/\u0085health" },
    { runtimeProviderId: "provider-123", reason: "operator\u0085 supplied reason" }
  ];
  for (const metadata of invalid) {
    await assert.rejects(
      () => store.transitionRelease("release-1", "queued", "starting", metadata),
      error => error.status === 400 && (
        error.code === "N_RP_INVALID_RUNTIME_ENDPOINT" ||
        error.code === "N_RP_INVALID_RELEASE_REASON"
      )
    );
  }
  assert.equal(pool.statements.length, 0, "unsafe release metadata must be rejected before database access");
});
