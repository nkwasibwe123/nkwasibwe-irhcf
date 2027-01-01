"use strict";

const { isIP } = require("node:net");

const SERVICE_TYPES = Object.freeze(["web", "private", "static", "worker", "cron", "workflow"]);
const RUNTIMES = Object.freeze(["docker", "node", "python", "ruby", "go", "rust", "elixir", "static"]);
const CAPABILITY_STATES = Object.freeze(["planned", "implemented", "configured", "verified", "production_ready"]);

const CAPABILITIES = Object.freeze([
  { id: "projects-environments", name: "Projects and environments", category: "control-plane", state: "implemented", note: "PostgreSQL-backed owner-scoped projects and environments with audit events." },
  { id: "service-specifications", name: "Declarative service specifications", category: "control-plane", state: "implemented", note: "Validated and persisted declarative service specifications; does not provision compute." },
  { id: "service-spec-revisions", name: "Versioned service configuration and history", category: "control-plane", state: "implemented", note: "Optimistic-concurrency spec updates preserve immutable revision history; applying a revision still requires a deployment." },
  { id: "deployment-queue", name: "Durable deployment requests and history", category: "control-plane", state: "implemented", note: "Idempotent PostgreSQL queue, ordered revisions, audit events and guarded state transitions; no worker execution yet." },
  { id: "deployment-cancellation", name: "Queued deployment cancellation", category: "control-plane", state: "implemented", note: "Owner-scoped cancellation atomically revokes queued/building worker leases and records events; it does not claim to stop a running process." },
  { id: "deployment-rollback", name: "Immutable-artifact rollback queue", category: "runtime", state: "implemented", note: "A new release can be queued from a prior healthy live artifact with idempotency and audit; runtime execution remains disabled." },
  { id: "build-queue", name: "Durable build requests and artifact metadata", category: "build", state: "implemented", note: "Build records, fenced PostgreSQL worker leases, bounded retries and Ed25519 provenance verification bound to build ID, source revision, builder, OCI digest/reference and SBOM are implemented; artifact acceptance stays blocked until a trusted key is configured, and no source checkout/build execution exists." },
  { id: "build-queue-monitor", name: "Always-on build queue monitoring", category: "operations", state: "implemented", note: "A default-active supervised monitor reports exact queue depth and provider readiness without claiming leases or executing builds." },
  { id: "build-worker-controller", name: "Supervised native build worker controller", category: "build", state: "implemented", note: "A default-active worker controller uses fenced leases, heartbeat and signed artifact acceptance; execution remains hard-blocked until independently verified providers and explicit execution enablement exist." },
  { id: "builder-isolation-gate", name: "Independent isolated-builder admission gate", category: "security", state: "implemented", note: "Builder registration requires bounded namespace, filesystem, network and resource-limit evidence plus an independent host verifier; only microVM, gVisor or Kata profiles are accepted (ordinary rootless containers are rejected). Production verifier is not configured, so builder admission remains blocked." },
  { id: "release-queue", name: "Digest-bound runtime release records", category: "runtime", state: "implemented", note: "Rollout records bind immutable artifacts; health promotion requires a fresh single-use attestation from the registered runtime provider. No container or network execution is enabled." },
  { id: "release-queue-monitor", name: "Always-on release queue monitoring", category: "operations", state: "implemented", note: "A supervised, owner-visible monitor reports queued release depth and runtime readiness; it never starts release execution." },
  { id: "provider-contracts", name: "Native database, storage, ingress and observability provider interfaces", category: "platform", state: "implemented", note: "Strict provider contracts and readiness reporting exist; no data-plane provider is configured or running." },
  { id: "service-spec-resource-bounds", name: "Hard bounds for service resource requests", category: "security", state: "implemented", note: "Service specs enforce finite CPU, memory, disk and instance ceilings; owner-wide aggregate limits are enforced transactionally by the owner-resource-quotas capability." },
  { id: "owner-resource-quotas", name: "Transactional owner-level aggregate resource quotas", category: "governance", state: "implemented", note: "PostgreSQL-serialized owner quotas enforce aggregate service, instance, CPU, memory and disk ceilings on service create/update; usage and remaining capacity are exposed through the authenticated quota endpoint. These are hard resource ceilings, not billing or metering." },
  { id: "project-audit-history", name: "Owner-scoped project audit history", category: "governance", state: "implemented", note: "Append-only project audit events can be read with bounded pagination and owner scoping; event metadata excludes secret values." },
  { id: "service-secrets", name: "Encrypted service secret storage", category: "security", state: "implemented", note: "AES-256-GCM encrypted owner-scoped secret values, names-only API and redacted audit; runtime injection/key rotation remain separate work." },
  { id: "deployment-reconciliation", name: "Deployment reconciliation", category: "control-plane", state: "planned", note: "Requires a durable controller and native runtime driver." },
  { id: "source-url-safety", name: "Git source URL and host safety validation", category: "security", state: "implemented", note: "Static URL policy, DNS resolution of every A/AAAA answer, rejection of special/private ranges and a pinned HTTPS lookup callback are implemented; isolated checkout providers must use the pin and revalidate every redirect before network access." },
  { id: "pinned-source-transport", name: "Repository-bound pinned HTTPS source transport", category: "security", state: "implemented", note: "The worker exposes bounded GET/HEAD transport with TLS verification, per-hop DNS pinning, redirect revalidation, timeout/response bounds, sensitive-header rejection and repository-host allowlisting (GitHub archive host included); this is not a Git checkout or archive extraction implementation." },
  { id: "git-builds", name: "Git-connected builds", category: "build", state: "planned", note: "Requires isolated builder, source checkout and immutable provenance." },
  { id: "docker-builds", name: "Dockerfile and OCI builds", category: "build", state: "planned", note: "No untrusted build executes in the API process." },
  { id: "build-cache", name: "Build cache and artifacts", category: "build", state: "planned", note: "Requires quota-controlled artifact storage." },
  { id: "web-services", name: "Web services", category: "runtime", state: "planned", note: "Requires a configured native Linux runtime and ingress." },
  { id: "private-services", name: "Private services and networking", category: "networking", state: "planned", note: "Requires private service discovery and network policy." },
  { id: "static-sites", name: "Static sites and CDN delivery", category: "delivery", state: "planned", note: "Requires object storage and an ingress/cache driver." },
  { id: "background-workers", name: "Background workers", category: "runtime", state: "planned", note: "Requires supervised long-running workload execution." },
  { id: "cron-jobs", name: "Cron jobs and scheduled tasks", category: "runtime", state: "planned", note: "Requires a durable scheduler and isolated execution." },
  { id: "postgres", name: "Managed PostgreSQL", category: "data", state: "planned", note: "Requires a database lifecycle driver, backups and restore tests." },
  { id: "key-value", name: "Managed Key Value", category: "data", state: "planned", note: "Requires a Redis-compatible lifecycle driver and persistence policy." },
  { id: "persistent-disks", name: "Persistent disks and volumes", category: "storage", state: "planned", note: "Requires durable storage and attachment/recovery controls." },
  { id: "object-storage", name: "Object storage", category: "storage", state: "planned", note: "Requires an S3-compatible or native storage driver." },
  { id: "custom-domains", name: "Custom domains and TLS", category: "networking", state: "planned", note: "Requires DNS ownership verification and certificate automation." },
  { id: "environment-secrets", name: "Environment variables and secret files", category: "security", state: "planned", note: "Requires encrypted secret storage, scoped access and rotation." },
  { id: "logs-metrics", name: "Logs and metrics", category: "observability", state: "planned", note: "Requires native collection, retention and redaction." },
  { id: "health-rollbacks", name: "Health checks and rollbacks", category: "operations", state: "planned", note: "Requires immutable releases and verified previous revisions." },
  { id: "autoscaling", name: "Autoscaling and resource limits", category: "operations", state: "planned", note: "Requires trustworthy metrics, quotas and hard limits." },
  { id: "blueprints", name: "Infrastructure blueprints", category: "developer-experience", state: "planned", note: "Requires schema validation, planning and safe reconciliation." },
  { id: "api-cli-webhooks", name: "API, CLI and webhooks", category: "developer-experience", state: "planned", note: "API contracts are planned; CLI and webhook delivery are not implemented." },
  { id: "regions-placement", name: "Regions and placement", category: "infrastructure", state: "planned", note: "Requires multiple independently operated compute locations." },
  { id: "audit-billing-quotas", name: "Audit, quotas and cost controls", category: "governance", state: "planned", note: "Cost policy must fail closed; billing is not enabled by this contract." },
  { id: "workspace-inventory", name: "Workspace and resource inventory", category: "control-plane", state: "implemented", note: "Authenticated owner-scoped native inventory aggregates projects, environments and service specifications with resource counts; it does not imply runtime inspection or provisioning." },
  { id: "service-runtime-inspection", name: "Service runtime details and live inspection", category: "runtime", state: "planned", note: "Requires a native runtime agent and authenticated process/container inspection." },
  { id: "service-actions", name: "Service lifecycle actions", category: "operations", state: "planned", note: "Start, stop, restart, suspend and resume require guarded runtime orchestration." },
  { id: "build-source-settings", name: "Build source and build configuration", category: "build", state: "planned", note: "Repository roots, build filters, commands and source connections need a secure native Git integration." },
  { id: "build-and-deploy-history", name: "Build history, deploy history and event streams", category: "operations", state: "planned", note: "Native build/deploy records exist; complete user-facing streaming, retention and log correlation remain planned." },
  { id: "environment-groups", name: "Reusable environment groups", category: "configuration", state: "planned", note: "Requires versioned environment groups, scoped inheritance and safe secret propagation." },
  { id: "routing-header-rules", name: "Routing rules and response header policies", category: "networking", state: "planned", note: "Requires an ingress provider with validated route/header policy compilation and rollback." },
  { id: "notifications", name: "Workspace and service notifications", category: "operations", state: "planned", note: "Requires event subscriptions, delivery preferences and retryable notification channels." },
  { id: "webhook-event-delivery", name: "Webhook event delivery and history", category: "developer-experience", state: "planned", note: "Requires signed payloads, delivery retries, replay protection and redacted delivery history." },
  { id: "postgres-backups-diagnostics", name: "Database backups and diagnostics", category: "data", state: "planned", note: "Provider interfaces exist; backup schedules, restore drills, diagnostics and retention are not implemented." },
  { id: "disk-snapshots", name: "Persistent disk snapshots", category: "storage", state: "planned", note: "Requires crash-consistent snapshots, retention, restore and attachment coordination." },
  { id: "sandbox-group-resources", name: "Sandbox group resource inspection", category: "build", state: "planned", note: "Requires isolated ephemeral build/runtime groups with lifecycle and resource accounting." },
  { id: "observability-streams", name: "Observability streams and alert management", category: "observability", state: "planned", note: "Provider contracts exist; stream ingestion, querying, retention and alert delivery are not implemented." },
  { id: "workflow-services", name: "Distributed workflow services and task runs", category: "runtime", state: "planned", note: "A distinct workflow service type, durable task graph, retries, concurrency controls and run inspection are not implemented." },
  { id: "preview-environments", name: "Pull-request preview environments", category: "developer-experience", state: "planned", note: "Disposable isolated copies, preview-specific data seeding, per-PR lifecycle and automatic expiry are not implemented." },
  { id: "zero-downtime-rollouts", name: "Zero-downtime rolling deployments", category: "operations", state: "planned", note: "Requires multiple runtime instances, ingress traffic shifting, readiness gates and rollback orchestration." },
  { id: "pre-deploy-hooks", name: "Pre-deploy commands and lifecycle hooks", category: "build", state: "planned", note: "Requires isolated one-shot execution with immutable environment snapshots and explicit ordering." },
  { id: "one-off-jobs", name: "One-off jobs from existing service builds", category: "runtime", state: "planned", note: "Requires short-lived isolated jobs bound to a base service artifact/config snapshot and bounded execution quotas." },
  { id: "deploy-hooks", name: "Secret deploy hooks and manual deploy triggers", category: "developer-experience", state: "planned", note: "Requires rotatable high-entropy hook credentials, rate limits, replay protection and audit." },
  { id: "monorepo-build-filters", name: "Monorepo root directories and build filters", category: "build", state: "planned", note: "Requires safe path matching, source-change detection and reproducible build input selection." },
  { id: "outbound-network-policy", name: "Outbound IP policy and egress controls", category: "networking", state: "planned", note: "Requires per-workload egress policy, address controls and verified network namespace enforcement." },
  { id: "edge-caching", name: "Global edge caching and cache invalidation", category: "delivery", state: "planned", note: "Requires a distributed cache/CDN, origin protection and explicit cache-control/invalidation semantics." },
  { id: "maintenance-mode", name: "Maintenance mode and traffic draining", category: "operations", state: "planned", note: "Requires ingress-level maintenance responses, connection draining and safe recovery." },
  { id: "performance-build-pipeline", name: "High-resource build and pre-deploy pipeline", category: "build", state: "planned", note: "Requires separately quota-controlled builder profiles and cost approval; it must not bypass isolation." },
  { id: "private-links", name: "Private links to external infrastructure", category: "networking", state: "planned", note: "Requires secure cross-provider tunnels, key rotation and network policy; no paid tunnel is provisioned." },
  { id: "team-access-control", name: "Workspace teams, roles and access controls", category: "governance", state: "planned", note: "Requires tenant membership, role-based authorization, invitation lifecycle and audit." },
  { id: "terraform-provider", name: "Terraform provider and infrastructure API parity", category: "developer-experience", state: "planned", note: "Requires a versioned public resource API and lifecycle-safe provider implementation." },
  { id: "datastore-ha-pitr", name: "Datastore high availability and point-in-time recovery", category: "data", state: "planned", note: "Requires WAL/archive policy, restore drills, replication/failover and tested recovery objectives." },
  { id: "load-balancing", name: "Instance load balancing and traffic health", category: "networking", state: "planned", note: "Requires health-aware ingress targets, connection draining and safe endpoint updates." }]);

const ALLOWED_FIELDS = new Set(["name", "type", "runtime", "region", "plan", "repo", "branch", "rootDir", "buildCommand", "startCommand", "publishDir", "dockerfilePath", "healthCheckPath", "autoDeploy", "numInstances", "cpuLimit", "memoryMb", "diskMb", "schedule", "envGroupIds", "ports"]);
const NAME_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const PRIVATE_FIELD_PATTERN = /secret|token|password|credential|api.?key|private.?key|connection.?string/i;

function isPublicRepositoryHost(hostname) {
  const rawHost = String(hostname || "").toLowerCase();
  const host = rawHost.endsWith(".") ? rawHost.slice(0, -1) : rawHost;
  const forbiddenSuffixes = [".localhost", ".local", ".internal", ".test", ".invalid", ".example", ".onion", ".home.arpa", ".arpa"];
  if (!host || isIP(host) !== 0 || !host.includes(".") ||
      /^[0-9.]+$/.test(host) || host === "localhost" ||
      forbiddenSuffixes.some(suffix => host.endsWith(suffix)) ||
      host === "metadata.google.internal") return false;
  const labels = host.split(".");
  return labels.every(label => label.length >= 1 && label.length <= 63 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label));
}

function isSafeRepositoryReference(value) {
  if (typeof value !== "string" || value.length > 2048 || /[\x00-\x20]/.test(value)) return false;
  const ssh = /^git@([A-Za-z0-9.-]+):([A-Za-z0-9._/-]+)$/.exec(value);
  if (ssh) {
    const pathParts = ssh[2].split("/");
    return isPublicRepositoryHost(ssh[1]) && pathParts.length >= 2 &&
      pathParts.every(part => part && part !== "." && part !== "..");
  }
  try {
    const url = new URL(value);
    if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search ||
        (url.port && url.port !== "443") || !isPublicRepositoryHost(url.hostname)) return false;
    const rawPath = url.pathname.startsWith("/") ? url.pathname.slice(1) : url.pathname;
    if (!rawPath || rawPath.includes("%") || rawPath.includes("\\")) return false;
    const pathParts = rawPath.split("/");
    return pathParts.length >= 2 && pathParts.every(part => part && part !== "." && part !== "..");
  } catch {
    return false;
  }
}

function isSafeRelativePath(value) {
  if (typeof value !== "string" || !value.trim() || value.length > 512 ||
      value.startsWith("/") || value.startsWith("\\") || value.includes("\\") ||
      /[\u0000-\u001f]/.test(value)) return false;
  const normalized = value.trim().replace(/\/+$/, "");
  if (normalized === ".") return true;
  const parts = normalized.split("/");
  return parts.length > 0 && parts.every(part => part && part !== "." && part !== "..");
}

function isValidCronField(field, minimum, maximum) {
  if (!field) return false;
  return field.split(",").every(segment => {
    if (!segment) return false;
    const parts = segment.split("/");
    if (parts.length > 2) return false;
    if (parts.length === 2) {
      if (!/^\d+$/.test(parts[1])) return false;
      const step = Number(parts[1]);
      if (!Number.isInteger(step) || step < 1 || step > maximum - minimum + 1) return false;
    }
    const base = parts[0];
    if (base === "*") return true;
    if (base.includes("-")) {
      const range = base.split("-");
      if (range.length !== 2 || !range.every(value => /^\d+$/.test(value))) return false;
      const start = Number(range[0]);
      const end = Number(range[1]);
      return Number.isInteger(start) && Number.isInteger(end) && start >= minimum && end <= maximum && start <= end;
    }
    if (!/^\d+$/.test(base)) return false;
    const value = Number(base);
    return Number.isInteger(value) && value >= minimum && value <= maximum;
  });
}

function isValidCronExpression(expression) {
  if (typeof expression !== "string" || expression.length > 100) return false;
  const fields = expression.trim().split(/\s+/);
  if (fields.length !== 5) return false;
  const bounds = [[0, 59], [0, 23], [1, 31], [1, 12], [0, 7]];
  return fields.every((field, index) => isValidCronField(field, bounds[index][0], bounds[index][1]));
}

function validateServiceSpec(input) {
  const errors = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) return { valid: false, errors: ["Service specification must be an object."], normalized: null };
  for (const key of Object.keys(input)) {
    if (!ALLOWED_FIELDS.has(key)) errors.push(PRIVATE_FIELD_PATTERN.test(key) ? `Sensitive field '${key}' is not accepted in a service specification.` : `Unknown field '${key}'.`);
  }
  const name = typeof input.name === "string" ? input.name.trim().toLowerCase() : "";
  if (!NAME_PATTERN.test(name)) errors.push("name must be 1-63 lowercase letters, digits or hyphens and start/end with a letter or digit.");
  if (!SERVICE_TYPES.includes(input.type)) errors.push(`type must be one of: ${SERVICE_TYPES.join(", ")}.`);
  if (!RUNTIMES.includes(input.runtime)) errors.push(`runtime must be one of: ${RUNTIMES.join(", ")}.`);
  if (input.type === "static" && input.runtime !== "static") errors.push("static services must use the static runtime.");
  if (input.type !== "static" && input.runtime === "static") errors.push("static runtime is only valid for static services.");
  if (input.type === "cron" && !isValidCronExpression(input.schedule)) errors.push("cron services require a valid five-field cron expression (minute hour day month weekday).");
  if (input.type !== "cron" && input.schedule !== undefined) errors.push("schedule is only valid for cron services.");
  if (input.repo !== undefined && !isSafeRepositoryReference(input.repo)) errors.push("repo must be a credential-free HTTPS Git URL or safe git@host:path reference.");
  for (const key of ["rootDir", "publishDir", "dockerfilePath"]) {
    if (input[key] !== undefined && !isSafeRelativePath(input[key])) errors.push(key + " must be a safe relative path without parent traversal.");
  }
  if (input.healthCheckPath !== undefined &&
      (typeof input.healthCheckPath !== "string" || !input.healthCheckPath.startsWith("/") ||
       input.healthCheckPath.startsWith("//") || input.healthCheckPath.includes("..") ||
       input.healthCheckPath.includes("\\") || input.healthCheckPath.includes("?") ||
       input.healthCheckPath.includes("#") || input.healthCheckPath.includes("%") || input.healthCheckPath.length > 512)) {
    errors.push("healthCheckPath must be a safe absolute URL path without traversal, query or fragment.");
  }
  for (const key of ["buildCommand", "startCommand"]) {
    if (typeof input[key] === "string" && /(?:token|password|secret|api[_-]?key|private[_-]?key)\s*=\s*[^\s]+/i.test(input[key])) errors.push(`${key} must not contain inline secret assignments; use the platform secret manager.`);
  }
  for (const key of ["buildCommand", "startCommand", "rootDir", "publishDir", "dockerfilePath", "branch", "repo", "region", "plan", "healthCheckPath"]) {
    if (input[key] !== undefined && (typeof input[key] !== "string" || input[key].length > 2048 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(input[key]))) errors.push(`${key} must be a safe string no longer than 2048 characters.`);
  }
  const resourceBounds = {
    numInstances: { min: 1, max: 100, integer: true },
    cpuLimit: { min: 0.1, max: 64 },
    memoryMb: { min: 128, max: 262144, integer: true },
    diskMb: { min: 128, max: 1048576, integer: true }
  };
  for (const [key, bounds] of Object.entries(resourceBounds)) {
    const value = input[key];
    if (value === undefined) continue;
    if (!Number.isFinite(value) || value < bounds.min || value > bounds.max || (bounds.integer && !Number.isInteger(value))) {
      errors.push(`${key} must be ${bounds.integer ? "an integer" : "a finite number"} between ${bounds.min} and ${bounds.max}.`);
    }
  }
  if (input.autoDeploy !== undefined && typeof input.autoDeploy !== "boolean") errors.push("autoDeploy must be boolean.");
  if (input.envGroupIds !== undefined && (!Array.isArray(input.envGroupIds) || input.envGroupIds.length > 100 || input.envGroupIds.some(x => typeof x !== "string" || x.length > 128))) errors.push("envGroupIds must be an array of at most 100 identifiers.");
  if (input.ports !== undefined && (!Array.isArray(input.ports) || input.ports.length > 32 || input.ports.some(p => !Number.isInteger(p) || p < 1 || p > 65535))) errors.push("ports must contain valid TCP/UDP port numbers.");
  const normalized = errors.length ? null : Object.fromEntries(Object.entries(input).filter(([key]) => ALLOWED_FIELDS.has(key)).map(([key, value]) => [key, key === "name" ? name : value]));
  return { valid: errors.length === 0, errors, normalized, executable: false, provisioningStarted: false };
}

function classifyOperationCost({ costClass, explicitlyApproved = false } = {}) {
  const known = new Set(["zero-cost-local", "free-tier", "billable", "unknown"]);
  if (!known.has(costClass)) return { allowed: false, reason: "UNKNOWN_COST_CLASS_BLOCKED", requiresApproval: true };
  if (costClass === "zero-cost-local") return { allowed: true, reason: "LOCAL_ZERO_COST_POLICY", requiresApproval: false };
  if (costClass === "free-tier") return { allowed: false, reason: "FREE_TIER_NOT_VERIFIED_OR_CONFIGURED", requiresApproval: true };
  if (costClass === "billable" && explicitlyApproved) return { allowed: true, reason: "EXPLICIT_COST_APPROVAL", requiresApproval: false };
  return { allowed: false, reason: costClass === "billable" ? "BILLABLE_OPERATION_REQUIRES_EXPLICIT_APPROVAL" : "UNKNOWN_COST_CLASS_BLOCKED", requiresApproval: true };
}

function canTransitionDeployment(from, to) {
  const transitions = { queued: ["cancelled", "failed"], building: ["built", "failed", "cancelled"], built: ["deploying", "failed", "cancelled"], deploying: ["live", "failed", "cancelled"], live: ["superseded", "rolled_back"], failed: [], cancelled: [], superseded: [], rolled_back: [] };
  return Boolean(transitions[from]?.includes(to));
}

module.exports = { SERVICE_TYPES, RUNTIMES, CAPABILITY_STATES, CAPABILITIES, isSafeRelativePath, isValidCronExpression, validateServiceSpec, classifyOperationCost, canTransitionDeployment };