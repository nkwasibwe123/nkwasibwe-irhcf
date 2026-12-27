# HAND OF GOD durable parallel-plan service factory

`createDurableParallelPlan` is the first concrete service composition of the PostgreSQL state repository, generic durable-runtime wrapper, and parallel-plan snapshot codec.

It binds one dedicated runtime to one exact plan ID. All mutations pass through the durable wrapper and commit a new PostgreSQL revision before resolving. Reads are serialized behind mutations. On a failed save, the wrapper rebuilds from the last committed snapshot; if recovery fails, it remains quarantined.

## Usage

```js
const { createDurableParallelPlan } = require("./hand-of-god-durable-parallel-plan");
const plan = createDurableParallelPlan({
  repository: stateRepository,
  planId: "plan-123",
  maxConcurrency: safeHostConcurrency,
  maxParts: 256,
  actorIdProvider: () => authenticatedServerActorId
});
await plan.initialize();
await plan.createPlan({
  planId: "plan-123",
  title: "Research and build",
  description: "A dependency-aware plan",
  createdBy: authenticatedServerActorId,
  parts: [/* validated parts */]
});
```

All facade runtime methods, including reads, are asynchronous and must be awaited. The authenticated actor callback must be supplied by server middleware; never take it from the request body.

## Safety boundaries

- The snapshot restore callback verifies that the snapshot's plan ID matches the requested aggregate ID.
- One service instance represents one plan. Do not share a mutable runtime between plan IDs.
- The host must enforce owner consent before any worker is dispatched and use the existing bounded isolated runner only when its zero-cost policy permits it.
- A failed persistence operation is rejected and not replayed automatically.
- This factory does not discover/load all active plan IDs on startup and is not yet mounted in Express routes. A host plan repository/index and authenticated plan API are still required.
- Execution remains disabled by the underlying plan runtime. This factory does not spawn workers or grant external access.

## Tests

The factory tests create a plan, persist claims and submitted evidence, construct a fresh service instance, restore the in-flight plan, and continue the dependency flow. They also verify that a repository returning another plan's snapshot is rejected before the runtime is exposed.
