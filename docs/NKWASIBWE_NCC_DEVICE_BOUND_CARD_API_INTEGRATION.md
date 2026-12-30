# NCC Device-Bound Card API Integration

## Scope

This change integrates the enrolled NCC phone key with the existing NCC card read and issue flow.

- The browser retrieves the non-exportable P-256 private CryptoKey and server-issued device ID from the same IndexedDB record created by the NCC enrollment panel.
- Card GET /ncc/card and POST /ncc/card/issue requests include a timestamp, random nonce, device ID and ECDSA signature.
- The signature covers the HTTP method, exact request path, timestamp, nonce and SHA-256 hash of the JSON request body.
- The server resolves the authenticated user's single binding, checks that it is active and matches the supplied device ID, verifies the signature, and atomically records the nonce to reject replay.
- Rate limiting runs before device-proof verification.
- A user with no binding may use the initial card bootstrap flow. Once any binding exists, including a revoked binding, bearer-token-only card requests are rejected.
- The nonce table is initialized by ensureNccCardSchema, independently of whether the optional NCC recovery runtime is configured.
- CORS explicitly permits the four NCC proof headers.

## Security boundaries and limitations

- This protects only NCC card read and issuance routes in this integration. It does not automatically protect NCC social messages, calls, search, other /api/social routes, or unrelated platform endpoints.
- Enrollment challenge, enrollment, status and recovery endpoints retain their separate authenticated bootstrap/recovery policies.
- Browser storage loss destroys access to the non-exportable private key; the user must use the verified recovery flow. Do not silently enroll a replacement device.
- The current JSON body hash uses req.rawBody when a raw buffer is supplied, otherwise a deterministic JSON.stringify(req.body) fallback. The client sends JSON generated with JSON.stringify; future clients using different serializers should add raw-byte capture to the Express JSON parser and sign those exact bytes.
- The device ID is not an independent identity factor; requests still require the normal authenticated account token.
- This branch is a draft proposal. It is not merged or deployed. No production database migration, secret change, paid resource, or live service action is performed by this change.

## Validation

The CI workflow checks the proof module, body/path binding and replay behavior, route middleware ordering, CORS-compatible browser headers, and browser script syntax. Real-device/browser end-to-end tests and a security review remain required before production activation.