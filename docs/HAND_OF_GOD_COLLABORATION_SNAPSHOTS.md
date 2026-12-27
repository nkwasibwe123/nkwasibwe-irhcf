# HAND OF GOD collaboration runtime snapshots

The collaboration runtime now exposes versioned DTO methods:

- `exportState()` emits `{ schemaVersion: 1, aggregateType: "collaboration_runtime", runtime }`.
- `restoreState(snapshot)` validates the task catalog, exact task/department/actor identifiers, states, capabilities, timestamps, dependency references and cycles, plus contiguous audit sequence and task references.
- Restore validates all tasks and audit entries into temporary structures before mutating the runtime. Invalid data cannot partially populate the task map.
- Runtime Maps and closures are never serialized. Every restored task retains `executionEnabled: false`.

## Workforce consistency

Collaboration assignment state and workforce assignment state are related but separate aggregates.

When restoring an assigned non-terminal task, the collaboration runtime requires a workforce adapter that can resolve both `getAgent` and `getAssignment`. The exact task ID, agent ID, department and required capabilities must match the already-restored workforce registry. A completed/cancelled task must not still have an active workforce assignment.

Restore order for a host is therefore:
1. Load and validate the durable workforce snapshot.
2. Rebuild the workforce registry from that snapshot.
3. Load and restore the collaboration snapshot against that registry.
4. Only then expose task operations to authenticated routes.

If the collaboration snapshot has an active assignee but the workforce assignment is missing or mismatched, restoration fails closed. A collaboration runtime with active assignments cannot be restored without a workforce adapter.

## Durability and atomicity boundary

This codec does not itself persist data or make a multi-aggregate transaction atomic. A production task service must coordinate workforce assignment/release and collaboration state in one transactional command boundary, or use a durable outbox/saga with idempotent recovery. Persisting only one aggregate after mutating the other can leave a mismatch; do not acknowledge such a command as successful.

The current collaboration runtime still uses a synchronous workforce adapter. Do not pass an asynchronous durable workforce facade directly into it. The host must provide a synchronous in-memory registry restored from durable state, and coordinate both snapshots transactionally around mutations before production exposure.

## Tests

The existing collaboration Node.js test suite now includes:
- round-trip restore of dependent tasks, an active assignment and audit history;
- restore of completed tasks without recreating released workforce assignments;
- rejection of unsupported schema versions and dependency cycles without partial state;
- rejection of missing/mismatched workforce assignment records.

These tests run in the existing HAND OF GOD collaboration CI step. Passing CI validates the codec tests, not a production task API or cross-aggregate transaction implementation.
