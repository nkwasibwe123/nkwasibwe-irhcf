# HAND OF GOD authenticated server API

The server mounts `backend/routes/hand-of-god.js` under `/api/hand-of-god`. Every route uses the existing JWT authentication middleware and enters an `AsyncLocalStorage` actor context from `req.user.id`. The runtime never accepts a client-supplied actor ID.

## Configuration and startup

Set `HAND_OF_GOD_OWNER_USER_ID` to the exact existing `users.id` for the platform owner. Startup checks that the user exists before enabling the durable department, workforce and collaboration services. If the variable is absent or does not resolve, owner consent and runtime operations remain disabled. No owner ID or secret is added to source control.

The server initializes PostgreSQL state and consent schemas before opening the HTTP listener. The workforce/collaboration aggregate pair is restored before the API is exposed. A half-present pair causes startup failure rather than silently creating empty state.

## Endpoints

- `GET /api/hand-of-god/me` (returns only the authenticated caller's principal ID and owner readiness flags)
- `GET /api/hand-of-god/status`
- `GET /api/hand-of-god/departments/proposals`
- `POST /api/hand-of-god/departments/proposals` (owner only)
- `POST /api/hand-of-god/departments/proposals/:proposalId/transition` (owner for ordinary transitions and activation; independent non-creator reviewer for verification; activation requires an exact proposal consent grant)
- `GET /api/hand-of-god/tasks`
- `GET /api/hand-of-god/tasks/:taskId/review-evidence?evidenceRef=sandbox-runner:<runner-id>` (authenticated independent reviewer only; task must be in `review` state)
- `GET /api/hand-of-god/agents` (owner only)
- `POST /api/hand-of-god/agents` (owner only)
- `GET /api/hand-of-god/agents/identities` (owner only)
- `POST /api/hand-of-god/agents/:agentId/identity` (owner only; binds an existing authenticated user to one logical worker for at most 30 days)
- `DELETE /api/hand-of-god/agents/identities/:principalId` (owner only)
- `POST /api/hand-of-god/tasks` (owner only)
- `POST /api/hand-of-god/tasks/:taskId/assign` (owner only)
- `POST /api/hand-of-god/tasks/:taskId/transition`
- `POST /api/hand-of-god/tasks/:taskId/handoff` (owner only)
- `GET /api/hand-of-god/verifiers` (owner only)
- `POST /api/hand-of-god/verifiers` (owner only; registers an existing non-owner user as an independent verifier)
- `DELETE /api/hand-of-god/verifiers/:principalId` (owner only)
- `POST /api/hand-of-god/plans` (owner only; requires a verified owner and durable PostgreSQL plan storage, but does not enable execution)
- `GET /api/hand-of-god/plans/:planId` (owner only; reads the persisted snapshot and audit trail even while sandbox execution is disabled)
- `POST /api/hand-of-god/plans/:planId/execute` (owner only; execution remains disabled unless all trusted adapters are configured)
- `GET /api/hand-of-god/consent/grants` (owner only)
- `POST /api/hand-of-god/consent/grants` (owner only; requires the exact `ownerApproval: \"APPROVE HAND OF GOD CONSENT\"` confirmation and issues an active grant only after the owner reviews the requester, resource, actions, scopes, target IDs, and expiry)
- `GET /api/hand-of-god/consent/grants/:grantId/events?limit=50` (owner only; returns at most 100 recent append-only grant and authorization audit events; `afterEventId` enables bounded incremental reads)

The Owner Status workspace provides a read-only view of recent grants and audit events plus a manual grant-approval form. The form rechecks the authenticated owner session, requires all grant fields and exact target IDs, and asks the owner to type the confirmation phrase. The API independently enforces the confirmation phrase and owner-only authorization; browser checks are not treated as a security boundary.
- `DELETE /api/hand-of-god/consent/grants/:grantId` (owner only)

A consent grant must name the exact requester, resource, action, explicit target IDs and expiry. Wildcard target IDs are rejected. The owner can inspect a grant's append-only audit events through the events endpoint and revoke grants; authorization is rechecked against PostgreSQL immediately before each sandbox dispatch. Each sandbox evidence record is bound to the exact collaboration task, plan part, worker, and consent grant. To inspect evidence before completion, an authenticated independent reviewer fetches `GET /api/hand-of-god/tasks/:taskId/review-evidence?evidenceRef=...` while the task is in `review` state. The server checks the authenticated principal against the owner-managed reviewer registry, resolves worker identity mappings, rejects the assigned worker and task creator, and confirms the evidence belongs to the exact task and assigned worker. The response includes bounded stdout/stderr with common credential patterns redacted and a digest verified against the stored review payload. Each successful evidence read is recorded in a separate append-only PostgreSQL access log; the API fails closed if that audit event cannot be written. To submit a task for completion review, the authenticated independent reviewer sends `evidenceRef`, `evidencePartId`, and `evidenceGrantId`; the server checks all three against the immutable PostgreSQL evidence row. The reviewer must differ from both the assigned worker and task creator.

## Current operational limits

- `parallelPlanPersistence` becomes `ready` only after the configured owner is verified; plan creation and status/audit reads are available independently of sandbox readiness.
- `executionEnabled` remains false. The task API coordinates tasks; it does not execute arbitrary code.
- `executionEnabled` remains false. The production server does not yet inject the trusted sandbox template planner, separate reviewer-session resolver, or an independent output-quality review adapter. A registry entry alone is not accepted as proof that output passed review. No dedicated sandbox runner has been deployed or live-probed.
- Owner-managed worker identity mappings and reviewer registrations are durable PostgreSQL records, but remain unavailable until the exact owner `users.id` is configured and verified. Worker mappings expire within 30 days; verifier registrations expire within one year and can be revoked by the owner.
- The authenticated review-evidence API now provides a bounded, integrity-checked output package to eligible independent reviewers when a task is in `review` state. A full reviewer UI, artifact/source-file review, and explicit reviewer decision workflow are still required before production task execution is enabled. Secret redaction covers common token and key formats only; task outputs must never be treated as safe for public display.
- The service queue serializes a single server instance; PostgreSQL optimistic revisions prevent silent overwrites across instances. Production multi-instance deployment should use one active coordinator/leader or a database-backed command lock.
- No production owner environment variable has been set by this change, and no deployment or paid infrastructure was started.
