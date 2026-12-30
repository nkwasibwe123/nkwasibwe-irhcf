# NCC Device-Bound Card API Integration

## Scope

This change integrates the existing P-256 NCC device proof into the NCC member-card read and issue APIs and the browser card client.

- `GET /ncc/card` and `POST /ncc/card/issue` require a fresh signed request after a device binding exists.
- The signed canonical request binds the HTTP method, exact request path, timestamp, one-time nonce, and SHA-256 hash of the request body.
- The server verifies the active account/device binding, validates the P-256 signature, and atomically records the nonce to reject replay.
- Database errors fail closed. A revoked binding cannot downgrade to bearer-token-only access.
- Bootstrap is allowed only for an account with no device binding and no device ID header; this permits a user to create the first card before securing a phone.
- Browser private keys remain non-exportable and are read from IndexedDB. Only public JWK material is sent to the server.
- CORS explicitly allows the four NCC device-proof headers.

## Security boundaries

This does **not** claim that every NCC or social endpoint is device-bound. Device status, enrollment challenge/enroll, recovery routes, messaging, calls, and other social APIs retain their own authentication and authorization controls. The card API reports `CARD_API_DEVICE_BOUND` to describe the limited scope.

The browser signs the exact JSON string it sends. The server hashes `req.rawBody` when available and otherwise hashes `JSON.stringify(req.body)`; production should capture raw JSON bytes in the JSON parser for byte-for-byte binding across all clients. This implementation's browser client uses stable JSON serialization for the card issue body.

## Validation

The NCC recovery workflow installs backend dependencies and runs:
- P-256 signature, freshness, body-hash, replay, bootstrap, revoked-binding, and fail-closed tests.
- NCC card route tests, including device-proof middleware ordering.
- Browser script parse and device-proof contract tests.
- Existing NCC enrollment and recovery tests.

## Deployment and cost

This is code-only work. It does not change production secrets, run a database migration, merge a pull request, deploy, enable paid services, or incur external API charges. The nonce table is created by the existing NCC card schema initializer.
