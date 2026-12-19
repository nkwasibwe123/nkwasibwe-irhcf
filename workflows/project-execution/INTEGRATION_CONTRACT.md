# IRHCF Task Engine bridge contract (design gate)

This document defines the integration boundary implemented in the isolated feature branch. The bridge is mounted in source but remains disabled until a dedicated backend secret is configured; it has not been deployed or connected to production.

## Ownership

- Render Workflow owns orchestration, durable waiting/retry, and workflow-level correlation.
- IRHCF Task Engine owns task execution, agent runs/steps, task checkpoints, repair, verification, and final artifacts.
- A workflow must never set a task to COMPLETED or synthesize verification evidence.

## Required API surface

The backend implementation must expose a private service-to-service route, separate from user JWT routes:

- `POST /internal/workflow-bridge/v1/tasks`
  - Auth: dedicated high-entropy shared secret in an Authorization bearer header, compared in constant time; reject when secret is unset.
  - Body: `requestId`, `userId`, `task`, and optional `sessionId`. The bridge adds its own minimal metadata; callers cannot inject arbitrary task metadata.
  - Response: `taskId`, `status`, `created`.
  - Idempotency: durable unique constraint on (workflow provider, requestId). Duplicate requests return the original task ID, never create a second task.
- `GET /internal/workflow-bridge/v1/tasks/:taskId?userId=...`
  - Return only task ID, owner, status, progress, progress message, timestamps, and a small allowlisted verification summary.
  - Do not expose prompts, raw task result, agent step inputs/outputs, tokens, or artifacts.
  - Enforce task ownership for the supplied user ID.

The internal route must use a separate secret from JWT signing keys. Never place a user's JWT or the bridge secret inside workflow input, task metadata, logs, or result payloads. Secrets belong only in the workflow/backend secret stores.

The workflow's `userId` input is trusted only when a backend endpoint has authenticated the user and launched the Render Flow server-to-server. Direct end-user triggering of the Render Workflow must not be exposed. That authenticated launcher is not implemented yet; keep the bridge secret unset and do not deploy this flow for user traffic until the launcher is built and tested.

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

The bridge source, transaction-scoped idempotency path, and workflow HTTP client are now implemented in the feature branch. Until all integration gates pass in a non-production environment, do not configure the bridge secret or create/deploy a Render Workflow. The Python workflow must fail closed if its bridge configuration is missing.
