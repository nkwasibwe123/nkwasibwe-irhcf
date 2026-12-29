# HAND OF GOD server persistence bootstrap

The Express server now creates the HAND OF GOD PostgreSQL repositories during its existing pre-listen database startup sequence.

## What is connected

- `createHandOfGodServerIntegration` creates the durable state repository and initializes its PostgreSQL schema.
- The bootstrap accepts exactly one server-controlled owner selector: `HAND_OF_GOD_OWNER_USER_ID` or `HAND_OF_GOD_OWNER_EMAIL`.
- An owner ID is resolved against `users.id`; an owner email is normalized and resolved against the unique `users.email` column. The resolved database ID—not a client-supplied email—is used for all owner authorization.
- If the selected owner does not resolve to exactly one existing user row, consent and owner-managed services remain disabled. No first-user promotion, request-body claim, display-name matching or JWT-claim trust is used.
- The authenticated `GET /api/hand-of-god/status` endpoint exposes readiness and explicit non-connected capabilities without returning the owner ID or database credentials.
- The server initializes the repositories before opening the HTTP listener. Database schema initialization failure follows the existing startup-failure path.
- Startup performs a bounded sandbox runner readiness probe through the existing `checkSandboxRunner` health endpoint. The result is exposed as safe diagnostic fields (`configured`, `ready`, `controlPlaneReady`, `executionVerified`, and a safe reason code); probe failure does not prevent the rest of HAND OF GOD persistence from initializing.

## Environment configuration

Set exactly one of these backend-only variables after confirming the intended existing account:

- `HAND_OF_GOD_OWNER_USER_ID`: exact existing primary key from `users.id`.
- `HAND_OF_GOD_OWNER_EMAIL`: exact existing account email; lookup is case-insensitive and resolves to the database primary key.

Never accept either value from a browser request or store credentials in source control. Email lookup is an account selector, not proof of email-provider verification; the user must authenticate through the existing IRHCF login. If neither variable is set or the selected account is not found, state storage initializes but owner consent remains unavailable.

## What is deliberately not connected yet

- Provider-based sign-in (Google, Facebook, GitHub) is a separate authentication feature and is not implemented by this owner selector.
- Worker execution remains fail-closed until a genuinely zero-cost, isolated runner and trusted job preparation are connected and verified. The health probe is diagnostic only; it does not submit work, issue grants, or enable execution. Render Sandboxes must not be enabled under a zero-RWF budget.
- Owner authorization does not itself grant external-account access or permission to perform sensitive actions; explicit consent remains required.
- No agent execution, sandbox dispatch, external account access or privileged operation is enabled. `executionEnabled` remains false.
- The status endpoint is diagnostic only; it does not create grants or mutate state.

## Validation

Run:

```sh
node --check backend/core/hand-of-god-server-integration.js
node --test backend/core/hand-of-god-server-integration.test.js
node --check backend/server.js
```

The server integration bootstrap has isolated unit tests for missing owner configuration, verified owner lookup, unknown owner fail-closed behavior, access to repositories before initialization, and sandbox probe success/failure without enabling execution.

This is a production-server integration step, not a claim that the complete HAND OF GOD execution platform is deployed or finished.
