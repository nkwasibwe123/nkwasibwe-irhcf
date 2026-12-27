# HAND OF GOD durable runtime wrapper

`createDurableRuntime` composes a deterministic in-memory runtime with the PostgreSQL snapshot repository. It is designed for server-side use after the host has authenticated the actor and constructed trusted runtime callbacks.

## Lifecycle

1. Call and await `initialize()` before exposing the facade to routes or workers. It loads the last committed snapshot and invokes the supplied restore callback, or creates a new runtime if none exists.
2. Every method listed in `mutatingMethods` is serialized through one operation queue. The wrapper obtains the actor from `actorIdProvider`, calls the runtime method, serializes the resulting state and commits a new snapshot revision.
3. The mutating call resolves only after the snapshot transaction commits.
4. Reads are serialized through the same queue and therefore do not observe an in-memory mutation while its snapshot is still being persisted.
5. If persistence fails after an in-memory mutation, the wrapper quarantines the instance and rebuilds it from the latest committed database snapshot before rejecting the call. If recovery fails, the instance stays quarantined and all runtime reads/mutations fail closed.
6. A host may call `recover()` after resolving the underlying database/restore issue. It must not bypass quarantine.

## Configuration

```js
const { createDurableRuntime } = require("./hand-of-god-durable-runtime");
const durable = createDurableRuntime({
  repository: stateRepository,
  aggregateType: "parallel_plan",
  aggregateId: "plan-123",
  runtimeFactory: async () => createParallelWorkRuntime(),
  restore: async (snapshot) => restoreParallelRuntime(snapshot),
  serialize: async (runtime) => exportParallelRuntime(runtime),
  mutatingMethods: ["createPlan", "claimReady", "submitResult", "verifyResult", "merge", "cancel"],
  actorIdProvider: () => authenticatedServerActorId,
  eventTypePrefix: "parallel_plan"
});
await durable.initialize();
// All methods on the facade are asynchronous, including read methods:
const snapshot = await durable.getSnapshot("plan-123");
```

## Required host safeguards

- Use a distinct aggregate ID per independent plan/runtime. Do not share one mutable runtime across multiple aggregate IDs.
- Implement strict, versioned DTO serializers and restore validators. Never serialize Maps, closures, sockets, credentials, or arbitrary runtime internals.
- List every mutating method explicitly. An omitted mutator would bypass persistence; code review must compare this allowlist with the runtime API.
- `actorIdProvider` must return the identity from verified server authentication. Never trust actor IDs from request bodies.
- Initialize and restore before serving traffic. If initialization fails, keep the affected feature unavailable.
- The wrapper does not authenticate users, enforce owner consent, run code, or create worker sandboxes. Check the PostgreSQL consent repository immediately before every protected external action.
- A persistence failure rejects the operation. Since an in-memory method may already have changed state, the wrapper discards that instance and rebuilds from the last committed snapshot. The operation is not automatically replayed.
- The facade makes runtime methods asynchronous. Host routes must await them and handle persistence/recovery errors.
- Use a PostgreSQL transaction and one aggregate key for each state. Do not use an in-memory repository in production.

## Current integration boundary

This wrapper and its tests are in the HAND OF GOD feature branch. It is not yet instantiated by `backend/server.js`; no production route or running worker is connected. Runtime-specific DTO serializers and restore validators are still required. Therefore this work is a tested composition primitive, not a claim of production persistence for the departments or task engines yet.

## Tests

`node --test backend/core/hand-of-god-durable-runtime.test.js`
