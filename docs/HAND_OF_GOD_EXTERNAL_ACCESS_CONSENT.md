# HAND OF GOD — External access consent boundary

This is the first code foundation for user-approved control of connected technology systems inside NKWASIBWE IRHCF. HAND OF GOD is the central intelligence/governance layer; NKWASIBWE IRHCF is the single platform.

## Security model

- A grant is created only by the authenticated owner of the connected account and resource.
- Each grant is bound to one provider connection, one exact resource type and identifier, a finite set of supported scopes and an expiry no longer than 30 days.
- The provider must verify access to the exact resource before a grant can be activated. Merely owning a connected account is not enough to prove access to every resource on that provider.
- Wildcard scopes and wildcard resources are rejected. A user-facing grant-access action must present the exact permissions before consent.
- Effective permission is the intersection of the user grant and the provider token's actual permissions. IRHCF cannot grant itself permissions the provider has not issued.
- Every operation requires a live grant and a fresh resource-ownership verification from a trusted provider adapter. Revocation denies later actions.
- High-impact operations (publishing, deployment, deletion, device control, financial actions, outbound messages and network administration) require a fresh one-operation owner approval.
- Security testing is limited to verified authorized targets. No authentication bypass, credential theft, covert surveillance, malware or unauthorized third-party access is implemented.

## Code included

- `backend/core/external-access-consent.js`: grant validation, revocation semantics and action evaluation.
- `backend/integrations/external-access-grant-repository.js`: PostgreSQL persistence, connected-account ownership/status check, owner-scoped reads, revocation and audit events.
- `backend/routes/external-access-routes.js`: authenticated list/create/revoke API. Create fails closed until a trusted provider resource-verification adapter is configured; client input cannot assert verification.
- `backend/db/schema.js`: additive `external_access_grants` table and indexes; existing data is preserved.
- `backend/server.js`: mounts the authenticated API. Disconnecting a connected provider account also revokes its active grants.
- Unit tests are included in the root CI command.

## Current integration boundary

This is not yet a complete end-user feature. The Settings consent dialog/button, provider-specific resource verification adapters, provider scope mapping, short-lived approval issuance, and runtime action-execution middleware remain to be implemented and tested before any connected-system action is enabled. The repository persists grants; it does not execute provider actions. A client must never be allowed to assert that resource ownership is verified or manufacture an owner approval.

## Owner account

The platform owner must be established through a verified account bootstrap and protected authentication flow. The owner password must never be committed to source, sent in chat, logged, or made unrecoverable by design. Recovery should use a secure offline recovery mechanism controlled by the owner, with multi-factor authentication and auditable recovery events.

## Zero-cost rule

The IRHCF AI/API budget remains 0 RWF. This consent foundation does not authorize paid APIs, hosting, deployments, telecom, satellite access or other billable services.
