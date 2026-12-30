# Native Identity Session Core

This module is a first-party session lifecycle foundation for IRHCF. It is deliberately additive and is not yet wired into the existing Express authentication middleware.

## Security model
- Session secrets are generated from 32 random bytes and returned only once at issuance.
- Only an HMAC-SHA-256 digest is persisted; raw bearer tokens are never stored.
- The digest key is derived from the native keyring's `service-auth` purpose.
- Sessions are bound to a user and the user's `token_version`; version mismatch invalidates a session.
- Expiry, individual revocation and per-user revoke-all are supported.
- SQL is parameterized. The returned identity contains only user ID, name and email.

## API
- `createNativeSessionService({ pool, keyring, clock? })`
- `ensureSchema()`: creates the additive `irhcf_native_sessions` table and active-session index.
- `issue({ userId, tokenVersion?, ttlSeconds? })`
- `verify(token)`
- `revoke(token)`
- `revokeAll(userId)`

Default lifetime is 30 days; the allowed range is 60 seconds to 90 days.

## Integration boundary
The current server still uses its existing JWT authentication flow. This module does not replace it until a separately reviewed migration adds dual-auth compatibility, refresh/revocation behavior, CSRF/origin protections where applicable, rate limits, client storage migration, recovery, and end-to-end tests. Do not run the schema migration or activate this service in production as part of this draft.

## Cost and operations
Uses Node.js built-in cryptography and the existing PostgreSQL interface. No new package, paid API or infrastructure is introduced. Database availability and hosting remain operational dependencies.
