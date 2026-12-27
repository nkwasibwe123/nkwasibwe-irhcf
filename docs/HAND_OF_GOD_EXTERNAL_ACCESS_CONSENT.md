# HAND OF GOD — External access consent boundary

This is the first code foundation for user-approved control of connected technology systems inside NKWASIBWE IRHCF. HAND OF GOD is the central intelligence/governance layer; NKWASIBWE IRHCF is the single platform.

## Security model

- A grant is created only by the authenticated owner of the connected account and exact resource.
- Each grant is bound to one provider connection, one exact resource type and identifier, a finite set of supported scopes and an expiry no longer than 30 days.
- The provider must verify access to the exact resource before a grant is activated. Merely owning a connected account is not enough to prove access to every resource on that provider.
- Wildcard scopes and wildcard resources are rejected. The user-facing Settings panel displays grants and supports revocation; a grant request must present exact permissions before consent.
- Effective permission is the intersection of the user grant and the provider token's actual permissions. IRHCF cannot grant itself permissions the provider has not issued.
- Every action requires a live grant and a fresh resource-ownership verification from a trusted provider adapter. Revocation and provider disconnection deny later actions.
- High-impact operations (publishing, deployment, deletion, device control, financial actions, outbound messages and network administration) require a fresh, single-use owner approval that expires within five minutes.
- Security testing is limited to verified authorized targets. No authentication bypass, credential theft, covert surveillance, malware or unauthorized third-party access is implemented.

## Code included

- `backend/core/external-access-consent.js`: grant validation, revocation semantics and action evaluation.
- `backend/integrations/external-access-grant-repository.js`: PostgreSQL persistence, owner-scoped reads, revocation, single-use approval issue/consume and audit events.
- `backend/routes/external-access-routes.js`: authenticated grant list/create/revoke, explicit high-impact approval and provider-action execution routes. Provider action execution fails closed unless a trusted adapter verifies the exact resource and implements the action.
- `backend/db/schema.js`: additive grant and approval tables/indexes; existing data is preserved.
- `backend/server.js`: mounts the authenticated API. Disconnecting a connected provider account also revokes its active grants.
- `index.html` and `app.js`: Settings panel lists grants and offers individual revocation. No provider grant-creation UI is exposed until a real provider adapter is available.
- Unit and route tests are included in the root CI command.

## Current integration boundary

This is not yet a complete connected-system feature. The provider-specific OAuth/resource verification adapters, provider scope mapping, and concrete provider action adapters remain to be implemented and tested. The server currently registers no provider action adapters, so the execution endpoint safely returns unavailable and does not execute external actions. This PR does not yet connect GitHub, Render, Google, mobile devices, operating systems or other external services to the new grant pipeline. The platform's existing separate GitHub/Render control integration must not be assumed to use this new grant mechanism until explicitly integrated and tested.

## Owner account

The platform owner must be established through a verified account bootstrap and protected authentication flow. The owner password must never be committed to source, sent in chat, logged, or made unrecoverable by design. Recovery should use a secure offline recovery mechanism controlled by the owner, with multi-factor authentication and auditable recovery events.

## Zero-cost rule

The IRHCF AI/API budget remains 0 RWF. This consent foundation does not authorize paid APIs, hosting, deployments, telecom, satellite access or other billable services.
