# HAND OF GOD workforce registry snapshots

The workforce registry now exposes explicit DTO methods:

- `exportState()` returns a versioned `workforce_registry` snapshot containing specialist agents and their task assignments.
- `restoreState(snapshot)` validates role templates against the canonical 26-role catalog, exact department and capability match, agent capacity/state, assignment uniqueness, timestamps, and consistency between active-assignment counters and assignment rows.
- Restore builds and validates temporary Maps first, then commits them into the registry only after all records pass. A malformed snapshot cannot partially populate the registry.
- Snapshot data is plain JSON DTO data; the runtime Maps are never serialized. Execution remains disabled.

## Restore constraints

- Each agent role must still exist in the canonical role-template catalog.
- Every assignment must reference a restored agent in the same department and use only capabilities declared by that role.
- The stored active-assignment count must equal the actual assignment records.
- `busy`, `assigned`, and `available` states must agree with the agent's capacity and current assignment count. Paused agents may retain existing assignments but cannot receive new work.
- Restore requires an empty registry; it never overwrites an existing in-memory workforce.

## Integration boundary

This is a codec API, not yet a production durable workforce service. A host must persist it through the PostgreSQL state repository, initialize it before dependent collaboration/task services, and coordinate workforce plus collaboration snapshots consistently. Do not pass the asynchronous durable facade directly into the current synchronous collaboration runtime adapter; a dedicated transactional host service is required for that integration.

## Tests

Unit tests cover a paused agent with active assignments, capacity/count consistency, role spoofing, capability mismatch, no partial restore, and duplicate restore protection.
