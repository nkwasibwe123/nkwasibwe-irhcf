# NCC Verified Device Recovery

## Purpose
This module coordinates recovery of an NCC device binding without treating possession of a recovery code as sufficient proof of account ownership.

## Security sequence
1. An authenticated account starts a recovery request for a different device and supplies that device's P-256 public JWK.
2. IRHCF issues a random challenge, stores only its SHA-256 hash, and persists a 24-hour default cooldown.
3. At completion, a server-provided `verifyIdentityProof` callback must independently validate account identity. The callback must validate real server-verifiable evidence; never trust a client boolean.
4. The replacement device signs the challenge with its P-256 private key. The coordinator verifies the signature against the stored public JWK.
5. Within one PostgreSQL transaction, the request and current binding are row-locked, the one-time recovery code is consumed using the same transaction client, the old binding is revoked, the replacement binding is activated, and an audit row is written.

## Important integration requirements
- This is a coordinator module, not a mounted HTTP route. No production route currently invokes it.
- The caller must authenticate the account, rate-limit both begin and complete, protect responses with `Cache-Control: no-store`, and supply a robust identity-proof verifier. A password-only or client-asserted identity flag is not sufficient.
- The browser/device must generate and retain a non-exportable P-256 private key and sign the challenge. The server stores public key material only.
- The recovery code vault must be initialized with the same native keyring and its schema must exist before use.
- Run schema creation through the controlled migration/startup process. Do not run schema changes automatically against production without review.
- The current NCC device routes still report `ENROLLMENT_ONLY`; card and social endpoints are not device-proof enforced. This module does not change that fact.
- The recovery request's cooldown is persisted in PostgreSQL. Starting another request cancels earlier pending requests; it does not alter the active device binding.
- External identity providers are not hard-coded. A native identity-verification workflow must be implemented before production mounting.

## Cost and deployment
No external API, package, paid infrastructure, production migration, merge, or deployment is introduced by this module.


## Concurrent request protection

- Beginning a recovery request now uses a PostgreSQL transaction and a per-user transaction-scoped advisory lock.
- Cancelling prior pending requests and inserting the replacement request happen atomically; a failed insert rolls back the cancellation.
- A partial unique index enforces at most one pending recovery request per account, providing a database-level backstop.
- The old device binding remains active until the verified completion transaction succeeds.
