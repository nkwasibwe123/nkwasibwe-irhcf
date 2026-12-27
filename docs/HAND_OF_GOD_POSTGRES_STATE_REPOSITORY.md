# HAND OF GOD PostgreSQL state repository

This module stores versioned aggregate snapshots and a transactional revision event for HAND OF GOD state. Supported aggregate categories are department runtime, collaboration runtime, parallel plan and workforce registry.

## Guarantees

- A transaction-scoped advisory lock serializes writes to the same aggregate.
- `expectedRevision` provides optimistic concurrency. Stale writers receive `STATE_REVISION_CONFLICT` with expected and actual revisions.
- Snapshot and corresponding revision event commit atomically.
- Snapshots are bounded to 2 MiB and 32 levels; cyclic values, non-plain objects, non-finite numbers and non-JSON values are rejected.
- A SHA-256 digest is stored and checked when loading a snapshot.
- Schema-version mismatches fail closed. Add an explicit migration before changing the configured schema version.
- Database errors reject the operation; callers must not continue with an unpersisted mutation.

## API

```js
const { createPostgresStateRepository } = require("./hand-of-god-postgres-state-repository");
const stateStore = createPostgresStateRepository(pool, { schemaVersion: 1 });
await stateStore.ensureSchema();

const saved = await stateStore.save({
  aggregateType: "parallel_plan",
  aggregateId: "plan-123",
  expectedRevision: 0,
  eventType: "plan_created",
  snapshot: { state: "planned", parts: [] },
  details: { source: "trusted-host" }
}, authenticatedActorId);

const restored = await stateStore.load("parallel_plan", "plan-123");
```

## Important integration boundary

This repository is storage infrastructure, not a runtime serializer or hydrator. The existing department, collaboration and parallel runtimes currently keep mutable state in memory and do not expose complete validated export/import APIs. Do not pass their internal Maps or closures directly to this repository. A host integration must define versioned, allowlisted DTO serializers and validators for each aggregate, restore snapshots before accepting work, and persist a new revision before acknowledging each state transition. If persistence fails after an in-memory mutation, quarantine and rebuild that runtime from the last durable snapshot; do not continue operating from divergent memory.

The owner-consent repository remains a separate source of truth. It must be available and checked immediately before each protected external operation. Audit snapshots do not grant permissions.

## Verification

- `node --test backend/core/hand-of-god-postgres-state-repository.test.js`
- `node --test backend/core/hand-of-god-postgres-state-repository.integration.test.js` (requires `DATABASE_URL`; skipped otherwise)

CI runs both unit and real PostgreSQL integration tests using the ephemeral PostgreSQL service.


## Atomic multi-aggregate commits and recovery discovery

The repository also exposes:

- `saveMany(inputs, authenticatedActorId)`: commits 1–32 distinct aggregate snapshots and their revision events in a single PostgreSQL transaction. It acquires advisory locks in stable aggregate-key order, checks every expected revision before each write, and rolls back all writes if any revision conflicts or any SQL statement fails.
- `listAggregates(type, { limit, afterAggregateId })`: discovers snapshots in stable aggregate-ID pages (1–500 rows) and verifies each snapshot hash and schema version before returning it.

Use `saveMany` when two aggregates must move together, such as workforce assignments and collaboration tasks. Separate calls to `save` are not a substitute: one can commit while the other fails.

The transaction is database-atomic. It does not make in-memory runtime changes atomic by itself; the host coordinator must restore both runtimes from their last committed snapshots when a command fails. Revision conflicts from another process must fail closed rather than be retried against stale memory.
