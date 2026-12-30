# Nkwasibwe Native Device & Account Recovery Core

## Scope
This change introduces a deterministic policy core for evaluating device access and lost-device replacement. It is intentionally not wired into production routes or the NCC card endpoints.

## Device access
A request is accepted by the policy only when a device is bound, its state is active, the presented device identifier matches, and a separate cryptographic proof has already been verified by the caller. The policy does not itself verify signatures or establish a secure device identity.

## Recovery requirements
Replacement requires all three independent gates:
1. Identity verification by an existing trusted account recovery process.
2. A verified recovery secret (for example, a one-time recovery code stored as a hash).
3. A security cooldown that has elapsed.

Only after all gates pass does the transition plan revoke the old device, enroll a different replacement device, and record an audit event. Missing proof keeps the current binding unchanged. This module does not create or validate recovery codes, deliver OTPs, or implement cooldown persistence.

## Integration still required
- Connect proof verification to a server-side device challenge and signed-request middleware.
- Persist recovery codes as one-way hashes, enforce single use, rate limits, and audit events in a transaction.
- Bind identity verification to the existing password/email recovery flow without bypassing it.
- Persist cooldown timestamps and prevent concurrent replacement with row locks/unique constraints.
- Provide a user-facing lost-device flow and verified support path.
- Add endpoint-wide enforcement before describing NCC as one-phone locked.
- Audit database schema and existing authentication before any migration.

## Safety and cost
No external API, package, paid infrastructure, schema migration, production secret change, merge, or deployment is included. The module is a pure policy layer and can be tested locally in Node.
