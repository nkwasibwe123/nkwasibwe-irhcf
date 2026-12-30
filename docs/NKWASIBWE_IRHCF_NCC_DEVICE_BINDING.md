# NCC Device Binding — Implementation Status

**Date:** 2026-12-30  
**Branch:** `feature/ncc-device-enrollment-proof`  
**PR:** #616 (draft)

## Implemented in this branch

- PostgreSQL schema for one device binding per user and short-lived enrollment challenges.
- Authenticated challenge endpoint with five-minute expiry.
- ECDSA P-256 / SHA-256 signature verification for device enrollment.
- Public JWK validation and public-key-only persistence.
- Single-use challenge consumption and replay rejection.
- Device status endpoint.
- Automated Node tests for successful enrollment, replay rejection and malformed key rejection.
- Root test script includes the new NCC device test file.

## Not yet implemented

- Browser UI and non-exportable Web Crypto key generation/IndexedDB persistence.
- Signed per-request proof or short-lived device session bound to the enrolled key.
- Enforcement on NCC card read/issue and all related social, chat, call and service endpoints.
- Verified account recovery, lost-phone replacement and revocation workflow.
- End-to-end tests against PostgreSQL and the actual browser client.

## Security and rollout rule

The API response explicitly says `ENROLLMENT_ONLY`. The current implementation must not be described as a completed one-phone lock. Do not enforce device binding for existing users until the client and recovery flows are ready, tested and safely migrated. Never accept a client-supplied device ID as proof of possession.

## Cost and release

No paid service, deployment, secret, production setting or merge was used. The PR remains draft. At the time this note was written, no pull-request workflow run was returned for the branch head, so automated test success is not claimed.


## NCC social API device binding

All routes mounted under `/api/social` now run account authentication followed by the same active-device proof middleware used by the NCC member-card API. The proof binds the HTTP method, exact path plus query string, timestamp, one-time nonce and SHA-256 hash of the exact request body bytes. Nonces are stored once in PostgreSQL; replays are rejected, and database errors fail closed.

The `friends.html` browser client uses a shared signed-fetch wrapper for JSON social APIs, conversation event streaming, private media reads and private document downloads. It refuses cross-origin targets and requires the current enrolled NCC private key from IndexedDB. The main `app.js` client also signs NCC member-card reads and issuance with the same enrolled key. First-card bootstrap remains available only for an account with no existing device binding; an existing or revoked binding cannot fall back to bearer-only access.

The server captures raw request bytes before JSON parsing so the client and server hash exactly the same bytes, including an empty body. This avoids JSON reserialization differences for signed requests.

This change protects the `/api/social` router as a whole, including messaging, calls/live-session signaling, posts, upload-ticket issuance, notifications and private media/document routes. External direct-to-provider media upload requests use their separately signed upload ticket and are not sent to the social API router.

Any additional native/mobile/third-party client that calls these protected APIs must implement the same NCC device-signature protocol; the browser clients in `friends.html` and `app.js` are the clients updated in this change. Users must enroll the phone before using social APIs. Lost-device recovery remains the supported replacement path.
