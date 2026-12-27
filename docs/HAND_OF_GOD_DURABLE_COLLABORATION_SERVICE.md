# HAND OF GOD transactional workforce + collaboration service

`createDurableCollaborationService` is the host-side composition boundary for the workforce registry and collaboration task runtime. It is backed by the PostgreSQL state repository's atomic `saveMany()` operation.

## Startup and recovery

The service loads both exact aggregate identities before it becomes available:
- `workforce_registry / workforceId`
- `collaboration_runtime / collaborationId`

Both snapshots must exist, or neither may exist. A half-present pair is treated as corruption/incomplete deployment and startup fails closed. On first initialization, two empty versioned snapshots are created in one database transaction. On restore, the workforce registry is hydrated first, then collaboration is restored against that registry so each active task assignment is checked against the exact agent, department and capabilities.

## Mutation boundary

The service serializes all commands in-process. For each command it:
1. Captures both current snapshots.
2. Applies the command to the in-memory runtimes.
3. Persists both updated snapshots and both revision events with one PostgreSQL transaction and stable advisory-lock ordering.
4. Acknowledges only after both writes commit.
5. Rebuilds both in-memory runtimes from the prior snapshots if a command or database write fails.

PostgreSQL optimistic revisions protect against stale writers from another server process. A revision conflict fails the command; it is not silently retried. The service reloads both committed snapshots and revisions before accepting the next command. If that recovery fails or only one aggregate exists, the service becomes unavailable and requires startup recovery.

## Authorization contracts

- Every operation obtains actor identity from the trusted server-side `actorIdProvider`.
- Only the configured `ownerActorId` can register specialist agents, create tasks, assign workers, hand off tasks, activate tasks, or cancel tasks.
- Only the assigned worker may submit a task for review. The owner or assigned worker may block/resume a task.
- A completion verifier must be a separate authenticated actor; the injected verifier's returned `verifierId` must exactly match that actor and must differ from the assignee.
- Task creator identity is injected by the service; client-supplied `createdBy`, `assigneeId`, state and execution flags are not trusted.
- Activating a task requires an injected `authorizeActivation` callback to confirm a live owner-consent grant. Client-supplied `approved: true` is ignored.
- Completing a task requires an injected independent `verifyCompletion` callback. The verifier must differ from the assignee and return a traceable evidence reference. Client-supplied verification flags are ignored.
- The callbacks must use authenticated identities and the persistent consent/evidence services; do not implement them by trusting request-body values.

## API

All operations are asynchronous and must be awaited:

```js
const service = createDurableCollaborationService({
  repository: stateRepository,
  workforceId: "hog-workforce",
  collaborationId: "hog-collaboration",
  ownerActorId: configuredOwnerUserId,
  actorIdProvider: () => authenticatedServerUserId,
  authorizeActivation: checkOwnerConsent,
  verifyCompletion: verifyIndependentEvidence
});
await service.initialize();
await service.registerAgent({ agentId: "engineer-1", roleId: "implementation_engineer" });
await service.createTask({
  taskId: "task-1", title: "Implement API",
  description: "Build and test the API",
  departmentId: "software_systems", capabilities: ["software"]
});
await service.assign("task-1", "engineer-1");
```

## Important boundaries

This is a durable service factory with unit tests; it is not yet mounted as an HTTP API in `backend/server.js`. The process-local queue serializes one service instance only; PostgreSQL revisions prevent concurrent instances from silently overwriting each other and stale instances reconcile after conflicts. This does not provide a distributed command lock: production should still use a single active coordinator/leader or a database-backed command lock for each aggregate pair.

This service does not execute code. The existing worker/sandbox adapters remain separate, and execution stays disabled under the zero-spend policy. It does not itself create an owner account, issue consent grants, or implement a browser approval UI.
