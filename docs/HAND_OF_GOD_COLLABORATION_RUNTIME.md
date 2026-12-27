# HAND OF GOD Collaboration Runtime

This module adds deterministic task collaboration on top of the department and logical workforce registries.

## Included
- Dependency-aware task creation and readiness.
- Department- and capability-bound assignment through the workforce registry, including capacity enforcement and assignment release.
- Explicit approval before a task can become active.
- Controlled state transitions, independent completion verification, and evidence references.
- Explicit handoff with a reason and a new eligible assignee, updating workforce assignment records.
- Append-only in-memory audit sequence and filtered task views.

## Security boundary
This is a coordination library, not an autonomous agent executor. It does not run code, call models, invoke a shell, access the network, grant credentials, or change permissions. Integrations must authenticate every actor, authorize each operation, persist audit records safely, and enforce scoped/revocable grants, budget policy, sandboxing, cancellation, and rate limits. The in-memory audit log is not durable storage and must be replaced or exported to an append-only persistent audit service before production use.

## Validation
Run:
`node --check backend/core/hand-of-god-collaboration-runtime.js`
`node --test backend/core/hand-of-god-collaboration-runtime.test.js`
