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
