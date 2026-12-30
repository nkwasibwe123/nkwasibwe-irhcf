# NCC Device Enrollment and Replacement Recovery Browser UI

## Initial phone enrollment

The Friends page provides an explicit "Secure this phone" action:
- checks the authenticated account's current device-binding status;
- creates a P-256 ECDSA key pair with a non-exportable private key;
- stores the private CryptoKey in IndexedDB before requesting enrollment;
- obtains a short-lived server challenge, signs it, and submits the challenge, signature, and public JWK;
- never sends or persists the private key;
- refuses silent replacement when an active or revoked binding already exists.

The server protects NCC card read/issue and `/api/social/*` routes with device-bound request signatures after account authentication. Device status, enrollment challenge/enroll and verified recovery endpoints remain account-token authenticated; they use their own challenge/proof controls rather than the signed-request middleware.

## Replacement-device recovery

The replacement flow creates another non-exportable P-256 key, stores it with the pending challenge in IndexedDB, waits for the server cooldown, and requires an unused recovery code plus either password re-authentication or linked Google OIDC re-authentication. Google popup messages are accepted only from the exact popup, API origin, and expected message type. The recovery code and password are not persisted in browser storage.

## Browser storage warning

Clearing browser data, uninstalling the browser, or losing IndexedDB data destroys the local private key. If that happens while recovery is pending, the user must begin again and the server starts a new cooldown. Recovery codes must be saved offline before device loss.

## Activation prerequisites

- NCC recovery runtime from PR #635 must be enabled with secure environment variables.
- The dedicated Google callback must be registered in Google OAuth Console.
- Reverse-proxy access logs must redact OAuth code/state query parameters. Application audit/error request paths now omit query strings.
- The deployment must serve the frontend and callback over HTTPS.
- Full real-browser E2E testing is still required. No production activation is claimed.

## Device-bound NCC card API enforcement

The NCC card read and card issue endpoints now require a signed request after a device binding exists. The signature covers the HTTP method, exact request path, timestamp, random nonce, and SHA-256 hash of the request body. The nonce hash is stored with a unique key to reject replay. Rate limiting executes before the device-binding lookup.

An account with no binding row may use the initial card bootstrap flow. Once a binding row exists, including a revoked row, bearer-token-only card requests are rejected. The browser card client reads the existing non-exportable private key from the same IndexedDB record created during phone enrollment and signs card API requests. Device status and enrollment challenge/enroll endpoints remain authenticated by the account token and are not covered by device request signatures. Social API coverage is described below.

The device-proof nonce table is initialized with the NCC card schema. An in-process supervised cleanup worker runs hourly by default, deletes expired rows in batches of at most 500, and caps each tick at five batches; it starts after schema initialization. The request body hash uses raw bytes when available and otherwise stable JSON serialization; current browser requests serialize JSON with JSON.stringify before signing and sending.


## Recovery-to-card key handoff

After the server confirms replacement-device recovery, the browser promotes the same non-exportable P-256 private key from the recovery staging record into the NCC device-key IndexedDB store used by the card client. It marks that record enrolled only after server completion, then clears the pending recovery record. The card client signs requests only when the local key record is marked enrolled. If the completion response is lost after the server commits, the next page load checks the authenticated NCC device status and promotes the staged key only when the active server device ID matches the staged replacement device ID. This prevents a completed recovery from leaving the new phone without the local key needed for card API access.


## Device-bound NCC social API

The social router now applies the same P-256 device-proof middleware after account authentication, before every `/api/social/*` route. This covers feed/profile, friend requests, notifications, conversations/messages, calls/signals, channels, live sessions, uploads, media delivery, moderation and related social endpoints. Requests must carry a fresh signature over the HTTP method, exact original URL path including query string, timestamp, nonce and SHA-256 request-body hash. The middleware validates the active user/device binding, consumes each nonce once, and fails closed on database errors or replay.

The Friends browser client exposes a shared signed-fetch helper backed by the non-exportable P-256 key already enrolled in IndexedDB. Its JSON request helper, conversation SSE stream, private media fetches and profile-document downloads use that helper. The helper refuses external origins and refuses social API access unless the local key is marked enrolled. Cloudinary binary uploads remain direct uploads using a short-lived server-issued upload ticket; the ticket issue/confirm/cancel API calls are device-signed.

**User impact:** users must secure/enroll the current browser/phone in the NCC Device Security panel before using NCC social APIs. Device status, enrollment challenge/enroll and recovery endpoints remain separately authenticated and are not covered by the social router's request-signature middleware. A browser without its private key must use verified device recovery; it must not silently downgrade to bearer-only access.
