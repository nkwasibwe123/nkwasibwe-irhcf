# HAND OF GOD — External access consent boundary

This document describes the first runtime-neutral code foundation for user-approved control of connected technology systems.

## Security model

- A grant is created only by the authenticated owner of the connected account and resource.
- Each grant is bound to one provider connection, one resource type, one exact resource identifier, a finite set of supported scopes and an expiry no longer than 30 days.
- Wildcard scopes and wildcard resources are rejected. A user-facing grant-access action must present the exact permissions before consent.
- The effective permission is the intersection of the user grant and the provider token's actual permissions. IRHCF cannot grant itself permissions that the provider has not issued.
- Every operation requires a live grant and a verified resource-ownership check. Revocation denies later actions.
- High-impact operations (publishing, deployment, deletion, device control, financial actions and network administration) require a fresh, one-operation owner approval.
- Security testing is limited to verified authorized targets. This module does not provide authentication bypass, credential theft, covert surveillance, malware, or access to third-party systems without authorization.

## Current implementation boundary

backend/core/external-access-consent.js provides grant creation, revocation and action evaluation. Its tests are included in the root CI test script. It is a policy foundation, not yet a complete end-user permission UI or a universal connector. Provider adapters, persistent grant storage, audit-event persistence, OAuth scopes, per-provider resource discovery and the Settings consent dialog must be integrated and independently tested before enabling real external actions.

## Owner account

The platform owner must be established through a verified account bootstrap and protected authentication flow. The owner password must never be committed to source, sent in chat, logged, or made unrecoverable by design. Recovery should use a secure offline recovery mechanism controlled by the owner, with multi-factor authentication and auditable recovery events.

## Zero-cost rule

The IRHCF AI/API budget remains 0 RWF. This consent foundation does not authorize paid APIs, hosting, deployments, telecom, satellite access or other billable services.
