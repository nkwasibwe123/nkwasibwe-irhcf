# Android phone-polling local AI bridge

Status: design checkpoint only. This document does not enable a worker or change production.

## Goal

Let an Android Termux worker use a local llama.cpp server and initiate outbound HTTPS requests to the existing IRHCF backend. The backend must never connect directly to the phone's localhost address and no public tunnel is required.

## Existing verified building blocks

- `backend/core/task-engine.js` persists tasks in PostgreSQL, claims tasks with worker ownership, writes progress/checkpoints, heartbeats leases, retries failures, and verifies results.
- `backend/server.js` creates the TaskEngine and mounts authenticated API routes.
- `backend/routes/capability-lifecycle-routes.js` demonstrates account-scoped authenticated route patterns.
- The phone's llama.cpp server is bound to `127.0.0.1:8080` and requires a local API key. The API key must remain on the phone.

## Required design before implementation

1. **Dedicated worker identity:** provision a separate revocable worker credential. Never reuse the user's JWT, local llama.cpp key, or a shared static credential. Store only a salted/hashed verifier server-side; compare in constant time. Scope each worker to an account and allow revocation/rotation.
2. **Task eligibility:** only tasks explicitly delegated to the phone worker may be claimed. Do not let the phone claim arbitrary account tasks or tasks requiring tools it cannot run.
3. **Atomic claim:** use a PostgreSQL transaction and row locking (for example `FOR UPDATE SKIP LOCKED`) to assign a short lease to one worker. Return only the minimum prompt/context required.
4. **Lease and idempotency:** require lease token + task ID for heartbeat, progress, and completion. Reject stale/foreign workers. Make completion idempotent and bound request sizes.
5. **Execution restrictions:** the Termux worker may call only the local llama.cpp chat-completions endpoint. It must not execute model-generated shell commands, scripts, deployments, or arbitrary tools.
6. **Failure handling:** use bounded retries, lease expiry, backoff, cancellation checks, and explicit provider errors. Never report success unless backend verification passes.
7. **Privacy:** redact secrets from logs, avoid logging full prompts by default, and do not expose artifacts or other users' tasks.
8. **Operational limits:** Android may suspend Termux or kill background processes. Show worker heartbeat/last-seen status and clearly mark the phone worker as offline when its lease expires.

## API shape to implement and test

- `POST /api/local-workers/register`: authenticated account owner provisions/revokes a worker; one-time credential returned only at provisioning.
- `POST /api/local-workers/claim`: worker-authenticated atomic claim; returns 204 when no eligible work exists.
- `POST /api/local-workers/:taskId/heartbeat`: renew lease with worker credential and lease token.
- `POST /api/local-workers/:taskId/progress`: bounded progress/checkpoint update.
- `POST /api/local-workers/:taskId/complete`: submit model output; backend validates ownership, output shape and size, then routes through existing verification before marking complete.
- `POST /api/local-workers/:taskId/fail`: record bounded error and retry policy.

These are proposed endpoints, not existing routes.

## Acceptance tests

- Unauthenticated and revoked workers are rejected.
- Worker A cannot claim or mutate Worker B's lease or another user's task.
- Two workers cannot claim the same task concurrently.
- Expired leases are recoverable without accepting stale completion.
- Oversized, malformed, duplicate, and out-of-order requests are rejected safely.
- Model output cannot trigger shell execution or deployment.
- Completion is not marked verified unless the existing verifier succeeds.
- Worker offline state is visible after heartbeat expiry.
- Tests run without a paid provider or public tunnel.

## Rollout gates

Do not merge or deploy until implementation, unit/integration tests, security review, and CI pass. Production environment variables and database migrations require a separate explicit approval. No claim of autonomous self-building capability is valid until an end-to-end task is demonstrated with persisted activity, verified artifacts, and a successful test run.
