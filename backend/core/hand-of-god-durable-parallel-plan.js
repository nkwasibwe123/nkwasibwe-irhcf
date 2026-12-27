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
    actorIdProvider: options.actorIdProvider,
    eventTypePrefix: "parallel_plan"
  });
  return durable;
}

module.exports = { createDurableParallelPlan };
