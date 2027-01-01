"use strict";
const test = require("node:test");
const assert = require("node:assert/strict");
const { SERVICE_TYPES, RUNTIMES, CAPABILITIES, CAPABILITY_STATES, isSafeRelativePath, isValidCronExpression, validateServiceSpec, classifyOperationCost, canTransitionDeployment } = require("./n-rendering-power-contracts");

test("native capability catalog covers core Render-like product categories without claiming parity", () => {
  const ids = new Set(CAPABILITIES.map(x => x.id));
  for (const id of ["projects-environments", "git-builds", "docker-builds", "web-services", "private-services", "static-sites", "background-workers", "cron-jobs", "postgres", "key-value", "persistent-disks", "object-storage", "custom-domains", "environment-secrets", "logs-metrics", "health-rollbacks", "autoscaling", "blueprints", "api-cli-webhooks", "regions-placement", "workspace-inventory", "service-runtime-inspection", "service-actions", "build-source-settings", "build-and-deploy-history", "build-queue-monitor", "build-worker-controller", "builder-isolation-gate", "source-url-safety", "pinned-source-transport", "service-spec-resource-bounds", "owner-resource-quotas", "environment-groups", "routing-header-rules", "notifications", "webhook-event-delivery", "postgres-backups-diagnostics", "disk-snapshots", "sandbox-group-resources", "observability-streams", "release-queue-monitor", "workflow-services", "preview-environments", "zero-downtime-rollouts", "pre-deploy-hooks", "one-off-jobs", "deploy-hooks", "monorepo-build-filters", "outbound-network-policy", "edge-caching", "maintenance-mode", "performance-build-pipeline", "private-links", "team-access-control", "terraform-provider", "datastore-ha-pitr", "load-balancing"]) assert.ok(ids.has(id), id);
  for (const item of CAPABILITIES) assert.ok(CAPABILITY_STATES.includes(item.state));
  assert.ok(CAPABILITIES.filter(x => x.state === "planned").length > 0);
});

test("service type and runtime contracts include workflows and common language stacks", () => {
  assert.ok(SERVICE_TYPES.includes("workflow"));
  for (const runtime of ["docker", "node", "python", "ruby", "go", "rust", "elixir", "static"]) assert.ok(RUNTIMES.includes(runtime));
  assert.equal(validateServiceSpec({ name: "task-flow", type: "workflow", runtime: "python" }).valid, true);
  assert.equal(validateServiceSpec({ name: "task-flow", type: "workflow", runtime: "static" }).valid, false);
});

test("valid web service specification normalizes name and never provisions", () => {
  const result = validateServiceSpec({ name: " My-App ", type: "web", runtime: "node", startCommand: "node server.js", autoDeploy: false });
  assert.equal(result.valid, true);
  assert.equal(result.normalized.name, "my-app");
  assert.equal(result.executable, false);
  assert.equal(result.provisioningStarted, false);
});

test("static and cron service contracts enforce type-specific requirements", () => {
  assert.equal(validateServiceSpec({ name: "site", type: "static", runtime: "static", publishDir: "dist" }).valid, true);
  assert.equal(validateServiceSpec({ name: "nightly", type: "cron", runtime: "python", schedule: "0 2 * * *" }).valid, true);
  assert.equal(validateServiceSpec({ name: "site", type: "static", runtime: "node" }).valid, false);
  assert.equal(validateServiceSpec({ name: "nightly", type: "cron", runtime: "python" }).valid, false);
});

test("cron expressions and build filesystem paths are validated without traversal", () => {
  for (const expression of ["0 2 * * *", "*/5 * * * *", "0 9 * * 1-5", "15,30 8-18/2 * 1,6 *"]) assert.equal(isValidCronExpression(expression), true, expression);
  for (const expression of ["", "* * * *", "61 2 * * *", "0 24 * * *", "*/0 * * * *", "1-70 * * * *", "0 0 * 13 *", "0 0 * * 8"]) assert.equal(isValidCronExpression(expression), false, expression);
  assert.equal(isSafeRelativePath("src/server"), true);
  assert.equal(isSafeRelativePath("dist/"), true);
  assert.equal(isSafeRelativePath("../secrets"), false);
  assert.equal(isSafeRelativePath("src/../../etc"), false);
  assert.equal(validateServiceSpec({ name: "nightly", type: "cron", runtime: "python", schedule: "61 2 * * *" }).valid, false);
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", rootDir: "../outside" }).valid, false);
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", healthCheckPath: "/health/../admin" }).valid, false);
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", healthCheckPath: "/%2e%2e/admin" }).valid, false);
});

test("unknown and secret-bearing fields are rejected", () => {
  const result = validateServiceSpec({ name: "api", type: "web", runtime: "node", apiKey: "secret", surprise: true });
  assert.equal(result.valid, false);
  assert.ok(result.errors.some(x => x.includes("Sensitive field")));
  assert.ok(result.errors.some(x => x.includes("Unknown field")));
});

test("resource limits, ports and booleans are bounded and typed", () => {
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", memoryMb: 512, cpuLimit: 1, ports: [3000], autoDeploy: false }).valid, true);
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", memoryMb: -1, ports: [70000], autoDeploy: "yes" }).valid, false);
});

test("resource requests enforce finite hard ceilings and integral instance, memory and disk values", () => {
  for (const field of ["numInstances", "cpuLimit", "memoryMb", "diskMb"]) {
    const value = field === "cpuLimit" ? 64.1 : field === "numInstances" ? 101 : field === "memoryMb" ? 262145 : 1048577;
    assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", [field]: value }).valid, false, field);
  }
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", numInstances: 1.5 }).valid, false);
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", memoryMb: 128.5 }).valid, false);
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", cpuLimit: 0.1, memoryMb: 128, diskMb: 128, numInstances: 1 }).valid, true);
});

test("cost policy fails closed for unknown, free-tier and unapproved billable work", () => {
  assert.equal(classifyOperationCost({ costClass: "zero-cost-local" }).allowed, true);
  assert.equal(classifyOperationCost({ costClass: "free-tier" }).allowed, false);
  assert.equal(classifyOperationCost({ costClass: "billable" }).allowed, false);
  assert.equal(classifyOperationCost({ costClass: "billable", explicitlyApproved: true }).allowed, true);
  assert.equal(classifyOperationCost({ costClass: "mystery" }).allowed, false);
});

test("deployment lifecycle rejects illegal transitions", () => {
  assert.equal(canTransitionDeployment("queued", "building"), false);
  assert.equal(canTransitionDeployment("building", "built"), true);
  assert.equal(canTransitionDeployment("live", "rolled_back"), true);
  assert.equal(canTransitionDeployment("queued", "live"), false);
  assert.equal(canTransitionDeployment("failed", "building"), false);
});

test("repository references block private, loopback, metadata and non-HTTPS targets before source checkout", () => {
  for (const repo of [
    "https://127.0.0.1/acme/api.git",
    "https://10.0.0.8/acme/api.git",
    "https://169.254.169.254/latest/meta-data",
    "https://localhost/acme/api.git",
    "https://builder.internal/acme/api.git",
    "https://acme.local/acme/api.git",
    "https://github.com:8443/acme/api.git",
    "git@127.0.0.1:acme/api.git",
    "git@localhost:acme/api.git"
  ]) {
    assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", repo }).valid, false, repo);
  }
});

test("repository references reject embedded credentials and build commands reject inline secrets", () => {
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", repo: "https://github.com/acme/api.git" }).valid, true);
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", repo: "https://user:password@github.com/acme/api.git" }).valid, false);
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", repo: "https://github.com/acme/api.git?access_token=secret" }).valid, false);
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", buildCommand: "API_TOKEN=abc npm run build" }).valid, false);
  assert.equal(validateServiceSpec({ name: "api", type: "web", runtime: "node", repo: "git@github.com:acme/api.git" }).valid, true);
});
