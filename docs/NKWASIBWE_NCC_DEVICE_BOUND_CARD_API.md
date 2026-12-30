# NCC Device-Bound Card API

## What this change does
- Keeps initial free card issuance possible before the first phone is enrolled.
- Adds browser-side P-256 key generation using Web Crypto with a non-exportable private key stored in IndexedDB.
- Enrolls the phone through the existing one-time server challenge endpoint.
- Signs NCC card read and issue requests with method, exact path, timestamp, random nonce, and SHA-256 hash of the exact request body.
- Requires an active matching device binding for card requests after enrollment.
- Stores nonce hashes with a unique database key to reject replayed requests.
- Fails closed if the device-binding database cannot be checked.

## Bootstrap behavior
An account with no device-binding row may read or issue its initial card before enrollment. Once any binding row exists (active or revoked), bootstrap is disabled and card read/issue require a valid signature from the active enrolled device. Rate limiting runs before the device-binding database lookup. An already-bound account cannot enroll a second phone through the normal enrollment endpoint; it must use the separate verified recovery process.

## Security limitations
- This middleware currently protects the NCC card read and issue endpoints only. Device status and challenge/enroll endpoints remain authenticated by the existing account token.
- Social routes, messaging, calls, and other NCC-related APIs are not covered by this PR.
- Browser private-key storage can be lost when browser data is cleared, the app is uninstalled, or the user changes browsers. Do not silently create a new binding; verified recovery is required.
- The server signature covers method, request path, timestamp, nonce, and SHA-256 body hash. HTTPS remains mandatory. The browser and server must serialize the JSON body identically; the client currently signs the exact JSON string it sends.
- This PR does not add a complete recovery UI or mount the verified recovery coordinator.
- Nonce rows need periodic expiry cleanup as an operational maintenance task.
- The existing enrollment response remains honest about enforcement scope; update it only when all intended NCC routes are covered.

## Cost and deployment
No external API, paid service, or new package is used. No production deployment or database migration is performed by this PR. The existing schema initializer creates the nonce table when the NCC schema initialization runs; review that startup path before production use.


## Replay nonce retention

- Each accepted signed request stores a one-time nonce with a 10-minute expiry.
- `cleanupExpiredNccDeviceNonces(pool, { limit })` removes expired rows in bounded batches (default 500, maximum 5,000) using `FOR UPDATE SKIP LOCKED` so concurrent maintenance workers do not contend on the same rows.
- The helper does not start its own timer, cron, or paid service. It must be called by an existing maintenance worker after deployment; until scheduled, expired rows remain stored but cannot be replayed successfully.
- The helper returns the number of rows deleted and rejects unsafe batch sizes.
