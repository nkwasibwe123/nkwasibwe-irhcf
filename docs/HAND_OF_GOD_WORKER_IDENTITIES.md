# HAND OF GOD authenticated worker identities

## Purpose

A registered logical HAND OF GOD agent is not a login identity. A real IRHCF account must be explicitly bound by the configured platform owner before it can submit assigned work for review or mark its assigned task blocked/resumed.

The binding uses the existing authenticated IRHCF JWT principal (`users.id`). The client cannot choose an acting agent ID in a task transition request.

## Owner-only endpoints

All routes are mounted under `/api/hand-of-god` and require the existing `authenticateToken` middleware.

- `GET /api/hand-of-god/me` — return the authenticated caller's own numeric principal ID and booleans indicating whether the configured owner identity is present/verified and whether this caller is the owner. It never returns another user's ID or reveals the configured owner ID to non-owners. Use this endpoint to identify the correct `users.id` before configuring `HAND_OF_GOD_OWNER_USER_ID` through the authorized deployment settings.

- `GET /agents/identities` — list current, unexpired mappings.
- `POST /agents/:agentId/identity` — bind an existing registered agent to an existing IRHCF user.
- `DELETE /agents/identities/:principalId` — revoke the current mapping for a user.

Example request body for binding:

```json
{
  "mappingId": "mapping-2026-001",
  "principalId": "42",
  "expiresAt": "2026-12-28T12:00:00.000Z"
}
```

The agent ID is taken from the URL and must already exist in the workforce registry. User IDs are positive numeric IDs from the existing `users.id` SERIAL primary key. Mapping expiry must be in the future and no more than 30 days away. A principal can have one active agent mapping, and an agent can have one active principal mapping. Rebinding atomically supersedes the previous active mapping and records an event.

## Task permissions

- The owner remains responsible for creating/assigning tasks and authorizing activation.
- A mapped account can submit a task to `review`, or move its own task to `blocked` / `ready`, only when its currently active mapping resolves to the exact assigned agent ID.
- Missing, expired, revoked, or mismatched mappings fail closed.
- Completion still requires a separate trusted independent verifier. The assignee cannot verify their own work.
- The authenticated user ID remains the audit actor; the mapped agent ID is used only for assignment comparison.

## Security boundaries

The mapping is not an API key, password, session token, or general-purpose role. It grants no shell access, arbitrary code execution, provider credentials, network access, external account access, or ability to bypass owner consent. It does not enable sandbox execution. All external operations remain disabled until separate scoped consent, worker execution, sandbox isolation, and independent evidence verification are configured.

The configured `HAND_OF_GOD_OWNER_USER_ID` must be the actual numeric `users.id` value. Do not infer it from a display name or email. No production environment variable is changed by this feature branch.


## Durable execution evidence and independent completion

The server initializes `hand_of_god_execution_evidence` in PostgreSQL when the owner identity is verified. Successful sandbox results can be appended through the trusted sandbox worker adapter when it is constructed with the server's `executionEvidenceRepository`. The adapter binds each record to the collaboration task ID, part ID, logical worker ID, owner-consent grant ID and isolated runner ID. It stores a SHA-256 digest of the bounded output and accepts only exit code zero plus a recognized hardened-container or microVM isolation report accompanied by a valid HMAC-SHA256 attestation verified by the IRHCF client. An unsigned runner response or a modified output/isolation/runner ID is rejected before evidence is written. The runner and main app must share a separate high-entropy `IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET` (at least 32 characters), in addition to the bearer token; never reuse or commit either secret.

Evidence rows are protected by a database trigger against UPDATE and DELETE. The task completion verifier checks that the evidence reference exists, belongs to the exact task and assigned agent, records a successful isolated run, and is reviewed by a different authenticated verifier. A trusted `isIndependentVerifier` policy must be injected by the host before the completion verifier reports ready. Without that policy, task completion stays disabled.

For parallel work, pass the collaboration task ID as the third argument to `runPlan(planId, workerIds, taskId)`; the executor forwards it to the sandbox adapter so evidence is attached to the task, not merely to a plan label. Configure the sandbox adapter with the same `executionEvidenceRepository` returned by the server integration. No sandbox run is automatically started by enabling this repository.


## Owner-managed independent verifiers

The verified owner can manage a separate list of IRHCF user accounts authorized to independently review completed tasks:

- `GET /api/hand-of-god/verifiers`
- `POST /api/hand-of-god/verifiers` with `{ "principalId": "42" }`
- `DELETE /api/hand-of-god/verifiers/42`

The reviewer must be an existing IRHCF account. Registration and revocation are audited in PostgreSQL. The default authorization expires after one year and can be revoked by the owner. A verifier cannot be the task assignee or the task creator. A configured reviewer list does not by itself prove task correctness: the completion flow also requires a matching immutable sandbox evidence record for the exact task and assigned agent. The verifier registry is empty by default, so completion fails closed until the owner explicitly registers reviewers.


## Host sandbox adapter wiring

The server integration exposes `getRuntimeServices().createSandboxWorkerAdapter()` only when trusted host code supplies either a `prepareSandboxJob` function or a `sandboxTemplateResolver` at startup. The latter is wrapped by `createManifestSandboxPlanner`, which passes plan/part/worker identifiers, department, declared capabilities/outputs, and a bounded task brief (as data) to the trusted resolver. The brief may guide source-file generation, but it is never interpreted as a shell command or allowed to select a command outside the fixed runner allowlist. The resolver must select a reviewed, deterministic application-owned template and return only bounded files, an allowlisted command, optional entry filename, and bounded timeout. The worker adapter independently revalidates file paths, file sizes, command, timeout, and manifest keys even when a custom planner or test runner is injected. Never derive shell commands directly from a user's natural-language prompt. An optional `runSandboxCommand` host adapter can be injected for tests or a separately configured runner.

The factory being available does not start a worker or enable task execution. The runner still needs to be configured, the zero-cost policy must permit it, and each part must have exact owner consent. Production currently has no verified claim of an active HAND OF GOD sandbox worker or completed live task.


## Owner-only parallel task dispatch

The server integration exposes durable plan creation, status and dispatch only when a trusted sandbox job planner/runner is injected, the PostgreSQL consent, immutable evidence, verifier registry and collaboration services have initialized, and the host supplies `resolveIndependentVerifierPrincipalId`. That resolver must return a separately authenticated, owner-registered reviewer account; it must never reuse the owner/task creator or the assigned worker. The HTTP owner who dispatches a plan is not automatically accepted as the reviewer. Without this separate trusted reviewer resolver, the parallel coordinator remains disabled. Plan snapshots are persisted through the shared PostgreSQL state repository; per-part grants are resolved by exact requester, plan, action and part ID. The task creator is read from the durable collaboration task, which must already be owner-approved and active.

The owner-only endpoint is:

- `POST /api/hand-of-god/plans` — create a durable plan with a unique `planId`, title, description, parts and optional bounded concurrency.
- `GET /api/hand-of-god/plans/:planId` — read the durable plan snapshot and audit log.
- `POST /api/hand-of-god/plans/:planId/execute` — execute a previously created plan.

Example body:

```json
{
  "taskId": "existing-collaboration-task-id",
  "workerIds": ["registered-agent-1", "registered-agent-2"]
}
```

The collaboration task must already be owner-approved and active. The executor claims bounded work, checks each exact per-part consent grant, reserves specialist capacity through durable workforce mutations before dispatch, runs the trusted sandbox adapter, records immutable evidence bound to the collaboration task and exact consent grant, checks a separately resolved authenticated reviewer against the verifier registry, and merges only independently accepted parts. Capacity is released after each sandbox run, including failed runs. A failed part cancels the remaining plan. The logical maximum of 256 parts is not a promise of 256 physical sandboxes; actual parallelism is limited by the plan's configured concurrency and the sandbox runner's capacity.

These routes are intentionally unavailable unless the trusted host planner and runner are configured. The current production server startup does not inject a trusted sandbox planner/runner, so this branch does not claim that live dispatch is enabled. No shell command is generated from user text, and no paid infrastructure is enabled by this change.
