# HAND OF GOD PostgreSQL owner-consent repository

This module makes consent grants durable and makes PostgreSQL the authorization source of truth. It is an infrastructure primitive; it is not yet mounted as an HTTP route in `backend/server.js`.

## Security contract

- Construct with a configured, immutable owner user ID taken from trusted server configuration.
- Pass the authenticated actor ID from `req.auth.userId` (or an equivalent verified host identity) as the second argument to `issueGrant` and `revokeGrant`. Never take that actor ID from request JSON.
- The host must show the exact requester, resource, action list, target IDs and expiry to the owner and obtain an explicit approval before calling `issueGrant`. This repository verifies the authenticated owner identity; it cannot prove that a user interface actually showed a consent prompt.
- Every authorization checks the stored requester, resource, action, exact target and active/expiry state under a row lock. Expiry and authorization decision events are written transactionally.
- Revocation updates the stored grant and appends its event in one transaction. Subsequent authorization reads the revoked database state.
- If PostgreSQL is unavailable, methods reject; callers must fail closed and must not execute the requested external action.
- Grants are bounded by the configured maximum duration (30 days by default). Wildcard target IDs are rejected.

## API

```js
const { createPostgresConsentRepository } = require("./hand-of-god-postgres-consent-repository");
const consent = createPostgresConsentRepository(pool, {
  ownerId: process.env.IRHCF_OWNER_USER_ID
});

await consent.ensureSchema();

// Only after the authenticated owner has approved this exact scope:
const grant = await consent.issueGrant(grantInput, authenticatedOwnerUserId);

// Immediately before an external action:
const decision = await consent.authorize({
  grantId: grant.grant_id,
  requesterId: authenticatedAgentId,
  resource: "github_repo",
  action: "run_authorized_test",
  targetId: "repo-identifier"
});
if (!decision.allowed) throw new Error("Owner consent denied: " + decision.reason);

// Owner-only revocation:
await consent.revokeGrant(grant.grant_id, authenticatedOwnerUserId, "Owner withdrew approval");
```

## Current integration boundary

The module and tests are committed to the HAND OF GOD feature branch, and CI includes unit and real-PostgreSQL integration tests. The main server is not yet wired to instantiate it because an authoritative owner-user-ID configuration and an owner-consent HTTP approval flow have not yet been established in the server. Do not infer owner authority from a user name, email string, client field, department role or social-group role. Until the host integration is completed, this repository must not be described as active production consent enforcement.

## Verification

- `node --test backend/core/hand-of-god-postgres-consent-repository.test.js`
- `node --test backend/core/hand-of-god-postgres-consent-repository.integration.test.js` (requires `DATABASE_URL`; skipped otherwise)
