# HAND OF GOD department proposal registry

The department module now provides `createDepartmentRuntime()`, a stateful registry for work proposals, in addition to its existing pure routing, scoring and election helpers.

## Runtime operations

- `createProposal(input)` routes a proposal to a lead department and records collaborating departments.
- `transition(proposalId, nextState, actorId, evidence)` applies the existing strict lifecycle, including explicit approval before `in_progress` and independent evidence before `verified`.
- `getProposal`, `listProposals` and `getAuditLog` provide bounded reads.
- `exportState()` and `restoreState(snapshot)` provide a versioned `department_runtime` DTO.

## Snapshot guarantees

Restore validates proposal IDs, departments, capability routing, lifecycle states, timestamps, approval/execution flags, verification evidence and contiguous audit sequence. It builds temporary maps first and only populates the runtime after every proposal and audit entry passes. It refuses to overwrite a non-empty runtime.

A restored proposal always has `approvalRequired: true` and `executionAllowed: false`. A proposal marked verified must retain its verifier identity and evidence reference. Restoring a proposal never starts work or grants external access.

## Scope boundary

The registry stores proposal lifecycle and audit history. Department scoring and annual election remain deterministic functions that require externally supplied, independently verified evidence. This module does not establish the platform owner identity, authenticate actors, execute tasks, or authorize external systems. A production host must supply authenticated actor IDs and persist snapshots before acknowledging mutations.
