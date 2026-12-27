# HAND OF GOD PostgreSQL Audit Store

This module adds a durable, append-only audit event store for HAND OF GOD plan activity.

## Guarantees
- PostgreSQL transaction per append, parameterized SQL, and per-plan advisory transaction lock.
- Monotonic per-plan sequence numbers protected against concurrent writers.
- SHA-256 hash chain with a verifier for detecting accidental or unauthorized changes.
- Details are JSON-safe, bounded to 64 KiB, and redact common credential/token/secret field names.
- Database trigger rejects UPDATE and DELETE operations on the audit table.

## Use
```js
const pool = require("../db/pool");
const { createPostgresAuditStore } = require("./hand-of-god-postgres-audit-store");
const auditStore = createPostgresAuditStore(pool);
await auditStore.append({
  planId: "plan-123",
  actorId: "authenticated-owner",
  eventType: "plan_created",
  details: { partCount: 12 }
});
const events = await auditStore.list("plan-123");
if (!auditStore.verifyChain(events)) throw new Error("Audit chain verification failed");
```

The module creates its own table and trigger lazily; it does not alter existing tables. For production, use a dedicated database role with INSERT and SELECT privileges on this table and no UPDATE/DELETE privileges. A database owner/superuser can still alter triggers or data, so this is tamper-evident logging, not cryptographic proof against a fully privileged database administrator.

## Integration boundary
This is a persistence adapter, not yet wired into the in-memory department, consent, collaboration, parallel planner, or executor event emitters. A host must forward authenticated events to `append`, handle persistence failures as fail-closed for protected actions, and load/reconcile persisted history at startup. No cloud worker, sandbox, or paid service is started by this module.
