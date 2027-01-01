"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const { randomUUID, generateKeyPairSync, sign } = require("node:crypto");
const { Pool } = require("pg");
const { createNativeNRenderingPowerStore } = require("./n-rendering-power-native-store");
const { createNativeSecretVault } = require("./n-rendering-power-secret-vault");
const { createNativeProviderRegistry } = require("./n-rendering-power-native-providers");
const { canonicalJson, buildProvenancePayload, createNativeBuildProvenanceVerifier } = require("./n-rendering-power-build-provenance");

const databaseUrl = process.env.N_RENDERING_POWER_TEST_DATABASE_URL;

function testProvenance({ buildId, builderId, sourceRevision, artifact, privateKey }) {
  const provenance = { builderId, sourceRevision, keyId: "integration-build-key", issuedAt: new Date().toISOString() };
  const payload = buildProvenancePayload({ buildId, sourceRevision, artifact, provenance });
  provenance.signature = sign(null, Buffer.from(canonicalJson(payload)), privateKey).toString("base64url");
  return provenance;
}

test("native N-RP PostgreSQL integration: ownership, persistence, idempotency and state history", {
  skip: !databaseUrl,
  timeout: 30000
}, async () => {
  const schema = `n_rp_test_${randomUUID().replace(/-/g, "")}`;
  const admin = new Pool({ connectionString: databaseUrl });
  let scoped;
  try {
    await admin.query(`CREATE SCHEMA "${schema}"`);
    scoped = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schema}` });
    await scoped.query("CREATE TABLE users (id INTEGER PRIMARY KEY)");
    await scoped.query("INSERT INTO users(id) VALUES (1), (2), (3)");
    const buildSigningKeys = generateKeyPairSync("ed25519");
    const verifyBuildProvenance = createNativeBuildProvenanceVerifier({
      publicKey: buildSigningKeys.publicKey.export({ type: "spki", format: "pem" }),
      keyId: "integration-build-key"
    });
    const store = createNativeNRenderingPowerStore(scoped, { secretVault: createNativeSecretVault(Buffer.alloc(32, 7)), buildLease: { claimEnabled: true }, verifyBuildProvenance });
    const providers = createNativeProviderRegistry();
    providers.register("runtime", {
      id: "local-runtime", costClass: "zero-cost-local", isolationVerified: true,
      deploy() {}, inspect() {}, stop() {},
      healthCheck: async () => ({ healthy: true, statusCode: 200, latencyMs: 20 })
    });
    await store.ensureSchema();

    const project = await store.createProject("1", { slug: "irhcf", name: "IRHCF" });
    assert.equal((await store.listProjects("2")).length, 0);
    const environment = await store.createEnvironment("1", project.id, { name: "production" });
    const service = await store.createService("1", environment.id, { name: "api", type: "web", runtime: "node" });
    assert.equal(service.spec_version, 1);
    const workflowService = await store.createService("1", environment.id, { name: "workflow-runner", type: "workflow", runtime: "python" });
    assert.equal(workflowService.service_type, "workflow");
    assert.equal(workflowService.runtime, "python");
    const quotaProject = await store.createProject("1", { slug: "quota-cross-project", name: "Quota Cross Project" });
    const quotaEnvironment = await store.createEnvironment("1", quotaProject.id, { name: "production" });
    await scoped.query("UPDATE n_rp_owner_resource_quotas SET max_services=3, max_instances=3, max_cpu_cores=3, max_memory_mib=4096, max_disk_mib=8192 WHERE owner_user_id=1");
    const concurrentCreates = await Promise.allSettled([
      store.createService("1", environment.id, { name: "quota-worker-a", type: "worker", runtime: "node" }),
      store.createService("1", quotaEnvironment.id, { name: "quota-worker-b", type: "worker", runtime: "node" })
    ]);
    assert.equal(concurrentCreates.filter(result => result.status === "fulfilled").length, 1);
    assert.equal(concurrentCreates.filter(result => result.status === "rejected" && result.reason.code === "N_RP_RESOURCE_QUOTA_EXCEEDED").length, 1);
    assert.ok(concurrentCreates.find(result => result.status === "fulfilled").value.id);
    const ownerQuota = await store.getOwnerResourceQuota("1");
    assert.equal(ownerQuota.usage.services, 3);
    assert.equal(ownerQuota.remaining.services, 0);
    await assert.rejects(
      () => store.updateServiceSpec("1", service.id, 1, { name: "api", type: "web", runtime: "node", numInstances: 2 }),
      error => error.code === "N_RP_RESOURCE_QUOTA_EXCEEDED" && error.status === 429
    );
    const updatedService = await store.updateServiceSpec("1", service.id, 1, { name: "api", type: "web", runtime: "node", healthCheckPath: "/health" });
    assert.equal(updatedService.spec_version, 2);
    await assert.rejects(
      () => store.updateServiceSpec("1", service.id, 1, { name: "api", type: "web", runtime: "node" }),
      error => error.code === "N_RP_SPEC_VERSION_CONFLICT"
    );
    const specRevisions = await store.listServiceSpecRevisions("1", service.id);
    assert.deepEqual(specRevisions.map(revision => revision.version), [2, 1]);
    assert.deepEqual(await store.listServiceSpecRevisions("2", service.id), []);
    const quotaOwnerProject = await store.createProject("3", { slug: "quota-owner", name: "Quota Owner" });
    const quotaOwnerEnvironment = await store.createEnvironment("3", quotaOwnerProject.id, { name: "production" });
    const quotaLargeService = await store.createService("3", quotaOwnerEnvironment.id, {
      name: "quota-large", type: "web", runtime: "node",
      numInstances: 99, cpuLimit: 63, memoryMb: 260000, diskMb: 1040000
    });
    assert.equal(quotaLargeService.name, "quota-large");
    const quotaSecondService = await store.createService("3", quotaOwnerEnvironment.id, {
      name: "quota-second", type: "worker", runtime: "node"
    });
    await assert.rejects(
      () => store.createService("3", quotaOwnerEnvironment.id, { name: "quota-over", type: "web", runtime: "node" }),
      error => error.code === "N_RP_RESOURCE_QUOTA_EXCEEDED" && error.status === 429 &&
        error.details.violations.some(item => item.resource === "instances") &&
        error.details.violations.some(item => item.resource === "cpuCores")
    );
    await assert.rejects(
      () => store.updateServiceSpec("3", quotaSecondService.id, 1, {
        name: "quota-second", type: "worker", runtime: "node",
        numInstances: 2, cpuLimit: 2, memoryMb: 1024, diskMb: 2048
      }),
      error => error.code === "N_RP_RESOURCE_QUOTA_EXCEEDED" && error.status === 429
    );
    const quotaUsage = await store.getOwnerResourceQuota("3");
    assert.equal(quotaUsage.usage.services, 2);
    assert.equal(quotaUsage.usage.instances, 100);
    assert.equal(quotaUsage.usage.cpuCores, 64);
    assert.equal(quotaUsage.remaining.instances, 0);
    const foreignQuotaUsage = await store.getOwnerResourceQuota("2");
    assert.deepEqual(foreignQuotaUsage.usage, {
      services: 0, instances: 0, cpuCores: 0, memoryMiB: 0, diskMiB: 0
    });
    const auditEvents = await store.listAuditEvents("1", project.id, 50, 0);
    assert.ok(auditEvents.some(event => event.action === "service.spec_updated"));
    assert.deepEqual(await store.listAuditEvents("2", project.id, 50, 0), []);
    await store.putServiceSecret("1", service.id, "API_TOKEN", "private-secret-value");
    const secretNames = await store.listServiceSecretNames("1", service.id);
    assert.deepEqual(secretNames.map(secret => secret.name), ["API_TOKEN"]);
    assert.deepEqual(await store.listServiceSecretNames("2", service.id), []);
    assert.deepEqual(await store.getServiceSecretsForExecution(service.id), { API_TOKEN: "private-secret-value" });
    const secretAudit = await scoped.query("SELECT metadata FROM n_rp_audit_events WHERE action='secret.updated'");
    assert.equal(JSON.stringify(secretAudit.rows).includes("private-secret-value"), false);
    await store.deleteServiceSecret("1", service.id, "API_TOKEN");
    assert.deepEqual(await store.listServiceSecretNames("1", service.id), []);

    const first = await store.createDeployment("1", service.id, "integration-key-0001", "main-abc123");
    const replay = await store.createDeployment("1", service.id, "integration-key-0001", "main-abc123");
    assert.equal(first.status, "queued");
    assert.equal(first.revision, 1);
    assert.equal(replay.id, first.id);
    assert.equal(replay.idempotentReplay, true);
    assert.equal((await store.listQueuedDeployments()).length, 1);
    assert.ok(first.build_id);
    assert.equal(first.build_status, "queued");
    const build = await store.getBuild("1", first.id);
    assert.equal(build.status, "queued");
    assert.equal(first.spec_version_snapshot, 2);
    assert.equal(build.spec_version_snapshot, 2);
    assert.equal(build.spec_snapshot.healthCheckPath, "/health");
    const buildLease = await store.claimNextBuild("worker-integration-main");
    const digest = "sha256:" + "c".repeat(64);
    const firstArtifactInput = {
      digest,
      reference: "registry.local/nkwasibwe/api@" + digest,
      builderProviderId: "local-builder",
      sbomDigest: "sha256:" + "d".repeat(64)
    };
    firstArtifactInput.provenance = testProvenance({
      buildId: build.id, builderId: "local-builder", sourceRevision: "main-abc123",
      artifact: firstArtifactInput, privateKey: buildSigningKeys.privateKey
    });
    const artifact = await store.recordBuildArtifact(build.id, firstArtifactInput, buildLease);
    assert.equal(artifact.status, "succeeded");
    await assert.rejects(() => store.heartbeatBuildLease(build.id, "worker-integration-main", buildLease.leaseToken), error => error.code === "N_RP_BUILD_LEASE_LOST");
    assert.equal((await store.getBuild("1", first.id)).artifact_digest, digest);
    const buildEvents = await store.listBuildEvents("1", first.id);
    assert.deepEqual(buildEvents.map(event => event.to_status), ["queued", "building", "succeeded"]);
    assert.deepEqual(await store.listBuildEvents("2", first.id), []);

    const newer = await store.createDeployment("1", service.id, "integration-key-0002", "main-def456");
    assert.equal(newer.revision, 2);
    await assert.rejects(() => store.transitionDeployment(first.id, "built", "deploying"), error => error.code === "N_RP_DEPLOYMENT_SUPERSEDED");
    const newerBuild = await store.getBuild("1", newer.id);
    assert.equal(newer.spec_version_snapshot, 2);
    assert.equal(newerBuild.spec_version_snapshot, 2);
    const newerBuildLease = await store.claimNextBuild("worker-integration-newer");
    const newerDigest = "sha256:" + "e".repeat(64);
    const newerArtifactInput = {
      digest: newerDigest,
      reference: "registry.local/nkwasibwe/api@" + newerDigest,
      builderProviderId: "local-builder"
    };
    newerArtifactInput.provenance = testProvenance({
      buildId: newerBuild.id, builderId: "local-builder", sourceRevision: "main-def456",
      artifact: newerArtifactInput, privateKey: buildSigningKeys.privateKey
    });
    await store.recordBuildArtifact(newerBuild.id, newerArtifactInput, newerBuildLease);
    const deploying = await store.transitionDeployment(newer.id, "built", "deploying", { test: true });
    assert.equal(deploying.status, "deploying");
    const release = await store.getRelease("1", newer.id);
    assert.equal(release.status, "queued");
    assert.equal(release.artifact_digest, newerDigest);
    assert.equal((await store.getRelease("2", newer.id)), null);
    assert.equal(await store.countQueuedReleases(), 1);
    const releaseStarting = await store.transitionRelease(release.id, "queued", "starting", { runtimeProviderId: "local-runtime", endpoint: "http://api.internal:3000" });
    const releaseHealth = await providers.checkReleaseHealth("local-runtime", { releaseId: release.id, endpoint: releaseStarting.endpoint, artifactDigest: newerDigest, healthCheckPath: "/health" });
    const healthy = await store.transitionRelease(release.id, "starting", "healthy", { healthAttestation: releaseHealth });
    assert.equal(healthy.status, "healthy");
    const releaseEvents = await store.listReleaseEvents("1", newer.id);
    assert.deepEqual(releaseEvents.map(event => event.to_status), ["queued", "starting", "healthy"]);
    assert.deepEqual(await store.listReleaseEvents("2", newer.id), []);
    const deployment = await store.getDeployment("1", newer.id);
    assert.equal(deployment.status, "live");
    await store.updateServiceSpec("1", service.id, 2, { name: "api", type: "web", runtime: "node", healthCheckPath: "/health-current" });
    assert.equal((await store.getDeployment("2", newer.id)), null);
    const events = await store.listDeploymentEvents("1", newer.id);
    assert.deepEqual(events.map(event => event.to_status), ["queued", "building", "built", "deploying", "live"]);
    const serviceRows = await store.listServices("1", environment.id);
    assert.equal(serviceRows.find(row => row.id === service.id)?.lifecycle_state, "live");

    const cancellable = await store.createDeployment("1", service.id, "integration-key-0003", "main-ghi789");
    const cancellableBuild = await store.getBuild("1", cancellable.id);
    await store.transitionBuild(cancellableBuild.id, "queued", "cancelled", { reason: "integration-test" });
    assert.equal((await store.getDeployment("1", cancellable.id)).status, "cancelled");
    assert.equal((await store.getBuild("1", cancellable.id)).status, "cancelled");
    assert.deepEqual(await store.listQueuedBuilds(50), []);
    const cancellationEvents = await store.listDeploymentEvents("1", cancellable.id);
    assert.deepEqual(cancellationEvents.map(event => event.to_status), ["queued", "cancelled"]);

    const metadataSecurityDeployment = await store.createDeployment("1", service.id, "integration-metadata-security-0001", "main-metadata-security");
    const metadataSecurityBuild = await store.getBuild("1", metadataSecurityDeployment.id);
    const metadataEventsBefore = await scoped.query(
      "SELECT COUNT(*)::integer AS count FROM n_rp_build_events WHERE build_id=$1",
      [metadataSecurityBuild.id]
    );
    for (const unsafeMetadata of [
      { apiToken: "private-secret-value" },
      { password: "private-secret-value" },
      { reason: "Bearer abcdefghijklmnop" },
      { source: { nested: "value" } },
      { arbitrary: "unapproved-field" },
      { reason: "x".repeat(161) }
    ]) {
      await assert.rejects(
        () => store.transitionBuild(metadataSecurityBuild.id, "queued", "cancelled", unsafeMetadata),
        error => error.code === "N_RP_INVALID_BUILD_EVENT_METADATA" && error.status === 400
      );
    }
    const metadataEventsAfter = await scoped.query(
      "SELECT COUNT(*)::integer AS count FROM n_rp_build_events WHERE build_id=$1",
      [metadataSecurityBuild.id]
    );
    assert.equal(metadataEventsAfter.rows[0].count, metadataEventsBefore.rows[0].count,
      "rejected metadata must not write an event or mutate build state");
    assert.equal((await store.getBuild("1", metadataSecurityDeployment.id)).status, "queued");
    await store.transitionBuild(metadataSecurityBuild.id, "queued", "cancelled", {
      source: "native-build-worker",
      reason: "owner_requested",
      leaseRevoked: false
    });
    const persistedMetadata = await scoped.query(
      "SELECT metadata FROM n_rp_build_events WHERE build_id=$1 AND event_type='build.cancelled'",
      [metadataSecurityBuild.id]
    );
    assert.deepEqual(persistedMetadata.rows[0].metadata, {
      source: "native-build-worker",
      reason: "owner_requested",
      leaseRevoked: false
    });
    assert.equal(JSON.stringify(persistedMetadata.rows).includes("private-secret-value"), false);

    const activeCancellation = await store.createDeployment("1", service.id, "integration-cancel-active-0001", "main-cancel-active");
    const activeCancellationLease = await store.claimNextBuild("worker-active-cancel");
    assert.equal(activeCancellationLease.deployment_id, activeCancellation.id);
    assert.equal(await store.cancelBuildRequest("2", activeCancellation.id, "foreign_owner_attempt"), null);
    await store.heartbeatBuildLease(activeCancellationLease.id, "worker-active-cancel", activeCancellationLease.leaseToken);
    const cancelledActiveBuild = await store.cancelBuildRequest("1", activeCancellation.id, "integration_owner_cancel");
    assert.equal(cancelledActiveBuild.status, "cancelled");
    assert.equal((await store.getDeployment("1", activeCancellation.id)).status, "cancelled");
    assert.equal((await store.getBuild("1", activeCancellation.id)).status, "cancelled");
    await assert.rejects(() => store.heartbeatBuildLease(activeCancellationLease.id, "worker-active-cancel", activeCancellationLease.leaseToken), error => error.code === "N_RP_BUILD_LEASE_LOST");
    const cancelledArtifactDigest = "sha256:" + "f".repeat(64);
    const cancelledArtifactInput = {
      digest: cancelledArtifactDigest,
      reference: "registry.local/nkwasibwe/api@" + cancelledArtifactDigest,
      builderProviderId: "local-builder"
    };
    cancelledArtifactInput.provenance = testProvenance({
      buildId: activeCancellationLease.id, builderId: "local-builder", sourceRevision: activeCancellationLease.source_revision,
      artifact: cancelledArtifactInput, privateKey: buildSigningKeys.privateKey
    });
    await assert.rejects(() => store.recordBuildArtifact(activeCancellationLease.id, cancelledArtifactInput, activeCancellationLease), error => error.code === "N_RP_BUILD_LEASE_LOST");

    const leaseDeploymentA = await store.createDeployment("1", service.id, "integration-lease-0001", "main-lease-a");
    const leaseDeploymentB = await store.createDeployment("1", service.id, "integration-lease-0002", "main-lease-b");
    const [leaseA, leaseB] = await Promise.all([
      store.claimNextBuild("worker-integration-a", 15000),
      store.claimNextBuild("worker-integration-b", 15000)
    ]);
    assert.ok(leaseA && leaseB);
    assert.notEqual(leaseA.id, leaseB.id, "concurrent workers must not claim the same build");
    await assert.rejects(() => store.heartbeatBuildLease(leaseA.id, "worker-integration-b", leaseA.leaseToken), error => error.code === "N_RP_BUILD_LEASE_LOST");
    await scoped.query("UPDATE n_rp_builds SET lease_expires_at=CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE id=$1", [leaseA.id]);
    await assert.rejects(() => store.releaseBuildLease(leaseA.id, "worker-integration-a", leaseA.leaseToken), error => error.code === "N_RP_BUILD_LEASE_LOST");
    const reclaimed = await store.claimNextBuild("worker-integration-c", 15000);
    assert.equal(reclaimed.id, leaseA.id, "expired build lease should be reclaimable");
    assert.ok(reclaimed.lease_generation > leaseA.lease_generation);
    await assert.rejects(() => store.heartbeatBuildLease(leaseA.id, "worker-integration-a", leaseA.leaseToken), error => error.code === "N_RP_BUILD_LEASE_LOST");
    await assert.rejects(() => store.releaseBuildLease(leaseA.id, "worker-integration-a", leaseA.leaseToken), error => error.code === "N_RP_BUILD_LEASE_LOST");
    await store.heartbeatBuildLease(reclaimed.id, "worker-integration-c", reclaimed.leaseToken);
    await store.releaseBuildLease(leaseB.id, "worker-integration-b", leaseB.leaseToken);
    await store.releaseBuildLease(reclaimed.id, "worker-integration-c", reclaimed.leaseToken);
    assert.equal((await store.getBuild("1", leaseDeploymentA.id)).status, "building");
    assert.equal((await store.getBuild("1", leaseDeploymentB.id)).status, "building");
    await scoped.query("UPDATE n_rp_builds SET max_attempts=1, lease_expires_at=CURRENT_TIMESTAMP - INTERVAL '1 second' WHERE id=$1", [leaseA.id]);
    const exhausted = await store.failExhaustedBuilds(10);
    assert.ok(exhausted.buildIds.includes(leaseA.id));
    const exhaustedBuild = await store.getBuild("1", leaseDeploymentA.id);
    assert.equal(exhaustedBuild.status, "failed");
    assert.equal((await store.getDeployment("1", leaseDeploymentA.id)).status, "failed");
    assert.equal((await store.getBuild("1", leaseDeploymentB.id)).status, "building");

    await scoped.query("UPDATE n_rp_builds SET status='cancelled' WHERE id=$1", [leaseB.id]);
    await scoped.query("UPDATE n_rp_deployments SET status='cancelled' WHERE id=$1", [leaseDeploymentB.id]);
    const legacyDeployment = await store.createDeployment("1", service.id, "integration-legacy-lease-0001", "main-legacy-lease");
    const legacyBuild = await store.getBuild("1", legacyDeployment.id);
    await scoped.query("UPDATE n_rp_builds SET status='building', lease_token_hash=NULL, lease_owner=NULL, lease_expires_at=NULL, lease_heartbeat_at=NULL WHERE id=$1", [legacyBuild.id]);
    await scoped.query("UPDATE n_rp_deployments SET status='building' WHERE id=$1", [legacyDeployment.id]);
    await store.ensureSchema();
    const legacyReclaimed = await store.claimNextBuild("worker-legacy-recovery");
    assert.equal(legacyReclaimed.id, legacyBuild.id, "pre-lease building rows must be made reclaimable by the additive migration");
    assert.ok(legacyReclaimed.leaseToken);
    await store.releaseBuildLease(legacyReclaimed.id, "worker-legacy-recovery", legacyReclaimed.leaseToken);
    await scoped.query("UPDATE n_rp_builds SET status='cancelled' WHERE id=$1", [legacyBuild.id]);
    await scoped.query("UPDATE n_rp_deployments SET status='cancelled' WHERE id=$1", [legacyDeployment.id]);

    const rollback = await store.createRollbackDeployment("1", service.id, newer.id, "integration-rollback-0001");
    assert.equal(rollback.status, "deploying");
    assert.equal(rollback.artifact_digest, newerDigest);
    assert.equal(rollback.rollback_of, newer.id);
    assert.equal((await store.getBuild("1", rollback.id)).status, "succeeded");
    const rollbackRelease = await store.getRelease("1", rollback.id);
    assert.equal(rollbackRelease.status, "queued");
    assert.equal(rollbackRelease.artifact_digest, newerDigest);
    const rollbackBuild = await store.getBuild("1", rollback.id);
    assert.equal(rollback.spec_version_snapshot, 2);
    assert.equal(rollbackBuild.spec_version_snapshot, 2);
    assert.equal(rollbackBuild.spec_snapshot.healthCheckPath, "/health");
    const rollbackReplay = await store.createRollbackDeployment("1", service.id, newer.id, "integration-rollback-0001");
    assert.equal(rollbackReplay.id, rollback.id);
    assert.equal(rollbackReplay.idempotentReplay, true);
    const rollbackStarting = await store.transitionRelease(rollbackRelease.id, "queued", "starting", { runtimeProviderId: "local-runtime", endpoint: "http://api.internal:3000" });
    const rollbackHealth = await providers.checkReleaseHealth("local-runtime", { releaseId: rollbackRelease.id, endpoint: rollbackStarting.endpoint, artifactDigest: newerDigest, healthCheckPath: "/health" });
    await store.transitionRelease(rollbackRelease.id, "starting", "healthy", { healthAttestation: rollbackHealth });
    assert.equal((await store.getRelease("1", newer.id)).status, "rolled_back");
    assert.equal((await store.getDeployment("1", newer.id)).status, "rolled_back");
    assert.equal((await store.getDeployment("1", rollback.id)).status, "live");
    await assert.rejects(
      () => store.createRollbackDeployment("2", service.id, newer.id, "foreign-rollback-0001"),
      error => error.code === "N_RP_SERVICE_NOT_FOUND"
    );
  } finally {
    if (scoped) await scoped.end();
    await admin.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
    await admin.end();
  }
});
