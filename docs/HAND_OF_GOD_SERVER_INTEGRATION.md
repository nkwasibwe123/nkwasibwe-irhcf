# HAND OF GOD server persistence bootstrap

The Express server now creates the HAND OF GOD PostgreSQL repositories during its existing pre-listen database startup sequence.

## What is connected

- `createHandOfGodServerIntegration` creates the durable state repository and initializes its PostgreSQL schema.
- If `HAND_OF_GOD_OWNER_USER_ID` is configured, the bootstrap checks that exact ID against the existing `users` table. It enables the PostgreSQL consent repository only when the user row exists.
- If the owner setting is absent or does not resolve, consent remains disabled. The service does not infer ownership from a display name, email, role, department election, request body or JWT claims.
- The authenticated `GET /api/hand-of-god/status` endpoint exposes readiness and explicit non-connected capabilities without returning the owner ID or database credentials.
- The server initializes the repositories before opening the HTTP listener. Database schema initialization failure follows the existing startup-failure path.

## Environment configuration

Set `HAND_OF_GOD_OWNER_USER_ID` to the exact existing primary key from the `users.id` column only after the account ownership has been independently verified. Do not set it from an unverified profile name or client request. If it is unset, state storage initializes but consent issuance/revocation remains unavailable.

## What is deliberately not connected yet

- The in-memory department, collaboration, workforce and parallel-plan runtimes are not instantiated by this bootstrap.
- No versioned runtime serializers or restore validators are registered yet. The state repository is ready, but `runtimePersistence` remains `not_connected`.
- No owner consent approval/revocation HTTP API or UI exists yet. The presence of a configured owner ID does not itself grant any permission.
- No agent execution, sandbox dispatch, external account access or privileged operation is enabled. `executionEnabled` remains false.
- The status endpoint is diagnostic only; it does not create grants or mutate state.

## Validation

Run:

```sh
node --check backend/core/hand-of-god-server-integration.js
node --test backend/core/hand-of-god-server-integration.test.js
node --check backend/server.js
```

The server integration bootstrap has isolated unit tests for missing owner configuration, verified owner lookup, unknown owner fail-closed behavior, and access to repositories before initialization.

This is a production-server integration step, not a claim that the complete HAND OF GOD execution platform is deployed or finished.
