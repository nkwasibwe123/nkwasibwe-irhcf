# HAND OF GOD parallel-plan snapshot codec

The parallel-work runtime now exposes explicit, versioned DTO operations:

- `exportPlanState(planId)` returns a JSON-safe `{ schemaVersion: 1, aggregateType: "parallel_plan", plan }` snapshot.
- `restorePlanState(snapshot)` validates the version, plan identity, capacity, plan/part states, worker/verifier references, dependency graph and cycles, timestamps, audit sequence, and merged-result state before registering the plan.
- Runtime Maps and closures are never serialized. The DTO contains plain plan/part/audit data only.
- Restore refuses to overwrite an existing plan ID and never enables execution. The restored plan's `executionEnabled` remains false.

## Durable wrapper composition

A host can now provide a plan-specific factory and codec to `createDurableRuntime`:

```js
const runtime = createParallelWorkRuntime({ maxConcurrency: configuredSafeConcurrency });
const durable = createDurableRuntime({
  repository: stateRepository,
  aggregateType: "parallel_plan",
  aggregateId: planId,
  runtimeFactory: async () => createParallelWorkRuntime({ maxConcurrency: configuredSafeConcurrency }),
  restore: async (dto) => {
    const restored = createParallelWorkRuntime({ maxConcurrency: configuredSafeConcurrency });
    restored.restorePlanState(dto);
    return restored;
  },
  serialize: async (instance) => instance.exportPlanState(planId),
  mutatingMethods: ["createPlan", "claimReady", "submitResult", "verifyResult", "merge", "cancel"],
  actorIdProvider: () => authenticatedServerActorId
});
await durable.initialize();
```

The example is a wiring pattern, not yet a registered production plan service. Each aggregate ID must have a dedicated runtime instance; the host must bind the plan ID to the exact snapshot and reject mismatches.

## Validation and limitations

Unit tests cover a mid-flight restore with worker progress and audit history, completed-plan restoration, schema version rejection, dependency cycle rejection, independent-verifier validation and duplicate-plan protection.

The state repository adds JSON safety, byte limits, SHA-256 integrity and optimistic revisions. Production still requires a plan lifecycle service that creates one durable runtime per plan, restores all active plans before serving their routes, awaits every asynchronous facade call, enforces owner consent before execution and handles revision/persistence failures. No actual sandbox execution is enabled by this codec.
