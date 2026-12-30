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
