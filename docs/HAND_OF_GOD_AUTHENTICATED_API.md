# HAND OF GOD authenticated server API

The server mounts `backend/routes/hand-of-god.js` under `/api/hand-of-god`. Every route uses the existing JWT authentication middleware and enters an `AsyncLocalStorage` actor context from `req.user.id`. The runtime never accepts a client-supplied actor ID.

## Configuration and startup

Set `HAND_OF_GOD_OWNER_USER_ID` to the exact existing `users.id` for the platform owner. Startup checks that the user exists before enabling the durable department, workforce and collaboration services. If the variable is absent or does not resolve, owner consent and runtime operations remain disabled. No owner ID or secret is added to source control.

The server initializes PostgreSQL state and consent schemas before opening the HTTP listener. The workforce/collaboration aggregate pair is restored before the API is exposed. A half-present pair causes startup failure rather than silently creating empty state.

## Endpoints

- `GET /api/hand-of-god/status`
- `GET /api/hand-of-god/departments/proposals`
- `POST /api/hand-of-god/departments/proposals` (owner only)
- `POST /api/hand-of-god/departments/proposals/:proposalId/transition` (owner for ordinary transitions and activation; independent non-creator reviewer for verification; activation requires an exact proposal consent grant)
- `GET /api/hand-of-god/tasks`
- `GET /api/hand-of-god/agents` (owner only)
- `POST /api/hand-of-god/agents` (owner only)
- `POST /api/hand-of-god/tasks` (owner only)
- `POST /api/hand-of-god/tasks/:taskId/assign` (owner only)
- `POST /api/hand-of-god/tasks/:taskId/transition`
- `POST /api/hand-of-god/tasks/:taskId/handoff` (owner only)
- `GET /api/hand-of-god/consent/grants` (owner only)
- `POST /api/hand-of-god/consent/grants` (owner only)
- `DELETE /api/hand-of-god/consent/grants/:grantId` (owner only)

A consent grant must name the exact requester, resource `hand_of_god_task`, action `run_authorized_test`, explicit target task ID and expiry. Wildcard target IDs are rejected. The owner can revoke grants; activation rechecks the grant against PostgreSQL immediately before the state transition.

## Current operational limits

- `executionEnabled` remains false. The task API coordinates tasks; it does not execute arbitrary code.
- A trusted independent completion verifier is not yet configured in the production server. Therefore task completion is intentionally blocked until that verifier is supplied. Client-supplied `verified: true` is ignored.
- Agent identities are logical workforce IDs. A production worker-authentication bridge mapping real worker identities to these IDs is still required before specialist agents can independently call the API.
- The service queue serializes a single server instance; PostgreSQL optimistic revisions prevent silent overwrites across instances. Production multi-instance deployment should use one active coordinator/leader or a database-backed command lock.
- No production owner environment variable has been set by this change, and no deployment or paid infrastructure was started.
