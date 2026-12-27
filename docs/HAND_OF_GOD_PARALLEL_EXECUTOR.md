# HAND OF GOD Parallel Work Executor

The executor is the host integration boundary for the parallel plan coordinator. It schedules one ready part per worker slot, authorizes that exact worker/plan/part through an owner consent grant, calls a trusted worker adapter, requires an evidence reference, requests independent verification, and merges only after all parts are accepted.

## Required host contracts
- `workerAdapter.runPart({ planId, part, workerId, authorization })` returns `{ output, evidenceRef }`. In production this adapter must route work to an authenticated agent and the isolated sandbox runner; it must not run generated code in the main backend process.
- `verifierAdapter.verifyPart(...)` returns `{ accepted, verifierId, reason }`; verifier identity must be authenticated and independent of the worker.
- `grantIdForPart(part, workerId, planId)` resolves an individual narrow grant. The consent runtime checks requester, resource, action and exact part ID before the worker adapter is called.
- Worker pool size bounds actual parallel calls. A plan may contain 120+ parts while only a smaller number run simultaneously; the scheduler feeds the next ready wave as slots free up.

This module is an adapter contract and orchestration loop, not proof that a production worker pool or sandbox has been connected. Persist plans and audit events transactionally before production use. Enforce owner identity, cancellation, per-run CPU/memory/deadline quotas and the global zero-spend policy in the host.
