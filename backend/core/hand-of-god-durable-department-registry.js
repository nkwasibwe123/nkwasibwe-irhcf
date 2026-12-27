"use strict";

const { createDepartmentRuntime } = require("./hand-of-god-department-runtime");
const { createDurableRuntime } = require("./hand-of-god-durable-runtime");
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

function createDurableDepartmentRegistry(options = {}) {
  const aggregateId = typeof options.aggregateId === "string" ? options.aggregateId.trim() : "department-registry";
  if (!ID.test(aggregateId)) throw new TypeError("aggregateId must be a valid identifier");
  const runtimeOptions = { now: options.now, maxProposals: options.maxProposals };
  function makeRuntime() {
    return createDepartmentRuntime(runtimeOptions);
  }
  async function restore(snapshot) {
    if (!snapshot || snapshot.aggregateType !== "department_runtime") {
      throw new Error("Department runtime snapshot has an unexpected aggregate type");
    }
    const runtime = makeRuntime();
    runtime.restoreState(snapshot);
    return runtime;
  }
  const durable = createDurableRuntime({
    repository: options.repository,
    aggregateType: "department_runtime",
    aggregateId,
    runtimeFactory: async () => makeRuntime(),
    restore,
    serialize: async (runtime) => runtime.exportState(),
    mutatingMethods: ["createProposal", "transition"],
    exposedMethods: ["createProposal", "transition", "getProposal", "listProposals", "getAuditLog", "exportState"],
    actorIdProvider: options.actorIdProvider,
    eventTypePrefix: "department_registry"
  });
  return new Proxy(durable, {
    get(target, property, receiver) {
      const method = Reflect.get(target, property, receiver);
      if (property === "createProposal" && typeof method === "function") {
        return async (input = {}) => {
          const authenticatedActorId = await options.actorIdProvider();
          if (!input || input.requestedBy !== authenticatedActorId) {
            throw new Error("Proposal requester must match authenticated actor");
          }
          return method(input);
        };
      }
      if (property === "transition" && typeof method === "function") {
        return async (proposalId, nextState, evidence = {}) => {
          const authenticatedActorId = await options.actorIdProvider();
          return method(proposalId, nextState, authenticatedActorId, evidence);
        };
      }
      return method;
    },
    set() { throw new TypeError("Durable department registry facade is read-only"); }
  });
}

module.exports = { createDurableDepartmentRegistry };
