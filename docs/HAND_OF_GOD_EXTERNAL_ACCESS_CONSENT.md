# HAND OF GOD — External access consent boundary

This is the first working foundation for user-approved control of connected external systems inside NKWASIBWE IRHCF. HAND OF GOD is the central intelligence and governance layer; NKWASIBWE IRHCF is the platform.

## Security model

- Each grant is bound to the authenticated account owner, one provider connection, one exact resource, explicit finite scopes and an expiry no longer than 30 days.
- A trusted provider adapter must verify access to the exact resource before a grant can be activated. An account connection alone does not prove access to every resource on that provider.
- Effective permission is the intersection of the user grant and the provider token's live permissions. Wildcards are rejected.
- Every action rechecks the active connected account, exact resource, current provider scopes and grant status. Revocation and provider disconnection deny future actions.
- High-impact actions require fresh password re-authentication, a short-lived single-use owner approval and an idempotency key. The proof is signed by the server, stored in PostgreSQL, bound to one user, expires within five minutes and is consumed atomically once.
- Provider output is sanitized to remove token, credential, password, cookie and secret-like fields before returning to the browser. Action attempts and approvals are recorded in audit events.
- Security testing is limited to verified authorized targets. No authentication bypass, credential theft, covert surveillance, malware or unauthorized third-party access is implemented.

## Implemented code

- `backend/core/external-access-consent.js`: scope policy, grant validation, revocation semantics and action evaluation.
- `backend/core/external-access-step-up-issuer.js` and `external-access-step-up.js`: password verification, rate-limited one-use proof issuance and server-side proof consumption.
- `backend/integrations/external-access-grant-repository.js`: PostgreSQL persistence, owner-scoped reads, revocation, one-time approvals, idempotency claims and audit events.
- `backend/integrations/google-drive-access-adapter.js`: Google Drive resource verification and bounded read/analyze/create/update/delete actions using encrypted OAuth credentials and live provider scopes. Create is restricted to a specifically granted folder; update/delete are restricted to a specifically granted file. Create payloads are limited to a safe file name and allowlisted MIME types; update only changes file name/description.
- `backend/routes/external-access-routes.js`: authenticated grant/list/revoke/approval/action routes. Unsupported providers or operations fail closed.
- `backend/server.js`: mounts the API, password step-up endpoint, Google Drive adapter and owner status/bootstrap endpoints.
- `backend/core/platform-owner-bootstrap.js`: one-time bootstrap restricted by a high-entropy server environment token, matching configured owner email and current account password. It atomically claims the singleton owner slot and writes a critical audit event.
- `backend/core/platform-owner-access.js`: reusable database-verified owner-only authorization middleware, used to protect the owner security-audit endpoint.
- `backend/core/platform-owner-recovery.js` and `platform-owner-recovery-codes-issuer.js`: one-use offline recovery codes are stored as password hashes; successful recovery changes the password, increments `auth_version` to revoke all existing JWT sessions, invalidates the old code set and issues ten new codes once. A signed-in owner can also rotate codes after password confirmation.
- `backend/db/schema.js`: additive grant, approval, action-request, step-up-token, owner and hashed recovery-code tables with indexes; existing data is preserved. Existing user tables receive an additive `auth_version` column.
- `index.html` and `app.js`: Settings panels for Google Drive connection, scoped grant requests, action execution, password re-authentication, revocation, one-time owner bootstrap, owner-only security audit and recovery-code rotation. The login dialog includes a public owner-recovery flow. Recovery-code displays are one-time, are not persisted in browser storage and are cleared when the user signs out.
- Unit and route tests cover consent, step-up, Google Drive scope/resource checks, idempotency, revocation, owner bootstrap/recovery and fail-closed behavior.

## Current provider coverage and limits

Google Drive is the first connected provider adapter. It uses Google's `drive.file` OAuth scope, so it can only operate on files/folders the user has made available to the app under Google's rules. It does not have unrestricted access to the user's entire Drive. The UI requires the user to identify one exact Drive file or folder by ID or URL and separately approve its scopes and expiry.

Other providers (GitHub, Google Meet, YouTube publishing, devices, messaging, financial services and network administration) do not become controllable merely because they appear in the scope catalogue. They remain unavailable until a dedicated provider adapter verifies the resource and enforces the provider's actual permissions.

## Remaining work before broad external control

1. Add a Google Drive Picker or another verified resource-selection flow so users do not need to manually copy IDs; preserve exact-resource consent.
2. Add MFA/passkey step-up in addition to password re-authentication.
3. Implement and security-review more provider adapters, beginning with the providers the platform already connects.
4. Add end-to-end tests against provider test environments and browser UI tests; current adapter tests use mocked provider responses.
5. Configure the owner bootstrap environment values through the hosting dashboard (never in chat or source), then establish the owner once and save the recovery codes offline. Add MFA/passkey enrollment and owner transfer/recovery governance before high-impact owner-only administration.
6. Run production schema/deployment only after explicit approval and a verified backup/rollback plan.

No external action is claimed complete until the provider reports success and the action audit is written. The server never fabricates a success result.

## Zero-cost rule

The IRHCF AI/API spending cap remains 0 RWF. This code does not authorize paid AI APIs, hosting upgrades, deployments, telecom, satellite access or other billable services. Google OAuth is used only after the user explicitly connects their account; any Google usage or terms must be reviewed before broader use.
