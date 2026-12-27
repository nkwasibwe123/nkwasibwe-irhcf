# HAND OF GOD — External access consent boundary

This is the first isolated foundation for user-approved control of connected external systems inside NKWASIBWE IRHCF. HAND OF GOD is the central intelligence and governance layer; NKWASIBWE IRHCF is the platform.

## Security model

- Each grant is bound to the authenticated account owner, one provider connection, one exact resource, explicit finite scopes and an expiry no longer than 30 days.
- A trusted provider adapter must verify access to the exact resource before a grant can be activated. An account connection alone does not prove access to every resource on that provider.
- Effective permission is the intersection of the user grant and the provider token's live permissions. Wildcards are rejected.
- Every action rechecks the active connected account, exact resource, current provider scopes and grant status. Revocation and provider disconnection deny future actions.
- High-impact actions require a short-lived, single-use owner approval and an idempotency key. The approval endpoint is fail-closed unless fresh owner re-authentication middleware is configured.
- Provider output is sanitized to remove token, credential, password, cookie and secret-like fields before returning to the browser. Action attempts are recorded in audit events.
- Security testing is limited to verified authorized targets. No authentication bypass, credential theft, covert surveillance, malware or unauthorized third-party access is implemented.

## Code included

- `backend/core/external-access-consent.js`: scope policy, grant validation, revocation semantics and action evaluation.
- `backend/integrations/external-access-grant-repository.js`: PostgreSQL persistence, owner-scoped reads, revocation, one-time approvals and audit events.
- `backend/routes/external-access-routes.js`: authenticated grant/list/revoke, approval and action routes. Actions fail closed if provider verification or execution adapters are unavailable.
- `backend/db/schema.js`: additive grant and one-time approval tables with indexes; existing data is preserved.
- `backend/server.js`: mounts the authenticated routes. Provider adapters and step-up authentication are intentionally not configured yet, so real external actions and approval issuance remain disabled.
- `index.html` and `app.js`: Settings panel to list/revoke grants and request a scoped grant. The UI explains when provider verification is unavailable.
- Unit and route tests are included in root CI.

## Remaining before external control is enabled

1. Implement and security-review provider-specific OAuth scope mapping, resource verification and action adapters.
2. Configure fresh owner re-authentication using the platform's secure MFA/step-up flow; never accept a client-created approval flag.
3. Add provider-specific integration tests with mocked responses and no production side effects.
4. Add a real authenticated owner account bootstrap and secure recovery flow before owner-only administrative operations.
5. Run production DB migration and deploy only after explicit approval and a verified backup/rollback plan.

The current server deliberately passes an empty provider-adapter map and no step-up middleware. Consequently, it cannot yet modify an external system. This is intentional fail-closed behavior, not a claim of full external control.

## Zero-cost rule

The IRHCF AI/API spending cap remains 0 RWF. This foundation does not authorize paid APIs, hosting, deployment, telecom, satellite access or other billable services.
