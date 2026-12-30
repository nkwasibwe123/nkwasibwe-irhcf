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


## Authenticated HTTP API contract

A separate route factory is provided in `backend/routes/ncc-device-recovery-routes.js`:

- `POST /begin`: requires the existing authenticated account session, rate limit, replacement device UUID and its public P-256 JWK. It returns a one-time challenge and cooldown metadata with `Cache-Control: no-store`.
- `POST /complete`: requires the authenticated account session, request ID, challenge, replacement-device signature, one-time recovery code, and an opaque `identityProof` object. The route forwards that proof only to the recovery service's server-side `verifyIdentityProof` callback; a client-supplied boolean is not accepted as verification.
- Known recovery failures are mapped to stable public error codes. Internal exception messages are not returned.
- Both endpoints apply rate limits before recovery work.

**Not mounted in the live server.** The repository does not yet provide a verified, provider-neutral identity-proof adapter for all account types. The route must not be mounted until a server-side verifier is implemented and tested (for example, password reauthentication for password accounts and a verified OAuth reauthentication flow for OAuth-only accounts). Do not treat an ordinary bearer token or client-provided claim as independent identity proof. The browser recovery UI, device-key persistence and signing flow, server composition, and end-to-end tests remain outstanding.


## One-time recovery code issuance API

The route factory can optionally receive a recoveryCodeVault dependency and expose:

- POST /codes/issue: requires an authenticated account, a dedicated rate limit, and explicit confirmReplace: true.
- Successful issuance returns the new plaintext codes once with Cache-Control: no-store. The route does not log or persist plaintext.
- Issuing a new set revokes all previous unused codes. The UI must explain this before asking for confirmation and tell the user to save the codes offline before leaving the screen.
- The vault stores keyed HMAC digests only. The route is not mounted in the live server and is not usable until server composition and schema initialization are completed.
- Never put recovery codes in analytics, browser local storage, URLs, support logs, or ordinary application logs. If the response is lost, the user must explicitly issue a new set; old unused codes will be revoked.


## NCC card API device binding

The NCC member-card read and issuance endpoints now require a fresh P-256 signed request after a device is enrolled. Signatures bind method, exact path, timestamp, one-time nonce and request-body hash; replayed nonces and database failures are rejected. First-card bootstrap is permitted only while no device binding exists. This protection is limited to card read/issue; enrollment/status/recovery and other social or communication endpoints are not thereby device-bound.


## Expired NCC device nonce retention

The backend runs a native in-process cleanup worker under the existing WorkerSupervisor after NCC schema initialization. It checks once per hour by default and removes expired device-proof nonce rows in bounded batches of 500, up to five batches per tick. PostgreSQL `FOR UPDATE SKIP LOCKED` allows concurrent instances to work without competing for the same rows. The worker prevents overlapping ticks and exposes safe runtime counters and last-error status. `NCC_DEVICE_NONCE_CLEANUP_INTERVAL_MS` adjusts the interval (minimum 60 seconds). It uses only the existing app process and database; no external scheduler or paid service is required. Unexpired nonces remain intact for replay protection.
