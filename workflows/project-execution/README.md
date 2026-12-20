# IRHCF Project Execution Workflow

This isolated Render Workflows SDK 1.x service delegates project execution to the existing durable Nkwasibwe IRHCF Task Engine.

## Implemented source

- `prepare_project_run`: validates a request and returns the canonical Understand → Plan → Execute → Test → Repair → Verify → Deliver stages without executing work.
- `execute_project_with_irhcf`: a Render Flow that validates a request, submits it once, and polls the durable Task Engine through short persisted steps. It uses Render Flow suspension between polls rather than holding an active task process while waiting.
- `bridge_client.py`: uses HTTPS, a dedicated bearer secret, request ID idempotency, bounded polling, backoff, redirect refusal, and fail-closed verification.
- `backend/routes/workflow-bridge.js`: private bridge endpoints, durable idempotency table, account-scoped task lookup, and a redacted verification projection.
- Task Engine task creation accepts a caller-owned PostgreSQL transaction so the idempotency record and task insert commit or roll back together.

## Required workflow inputs

```json
{
  "requestId": "stable-unique-request-id",
  "userId": "authenticated-irhcf-user-id",
  "description": "Build the requested project",
  "requirements": [
    {"id": "R1", "text": "First mandatory requirement"},
    {"id": "R2", "text": "Second mandatory requirement"}
  ]
}
```

The caller must preserve the same `requestId` when retrying the same request. Reusing it with a different account is rejected; reusing it for the same account returns the original task ID.

**Authorization gate:** `userId` is trusted only when the flow is started by the authenticated IRHCF backend launcher. The launcher is implemented and covered by tests, derives the account ID from the database-backed authentication middleware, and ignores caller-supplied IDs. Do not expose direct Render Workflow triggering to end users. The launcher remains disabled until its Render API credentials and registered flow slug are configured after explicit cost/security approval.

## Required environment configuration

Configure these only after the backend code is reviewed and deployed to a test environment:

- Backend: `IRHCF_WORKFLOW_BRIDGE_TOKEN` — a dedicated random secret of at least 32 characters. It is not the JWT signing secret.
- Workflow: `IRHCF_WORKFLOW_BRIDGE_URL` — the HTTPS base URL ending in `/internal/workflow-bridge`.
- Workflow: `IRHCF_WORKFLOW_BRIDGE_TOKEN` — the exact same secret, stored as a secret and never as task input.
- Optional workflow: `IRHCF_WORKFLOW_POLL_TIMEOUT_SECONDS` — bounded between 30 and 1200 seconds (default 900).

The bridge is disabled (503) if the backend secret is unset. Do not place secrets in source, request JSON, task metadata, logs, or GitHub commits.

## Verification rules

The workflow accepts completion only when the Task Engine status is exactly `COMPLETED`, its persisted verifier says `verified: true`, and the persisted requirement coverage also says `verified: true`. It never treats progress=100 or a non-empty result as proof of completion. Raw task results, prompts, agent step payloads, and credentials are not returned by the bridge.

## Tests

- Python bridge client tests use a local HTTP test server; they cover TLS URL validation, requirement preservation, authenticated submit/poll, and rejection of unverified completion. The deployed Flow uses short persisted steps plus `ctx.sleep` suspension between polls to avoid idle active compute.
- Node tests cover caller-owned transaction use, bearer authentication, request ID idempotency, cross-account request ID conflicts, account-scoped lookup, redacted result projection, and schema setup.
- GitHub Actions runs Python SDK/contract checks plus Node syntax and bridge tests.

## Not yet verified / not activated

- This source has not been deployed to Render.
- No bridge secret or workflow URL has been configured in Render.
- No live end-to-end request has been sent to a deployed backend.
- Worker restart, real PostgreSQL concurrency, and production integration tests still require a non-production database and service.
- No paid Render Workflow compute has been started.

Deployment remains disabled pending review, test-environment configuration, and explicit cost approval.
