# Durable OAuth login transactions

`backend/core/oauth-transaction-store.js` is a persistence primitive for provider sign-in and authenticated account linking. It is intentionally not mounted as an HTTP route and does not enable any provider by itself.

## Required adapters

Create the store with:
- the application's PostgreSQL pool;
- `encryptPayload` and `decryptPayload` backed by authenticated encryption (for example, the existing credential encryption adapter, provided it supports authenticated decryption).

Do not pass plaintext secrets to the database. The store hashes the opaque OAuth state with SHA-256 and encrypts the nonce and PKCE verifier as one protected context.

## Start an OAuth transaction

Generate independent cryptographically random values for:
- opaque state (at least 32 bytes);
- OIDC nonce (at least 32 bytes);
- PKCE verifier (43–128 URL-safe characters).

Use the provider's registered HTTPS callback URI. For sign-in, use `intent: "sign_in"` and no user ID. For linking, use `intent: "link_account"` and the currently authenticated user ID; never accept that ID from an untrusted request body.

Call `ensureSchema()` during a controlled schema initialization path, then `create(...)`. Build the provider authorization URL with the returned state, nonce, and the S256 challenge derived from the same verifier. The verifier itself must never be sent to the browser or provider.

## Handle the callback

1. Validate the callback's provider route and error parameters.
2. Call `consume({ provider, intent, state })` before exchanging the authorization code. The conditional database update is the one-time claim; only one concurrent callback can obtain the protected context.
3. Exchange the code using the exact stored redirect URI and PKCE verifier.
4. Validate the provider's ID-token signature and all issuer, audience, authorized-party, expiry, issued-at, nonce, subject, and verified-email claims using provider-specific trusted keys.
5. For sign-in, resolve accounts by the immutable provider subject. Do not silently link by matching email. If an email already exists, require an authenticated linking flow or an explicit account-recovery procedure.
6. For linking, verify the authenticated user still matches the stored user ID and require recent re-authentication before attaching the external subject.
7. Persist the provider subject under a unique provider/subject constraint and issue the application's normal session only after all checks pass.

A consumed transaction cannot be retried. On provider failure, the user must start a fresh authorization flow. Do not log authorization codes, raw state, nonce, PKCE verifier, tokens, or decrypted transaction context.

## Rollout boundary

Provider status must remain disabled until the callback, account-resolution rules, session issuance, CSRF/origin protections, rate limits, audit events, and provider credentials are complete and tested. Never enable OAuth based solely on credentials being present.
