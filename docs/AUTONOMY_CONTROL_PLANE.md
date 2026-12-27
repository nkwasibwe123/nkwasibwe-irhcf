# Authorized Autonomy Control Plane

## Purpose

This policy boundary lets IRHCF agents plan, build, inspect and operate resources while preserving owner consent, least privilege, cost limits and a reliable emergency stop.

## Non-negotiable rules

- Unknown actions are denied by default; only explicitly allowlisted actions can proceed.
- Adapter availability is not proof of authorization.
- External account, camera and write operations require resource-owner authorization and granted scopes.
- Writes and candidate builds require a current approval bound to the exact action, resource, actor and scopes.
- Satellite/geospatial data requires a verified source and license/terms.
- Paid execution is blocked in zero-cost mode and must fit a separately approved spending budget.
- Emergency stop denies every request before adapter execution.
- No exploits, credential theft, unauthorized password resets, stealth surveillance, paywall bypass or privilege escalation.

## Execution lifecycle

1. Authenticate the user and identify the resource owner.
2. Resolve the adapter from the registered integration catalog; never accept arbitrary executable code or arbitrary URLs as an adapter.
3. Resolve granted scopes from the provider authorization record, not from user-supplied request fields.
4. Evaluate the request using the policy module.
5. For writes, obtain short-lived approval bound to the exact operation and resource.
6. Execute in a sandbox or provider API with timeouts, resource limits and idempotency.
7. Record append-only audit events; never log tokens, passwords, cookies or raw secrets.
8. Verify resulting state independently; stop if verification fails.
9. Honor emergency stop and revoke affected credentials on suspected compromise.

## Autonomy boundaries

Self-improvement may create proposals and isolated candidates automatically. It must not merge, deploy, alter production configuration, change credentials, spend money or expand its own permissions without relevant human approval. A candidate is not a release.

## Network and vision

Private networking, offline/local execution and authenticated device integrations are valid capabilities. They do not grant access to third-party networks or cameras. Live camera feeds require the camera owner's explicit grant; public satellite imagery requires a verified source and license.

## Implementation status

The policy module is a pure, fail-closed decision function and an initial foundation. It is not yet wired into every route, connector or worker. Integration and end-to-end enforcement are required before claiming system-wide protection.
