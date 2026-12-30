# NCC Signed Request Protocol

Status: implemented for the NCC member-card API and the `/api/social` router on the NCC device-recovery feature branch. Android Kotlin and iOS Swift SDK source starters are present. Android Gradle compilation has passed on a prior head; current protocol unit tests are being added to CI. iOS compilation and physical-device interoperability remain unverified.

## Security model

A protected request must satisfy both account authentication and proof of possession of the private key belonging to the account's active NCC device binding. The private key is a non-exportable P-256 Web Crypto key stored by the browser in IndexedDB. The server stores the public JWK only.

A bearer token by itself is not sufficient for protected social routes or for card routes after a device binding exists. Do not add a bearer-only fallback for an already-bound account.

## Request headers

Send all four headers on each protected request:

- `X-NCC-Device-ID`: the enrolled device UUID.
- `X-NCC-Timestamp`: Unix time in milliseconds, decimal string.
- `X-NCC-Nonce`: a fresh cryptographically random base64url value. Current browser clients use 24 random bytes.
- `X-NCC-Signature`: base64url-encoded 64-byte IEEE-P1363 ECDSA signature (32-byte r followed by 32-byte s).

Also send the ordinary IRHCF account Authorization header.

## Canonical request

Compute the SHA-256 digest of the exact HTTP request body bytes. For a request with no body, hash the empty byte sequence. Encode the digest as 64 lowercase hexadecimal characters.

Construct the signed message as UTF-8 bytes of these five fields joined by one LF character (U+000A), with no trailing LF:

1. Uppercase HTTP method.
2. Exact request target: path plus query string, including the original query ordering and percent-encoding. Do not include scheme, host, or fragment.
3. Timestamp string exactly as sent in the header.
4. Nonce string exactly as sent in the header.
5. Lowercase hexadecimal SHA-256 body digest.

Sign the canonical message using ECDSA over NIST P-256 with SHA-256. The browser Web Crypto ECDSA signature representation is the raw 64-byte r||s form expected by the server's Node.js `dsaEncoding: "ieee-p1363"` verification.

## Server checks

The server:

- Requires a positive authenticated user ID.
- Loads the binding for that user and requires status `active` and an exact matching device UUID.
- Rejects timestamps outside the five-minute clock-skew window.
- Validates nonce and signature encodings and verifies the P-256 signature.
- Inserts a SHA-256 hash of the nonce into PostgreSQL with a ten-minute expiry. A unique constraint rejects replay; concurrent reuse must not authorize twice.
- Fails closed with an authorization or service-unavailable response when proof or database verification fails.
- Sends `Cache-Control: no-store` after successful proof.

The cleanup worker removes only expired nonce rows in bounded batches. It runs in the existing process after database schema initialization; it is not a separate paid scheduler.

## Route policy

- All routes mounted under `/api/social` require account authentication and active device proof.
- NCC card read and issuance endpoints require device proof after enrollment.
- Initial card bootstrap is a narrowly scoped exception: it is permitted only when no binding row exists and no device ID header is supplied. It is not available to social routes and cannot be used to bypass an active or revoked binding.
- Device enrollment, status, and verified recovery use their own authenticated challenge and identity-proof protocols; do not assume they use this signed-request header contract.

## Client requirements

For every request, the client must sign the exact method, request target, and body bytes that it will send. Serialize JSON once, hash that exact string's UTF-8 bytes, and pass the same string as the fetch body. Do not hash a reconstructed object. Do not reuse a nonce, signature, or timestamp. Keep the private key non-exportable and never transmit it.

Clients that cannot access the enrolled private key must stop and direct the user through the verified NCC device recovery process. They must not silently enroll a replacement device.

## Interoperability and release checklist

Before enabling another client implementation:

- Use a shared deterministic test vector covering method, encoded path/query, timestamp, nonce, body bytes, body digest, canonical message, and P-1363 signature.
- Verify that the client and Node server agree on the same 64-byte P-1363 signature format.
- Test empty bodies, JSON bodies, query strings with reserved characters, clock skew, malformed signatures, duplicate nonces, revoked bindings, and database outages.
- Confirm that no request path bypasses the signed client wrapper.
- Complete real-device tests on each supported platform before advertising that platform as supported.

## Current implementation limits

The current browser implementation is in `friends.html` and `app.js`. This branch has automated Node and browser-script/cryptographic tests, but full real-browser end-to-end testing remains outstanding. Android and iOS native signer source starters are present; Android compile has passed, while the expanded Android protocol unit tests, iOS platform build, and physical-device interoperability remain to be verified. Google recovery callback registration and production proxy log-redaction verification are also still required before production activation.
