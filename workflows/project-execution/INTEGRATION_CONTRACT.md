# IRHCF Task Engine bridge contract (design gate)

This document defines the integration boundary before any Render Workflow can create or poll production tasks. It is a contract, not an enabled endpoint.

## Ownership

- Render Workflow owns orchestration, durable waiting/retry, and workflow-level correlation.
- IRHCF Task Engine owns task execution, agent runs/steps, task checkpoints, repair, verification, and final artifacts.
- A workflow must never set a task to COMPLETED or synthesize verification evidence.

## Required API surface

The backend implementation must expose a private service-to-service route, separate from user JWT routes:

- `POST /internal/workflow-bridge/v1/tasks`
  - Auth: dedicated high-entropy shared secret in an Authorization bearer header, compared in constant time; reject when secret is unset.
  - Body: `requestId`, `userId`, `task`, optional `sessionId`, bounded metadata.
  - Response: `taskId`, `status`, `created`.
  - Idempotency: durable unique constraint on (workflow provider, requestId). Duplicate requests return the original task ID, never create a second task.
- `GET /internal/workflow-bridge/v1/tasks/:taskId?userId=...`
  - Return only task ID, owner, status, progress, progress message, timestamps, and a small allowlisted verification summary.
  - Do not expose prompts, raw task result, agent step inputs/outputs, tokens, or artifacts.
  - Enforce task ownership for the supplied user ID.

The internal route must use a separate secret from JWT signing keys. Never place a user's JWT or the bridge secret inside workflow input, task metadata, logs, or result payloads. Secrets belong only in the workflow/backend secret stores.

## Lifecycle mapping

| Task Engine state | Workflow behavior |
| --- | --- |
| PLANNED | wait/poll |
| RUNNING | wait/poll |
| WAITING_FOR_TOOL / WAITING_FOR_USER | wait; do not mark complete |
| PAUSED | stop polling or wait for explicit resume |
| REPAIRING / VERIFYING | wait/poll |
| COMPLETED | accept only if backend verification summary is explicitly verified |
| FAILED / CANCELLED | return terminal failure/cancellation |

Polling must use bounded exponential backoff, a maximum deadline, and cancellation handling. Workflow retries must reuse the same requestId so task creation remains idempotent.

## Completion gate

A successful workflow result requires all of the following:

1. Task Engine status is exactly COMPLETED.
2. Backend's persisted verifier summary says `verified: true`.
3. Every required requirement ID is covered by verified evidence.
4. No required artifact is missing or unverified.
5. The response belongs to the same task ID and user ID submitted by this workflow.

A non-empty result string or progress=100 is not sufficient.

## Required backend tests before enabling

- missing/incorrect secret -> 401/503, no task created;
- duplicate requestId under concurrent requests -> one task only;
- cross-user task lookup -> not found;
- task status projection redacts raw results and secrets;
- every lifecycle state maps correctly;
- COMPLETED without verifier evidence -> workflow fails closed;
- partial requirement/artifact coverage -> workflow fails closed;
- timeout, retry, duplicate delivery, cancellation and database restart behavior;
- audit logs contain correlation IDs but no credentials or prompt payloads.

## Activation checklist

- [ ] Add database migration for durable idempotency keys and unique constraint.
- [ ] Implement and unit-test private backend routes.
- [ ] Add route mounting only after reviewing the server's existing initialization order.
- [ ] Configure matching secrets in backend and Render Workflow only after explicit cost/security review.
- [ ] Run integration tests against a non-production environment.
- [ ] Confirm Render Workflow cost and spend controls before creating/deploying a workflow service.

Until every gate passes, the Python prototype remains plan-only and must not create production tasks.
