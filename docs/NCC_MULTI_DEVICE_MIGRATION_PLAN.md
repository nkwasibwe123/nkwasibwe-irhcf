# NCC Multi-Device Migration and Integration Plan

Status: design only; not an executable migration. Keep the existing single-device behavior until this plan is implemented, reviewed, and tested against a database copy.

## Findings from the existing recovery branch

- `ncc_device_bindings` currently uses `user_id INTEGER PRIMARY KEY`, so one account can have only one binding.
- `device_id` is UUID and unique; the nonce table references `device_id`.
- Enrollment inserts with `ON CONFLICT(user_id) DO NOTHING`.
- Status and proof middleware query a binding by `user_id` and use `LIMIT 1`.
- The current proof middleware can reconstruct a body with `JSON.stringify(req.body)` when `req.rawBody` is missing. That fallback must be removed before signed-request enforcement: signatures must cover captured raw bytes only.
- The separate cryptographic foundation in PR #663 and raw-body capture in PR #664 are not yet integrated or approved.

## Target model

Support multiple independently enrolled devices per account, with a conservative configurable active-device limit (initial proposal: five). Each device has its own server-generated UUID, P-256 public key, lifecycle status, enrollment timestamp, last-seen timestamp, and optional revocation metadata. Private keys remain on the client and must be non-exportable where the platform supports it.

Keep `device_id` unique because the nonce table references it. Keep nonce replay keys scoped to `(user_id, device_id, nonce_hash)`.

## Non-destructive migration sequence

1. Take and verify a database backup before production migration.
2. In a transaction, add nullable `binding_id UUID` to `ncc_device_bindings`.
3. Backfill existing rows with `gen_random_uuid()`; verify no NULLs or duplicates.
4. Add a NOT NULL default for future rows and a unique constraint on `binding_id`.
5. Drop the old primary-key constraint on `user_id` only after checking its actual catalog name and dependencies.
6. Promote `binding_id` to primary key. Preserve the existing unique constraint on `device_id` and the foreign key from nonce records.
7. Add indexes for `(user_id, status, enrolled_at)` and any operational cleanup query.
8. Verify exactly one row per previous account remains and all nonce foreign keys still validate.
9. Roll back by restoring the verified backup if any invariant fails; do not delete or regenerate existing device IDs or public keys.

Do not run this migration automatically during app startup. Use a reviewed, versioned migration with explicit preflight and postflight checks.

## API and authorization behavior

- Enrollment challenge: authenticate the account; rate-limit; bind challenge to account, purpose, expiry, and one-time consumption.
- Enrollment: verify the challenge signature before committing enrollment; reject duplicate device IDs/keys; enforce the active-device limit inside a transaction with an account-scoped lock.
- Device list: return only the authenticated account's devices, with safe metadata and no private key material.
- Device status: accept a specific device ID; do not select an arbitrary row with `LIMIT 1`.
- Revocation: require fresh account authentication and explicit confirmation. A device may revoke itself using valid proof; revoking the last trusted device must require a separately verified recovery path.
- Recovery: use a time-limited, single-use challenge and a verified account recovery factor. Never silently bypass device proof or bootstrap an account with an existing revoked binding.
- Key rotation: enroll and verify a replacement key before retiring the old key, unless a verified lost-device recovery flow is used.
- All state-changing endpoints must be rate-limited, audited, CSRF/origin protected where browser cookies are used, and fail closed when the database is unavailable.

## Signed-request middleware requirements

- Select the binding by both authenticated `user_id` and `X-NCC-Device-ID`.
- Require active status; fail closed on database errors.
- Hash only `req.rawBody` bytes. If exact bytes were not captured, reject the request rather than reconstructing JSON.
- Sign the exact method, original path plus query, timestamp, nonce, and lowercase SHA-256 digest.
- Enforce timestamp skew and nonce uniqueness in the database.
- Ensure body parsing occurs once, raw-body capture precedes routes, and CORS allows only the required proof headers.
- Do not enable enforcement until every affected NCC Card and Social endpoint has missing-proof, invalid-signature, tampered-body, replay, revoked-device, and database-outage tests.

## Required test matrix

- Existing single-device rows survive migration unchanged.
- A user can enroll multiple devices up to the configured limit; the next enrollment is rejected.
- Concurrent enrollment cannot exceed the limit.
- One device's revocation does not revoke another device.
- A revoked device cannot authenticate, including when another active device exists.
- Nonces are isolated per device and replay is rejected.
- User A cannot list, revoke, or inspect User B's devices.
- Invalid/expired/replayed enrollment challenges fail.
- Database errors fail closed.
- Raw-body whitespace, key ordering, empty body, and tampering are signature-bound.
- Android and browser clients interoperate against the same canonical test vectors.

## Rollout gates

Keep all related PRs Draft until CI passes, migration tests run against PostgreSQL, the route stack is reconciled with PR #636/PR #643, a security review is complete, and Android/browser integration tests pass. Do not merge or deploy based on unit tests alone.