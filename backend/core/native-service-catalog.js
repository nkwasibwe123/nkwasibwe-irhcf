"use strict";

const { NativeServiceRegistry } = require("./native-service-registry");

// These are capability targets, not claims that the services are implemented.
// Unknown cost and planned status deliberately prevent runtime selection.
const NATIVE_SERVICE_CATALOG = Object.freeze([
  ["n-intelligence", "N-Intelligence", "ai", "Model routing, local inference adapters and evaluations"],
  ["n-agent-runtime", "N-Agent Runtime", "agents", "Agent lifecycle, permissions, jobs and checkpoints"],
  ["n-search", "N-Search", "search", "Search orchestration, indexing, ranking and citations"],
  ["n-knowledge", "N-Knowledge", "knowledge", "Document ingestion, retrieval and provenance"],
  ["n-storage", "N-Storage", "storage", "File and object lifecycle, quotas and export"],
  ["n-database", "N-Database", "data", "Tenant-scoped database access, migrations and backup"],
  ["n-compute", "N-Compute", "compute", "Isolated compute and bounded job execution"],
  ["n-workflow", "N-Workflow", "automation", "Triggers, schedules, retries and audit"],
  ["n-codeforge", "N-CodeForge", "developer-platform", "Repository, review, CI and artifact workflows"],
  ["n-communications", "N-Communications", "communications", "Messaging, notifications and media transfer"],
  ["n-analytics", "N-Analytics", "analytics", "Privacy-aware events, aggregation and dashboards"],
  ["n-security", "N-Security", "security", "Identity, device trust, policy and audit"],
  ["n-media-studio", "N-Media Studio", "media", "Media processing orchestration and tool adapters"],
  ["n-documents", "N-Documents", "productivity", "Documents, notes, tables and collaboration"],
  ["n-payments-ledger", "N-Payments Ledger", "payments", "Internal orders, metering and ledger records"]
]);

function createNativeServiceRegistry({ status = "planned", costClass = "unknown" } = {}) {
  const registry = new NativeServiceRegistry();
  for (const [id, name, owner, description] of NATIVE_SERVICE_CATALOG) {
    registry.register({
      id,
      name,
      owner,
      version: "0.1.0",
      status,
      costClass,
      description,
      dataClasses: [],
      permissions: [],
      dependencies: [],
      nativeByDefault: true,
      metadata: { catalogOnly: true }
    });
  }
  return registry;
}

module.exports = { NATIVE_SERVICE_CATALOG, createNativeServiceRegistry };
