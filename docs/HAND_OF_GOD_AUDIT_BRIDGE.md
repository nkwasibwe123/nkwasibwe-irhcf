# HAND OF GOD Runtime Audit Bridge

The bridge wraps a synchronous runtime with serialized async command wrappers. After each command it reads newly emitted in-memory audit events and writes them to the PostgreSQL audit store.

## Example: parallel planner

```js
const { createHandOfGodAuditBridge } = require("./hand-of-god-audit-bridge");
const bridge = createHandOfGodAuditBridge(parallelRuntime, {
  store: auditStore,
  source: "parallel_work",
  actorIdForEvent: event => event.actorId,
  planIdForEvent: (event, method, args) => method === "createPlan" ? args[0].planId : args[0],
  readEvents: (runtime, method, args, cursor) => {
    const planId = method === "createPlan" ? args[0].planId : args[0];
    return runtime.getAuditLog(planId, cursor);
  }
});
const plan = await bridge.runtime.createPlan(input);
```

For collaboration, use `runtime.getAuditLog(cursor)` and derive a stable audit partition from `event.taskId`. For consent, partition by `event.grantId`; the actor should be the authenticated owner/requester supplied by the host, not client-controlled text.

## Important consistency boundary

This bridge makes persistence a required step before a wrapped command returns successfully and serializes wrapped calls. However, existing runtimes mutate in-memory state synchronously before emitting their audit entry. If PostgreSQL append fails, that already-applied in-memory mutation cannot be rolled back by this adapter. The bridge quarantines that runtime instance and rejects subsequent commands. The host must discard/rebuild the instance from an authoritative persisted snapshot before resuming.

This is not yet full event-sourced recovery or a replacement for durable domain-state repositories. Do not use it as the only persistence layer for owner grants, task state, or plans. A production host must also authenticate actors, use per-runtime instances or partition-aware sequencing, and provision a restricted database role.


## Runtime-specific wiring recipes

Only list methods that mutate state. Keep each bridge's audit cursor aligned with the underlying runtime's sequence model.

### Collaboration runtime (one shared audit partition)

```js
const collaborationAudit = createHandOfGodAuditBridge(collaborationRuntime, {
  store: auditStore,
  source: "collaboration",
  mutatingMethods: ["createTask", "assign", "transition", "handoff"],
  partitionForCall: () => "collaboration-audit",
  actorIdForEvent: event => event.actorId,
  planIdForEvent: () => "collaboration-audit",
  readEvents: (runtime, method, args, cursor) => runtime.getAuditLog(cursor)
});
```

### Owner consent runtime (one shared audit partition)

```js
const consentAudit = createHandOfGodAuditBridge(consentRuntime, {
  store: auditStore,
  source: "owner_consent",
  mutatingMethods: ["requestGrant", "authorize", "revoke", "listGrants"],
  partitionForCall: () => "owner-consent-audit",
  actorIdForEvent: event => event.actorId,
  planIdForEvent: () => "owner-consent-audit",
  readEvents: (runtime, method, args, cursor) => runtime.getAuditLog(cursor)
});
```

### Parallel planner (one bridge instance per plan)

```js
const parallelAudit = createHandOfGodAuditBridge(parallelRuntime, {
  store: auditStore,
  source: "parallel_work",
  mutatingMethods: ["createPlan", "claimReady", "submitResult", "verifyResult", "merge", "cancel"],
  partitionForCall: (method, args) => method === "createPlan" ? args[0].planId : args[0],
  actorIdForEvent: event => event.actorId,
  planIdForEvent: (event, method, args) => method === "createPlan" ? args[0].planId : args[0],
  readEvents: (runtime, method, args, cursor) => {
    const planId = method === "createPlan" ? args[0].planId : args[0];
    return runtime.getAuditLog(planId, cursor);
  }
});
```

A single parallel bridge can track multiple plan partitions, but each plan's audit sequence must start at the known persisted checkpoint. Supply `initialSequence` only when the host has loaded and verified that checkpoint. The examples above are wiring patterns; they are not connected to the deployed application server by this PR.


The consent runtime emits audit entries for grant issuance, revocation, expiry, and both allowed and denied authorization decisions. The host must pass the authenticated actor identity to the runtime; the runtime cannot independently authenticate a requester.


## Restart cursor recovery

Before constructing a bridge, load the checkpoint for each audit partition:

```js
const checkpoint = await auditStore.getCheckpoint("parallel-plan-123");
const bridge = createHandOfGodAuditBridge(runtime, {
  store: auditStore,
  initialSequences: { "parallel-plan-123": checkpoint.sequence },
  // other runtime-specific options...
});
```

For hash-chain verification of a later page, pass the previous page's final sequence and hash to `verifyChain(page, { previousSequence, previousHash })`. The audit cursor can resume without replaying already-persisted events. This recovers the audit stream position only; it does not restore the runtime's business state.
