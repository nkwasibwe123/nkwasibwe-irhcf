# Durable parallel execution bridge

## Why this adapter exists

`createParallelWorkExecutor()` targets the deterministic in-memory parallel runtime and invokes its state transitions synchronously. `createDurableParallelPlan()` wraps that runtime in `createDurableRuntime()`; its mutations are asynchronous, serialized, and only resolve after the snapshot and audit event have been committed. Passing the durable facade to the synchronous executor would therefore let promises be mistaken for snapshots or claim results.

Use `createDurableParallelWorkExecutor()` with an initialized durable plan instead. It awaits every claim, result submission, verification decision, cancellation, and merge.

## Required trusted integrations

- `runtime`: initialized `createDurableParallelPlan()` facade.
- `consentRuntime.authorize()`: validates a per-part, per-worker owner consent grant.
- `workerAdapter.runPart()`: trusted worker integration; production workers must run in the isolated sandbox and enforce task-scoped IO, budgets, cancellation and secrets policy.
- `verifierAdapter.verifyPart()`: independent verifier. The worker cannot verify its own result.
- `grantIdForPart(part, workerId, planId)`: resolves the exact consent grant for the work part.
- `workerForPart(part, workerIds, planId)`: chooses a registered worker that actually matches the part's department and required capabilities and has available capacity.
- `mergeActorId`: authenticated actor identity recorded for merge/cancellation.

The worker resolver is intentionally required. A simple round-robin pool is unsafe because the durable plan's first ready part may require a specialist from a particular department. The resolver must not trust worker IDs supplied by an untrusted client; bind them to authenticated registry records and current capacity.

## Execution guarantees

1. Plan parts are selected from the durable snapshot and assigned to compatible workers.
2. Each claim is persisted before the corresponding worker is started.
3. Owner consent is checked for the exact plan, worker, action, scope and part.
4. Worker output must include a non-empty evidence reference and the exact authorized grant ID.
5. Output is durably submitted before independent verification.
6. A verifier different from the worker must accept the result before dependent parts become ready.
7. A failure or rejection attempts to durably cancel the plan; if cancellation cannot be committed, the adapter surfaces both errors.
8. Merge is allowed only after the durable plan reports the review state.

## Important limits

This adapter does not itself create consent grants, authenticate users, provision agents, or provide a sandbox. It does not make the workforce registry durable. The host must supply those integrations and must ensure that `workerForPart` respects real capacity. A worker pool that does not contain an eligible specialist causes a fail-closed error; it must not silently substitute a different role.

The adapter uses the durable facade's serialized mutations. Worker executions within a claimed wave may run concurrently, bounded by the plan's configured concurrency and the worker resolver's capacity policy. A production integration should also add lease expiry/reconciliation for workers that disappear after a claim; this module does not claim exactly-once execution.
