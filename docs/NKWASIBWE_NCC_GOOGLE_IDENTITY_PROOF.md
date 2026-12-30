# NCC Google identity re-authentication

This module adds a separate, server-side Google OIDC re-authentication coordinator for NCC device recovery.

## Flow
1. An authenticated account starts a proof transaction for its own active recovery request.
2. The service stores a SHA-256 hash of OAuth state and encrypts the nonce and PKCE verifier.
3. The callback atomically consumes the one-time transaction, exchanges the authorization code, and verifies the ID token using the existing Google OIDC verifier.
4. The verified Google subject must already be linked to the same authenticated IRHCF user in `oauth_provider_identities`.
5. The recovery request is checked again before returning a server-side verified proof result.

The service requires the existing Google OIDC adapters and authenticated encryption adapters. It does not trust client-provided identity booleans or an arbitrary ID token.

## Integration remains gated
- The module is not mounted in the production server.
- The Google callback URL must be explicitly registered in the Google OAuth client and configured as an HTTPS redirect URI. Do not change production OAuth settings without approval.
- `createNccRecoveryIdentityVerifier` adapts password and Google proof flows to the recovery coordinator and binds Google proof to the exact recovery request ID.
- Google-only verification is available only when that Google subject is already linked to the account. It does not auto-link accounts.
- The existing NCC recovery coordinator expects a boolean-returning identity verifier. Integration must use a server-side, one-time proof adapter and must not accept the module's response object as a client assertion.
- No provider request is made by unit tests; no secrets, database migration, paid service, merge, or deployment are included.


## Route contract
The NCC recovery route factory can optionally accept the Google proof coordinator and expose an authenticated, rate-limited `POST /google/begin` endpoint. It scopes the request to `req.user.id`, returns the authorization URL and opaque transaction ID with `Cache-Control: no-store`, and does not accept a caller-supplied user ID.

The endpoint is a route-factory capability only; it is not mounted in the production server. The browser callback transport and final UI remain unimplemented, and the user must keep an authenticated IRHCF session to submit the callback proof to the recovery completion endpoint.


## Google OIDC adapter boundary
`backend/core/ncc-google-oidc-adapter.js` now adapts the repository's existing Google OIDC implementation for NCC recovery. It requires the recovery callback URL to exactly equal the dedicated `NCC_GOOGLE_RECOVERY_REDIRECT_URI`, rejects non-HTTPS public callback URLs, and refuses token exchange if the callback differs. The shared OIDC implementation now accepts an explicit callback override for this isolated flow while preserving `GOOGLE_SIGNIN_REDIRECT_URI` as the default for ordinary sign-in. Both authorization and token exchange use the same dedicated recovery callback, and PKCE plus ID-token signature/issuer/audience/nonce checks remain enforced.

This adapter is a tested composition primitive only. It is not yet instantiated or mounted by `backend/server.js`; the exact callback endpoint and browser handoff still need implementation and end-to-end verification.


## Callback isolation prerequisite
Before any route is mounted, configure `NCC_GOOGLE_RECOVERY_REDIRECT_URI` as a separate HTTPS callback URL in the Google OAuth client. It must not reuse the ordinary `/api/auth/google/callback` sign-in route: that route consumes sign-in transactions and issues normal login sessions. The recovery callback needs its own narrowly scoped handler and browser handoff, bound to the authenticated IRHCF recovery transaction. Until that handler, handoff, UI, server composition and end-to-end tests exist, Google recovery remains unavailable in production.


## Isolated callback relay contract
The route factory now exposes `GET /google/callback` only when the Google recovery proof coordinator and a validated frontend origin are supplied. The callback:
- accepts only bounded provider code/state strings (or a bounded provider-denial result);
- returns a minimal no-store HTML page with a strict fixed `postMessage` target origin;
- sends the one-time code and state only to the opener at the configured frontend origin;
- uses no external scripts, images, redirects, or caller-selected return URLs;
- sets `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`, and a restrictive CSP.

The callback does not authenticate the identity or consume the transaction. The authenticated recovery completion request passes the callback values as an identity proof to the existing coordinator, which checks user ID, transaction ID, state hash, one-time consumption, PKCE, OIDC nonce/signature/issuer/audience, linked Google subject, and exact pending recovery request. This keeps Google proof consumption and the one-time NCC recovery code in the recovery coordinator's transaction rather than consuming OAuth proof twice.

The frontend must accept messages only when `event.origin` equals the configured IRHCF API origin, `event.source` is the popup it opened, and `event.data.type` is `IRHCF_NCC_GOOGLE_RECOVERY`. It must retain the transaction ID and recovery request ID in the initiating authenticated window and submit the code/state only to the authenticated recovery completion route. Do not put these values in localStorage, URLs, analytics, or application logs. Reverse-proxy/access logs must redact callback query parameters `code` and `state`.

This route-factory work is not yet mounted in `backend/server.js`, and no Google redirect URI or production environment variable has been changed. The UI, server composition, environment configuration, and full end-to-end test remain required before enabling the feature.
