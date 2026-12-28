# HAND OF GOD durable department proposal registry

`createDurableDepartmentRegistry` composes the department proposal registry, validated `department_runtime` snapshot codec and generic PostgreSQL durable-runtime facade.

## Example

```js
const { createDurableDepartmentRegistry } = require("./hand-of-god-durable-department-registry");
const registry = createDurableDepartmentRegistry({
  repository: stateRepository,
  aggregateId: "department-registry",
  actorIdProvider: () => authenticatedServerActorId
});
await registry.initialize();
await registry.createProposal({
  id: "proposal-123",
  title: "Research workspace",
  description: "Build a secure research workspace",
  capabilities: ["research", "software"],
  requestedBy: authenticatedServerActorId
});
await registry.transition("proposal-123", "queued");
```

All facade operations are asynchronous and must be awaited. The registry's mutating calls are persisted before resolving; failed persistence invokes the durable wrapper's recovery path. The aggregate ID is fixed per registry instance.

## Actor binding

- `createProposal` rejects a `requestedBy` value that does not equal the trusted `actorIdProvider()`.
- `transition` takes its actor from the trusted provider; it does not accept a caller-supplied actor ID.
- The generic durable wrapper independently obtains the authenticated actor for the PostgreSQL revision event.
- The host must supply an authenticated server-side identity callback. Never wire this callback directly to a client request-body field.

## Boundaries

This factory makes the department proposal aggregate durable. It does not automatically make workforce, collaboration and parallel-plan mutations one cross-aggregate transaction. The host must still coordinate dependencies and restore order before exposing services. It does not enable proposal execution, grant owner consent, or mount a public API route.
