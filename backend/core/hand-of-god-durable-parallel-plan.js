"use strict";

const { createParallelWorkRuntime } = require("./hand-of-god-parallel-work-runtime");
const { createDurableRuntime } = require("./hand-of-god-durable-runtime");
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

function createDurableParallelPlan(options = {}) {
  const planId = typeof options.planId === "string" ? options.planId.trim() : "";
  if (!ID.test(planId)) throw new TypeError("planId must be a valid identifier");
  const maxConcurrency = Number.isInteger(options.maxConcurrency) ? options.maxConcurrency : 32;
  const maxParts = Number.isInteger(options.maxParts) ? options.maxParts : 256;
  const runtimeOptions = { maxConcurrency, maxParts };
  function makeRuntime() {
    return createParallelWorkRuntime(runtimeOptions);
  }
  async function restore(snapshot) {
    if (!snapshot || snapshot.aggregateType !== "parallel_plan" || snapshot.plan?.planId !== planId) {
      throw new Error("Parallel plan snapshot identity does not match requested plan");
    }
    const runtime = makeRuntime();
    runtime.restorePlanState(snapshot);
    return runtime;
  }
  const durable = createDurableRuntime({
    repository: options.repository,
    aggregateType: "parallel_plan",
    aggregateId: planId,
    runtimeFactory: async () => makeRuntime(),
    restore,
    serialize: async (runtime) => runtime.exportPlanState(planId),
    mutatingMethods: ["createPlan", "claimReady", "submitResult", "verifyResult", "merge", "cancel"],
    exposedMethods: ["createPlan", "claimReady", "submitResult", "verifyResult", "merge", "cancel", "getSnapshot", "getAuditLog", "exportPlanState"],
    actorIdProvider: options.actorIdProvider,
    eventTypePrefix: "parallel_plan"
  });
  const planScopedMethods = new Set([
    "claimReady", "submitResult", "verifyResult", "merge", "cancel",
    "getSnapshot", "getAuditLog", "exportPlanState"
  ]);
  return new Proxy(durable, {
    get(target, property, receiver) {
      const method = Reflect.get(target, property, receiver);
      if (typeof property !== "string" || typeof method !== "function") return method;
      if (property === "createPlan") return (input = {}) => {
        if (!input || input.planId !== planId) throw new Error("Plan creation ID does not match durable aggregate ID");
        return method(input);
      };
      if (planScopedMethods.has(property)) return (requestedPlanId, ...args) => {
        if (requestedPlanId !== planId) throw new Error("Requested plan ID does not match durable aggregate ID");
        return method(requestedPlanId, ...args);
      };
      return method;
    },
    set() { throw new TypeError("Durable parallel plan facade is read-only"); }
  });
}

module.exports = { createDurableParallelPlan };
