"use strict";

const { runCapabilityLifecycle } = require("./capability-lifecycle");
const { createPostgresLifecycleStore } = require("./postgres-lifecycle-store");

/**
 * Production composition root. Providers are injected deliberately: an
 * unconfigured research/build/security/deploy provider must block, never
 * silently become a successful mock.
 */
function createCapabilityLifecycleRuntime({ pool, adapters, maxRepairs, shouldStop = () => false } = {}) {
  const store = createPostgresLifecycleStore(pool);
  const resume = record => {
    const request = {
      capability: record.capability, goal: record.goal, reason: record.reason,
      constraints: Array.isArray(record.constraints) ? record.constraints : [],
      ownerUserId: record.ownerUserId, sourceProposalId: record.sourceProposalId || ""
    };
    const completion = runCapabilityLifecycle({ request, adapters: adapters || {}, store, maxRepairs, resumeRecord: record, shouldStop });
    return { record, completion, reused: true };
  };
  return {
    store,
    run(request) {
      return runCapabilityLifecycle({ request, adapters: adapters || {}, store, maxRepairs, shouldStop });
    },
    resume(record) {
      if (!record || record.status !== "running") throw new Error("Only a running durable lifecycle can be resumed.");
      return resume(record);
    },
    async start(request) {
      if (request?.sourceProposalId && typeof store.findBySourceProposalId === "function") {
        const existing = await store.findBySourceProposalId(request.sourceProposalId);
        if (existing) {
          if (existing.status === "running") return resume(existing);
          return { record: existing, completion: Promise.resolve(existing), reused: true };
        }
      }
      let resolveCreated;
      let rejectCreated;
      let created = false;
      const started = new Promise((resolve, reject) => {
        resolveCreated = record => {
          created = true;
          resolve(record);
        };
        rejectCreated = reject;
      });
      const completion = runCapabilityLifecycle({
        request,
        adapters: adapters || {},
        store,
        maxRepairs,
        onCreated: record => resolveCreated(record),
        shouldStop
      });
      // Keep the background promise observed even if the HTTP client disconnects.
      completion.catch(error => {
        if (!created) rejectCreated(error);
      });
      const record = await started;
      return { record, completion };
    }
  };
}

module.exports = { createCapabilityLifecycleRuntime };
