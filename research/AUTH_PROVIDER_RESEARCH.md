# Authentication provider research — 2026-12-29

## Scope and status
This is a research baseline for adding Google, Facebook, Telegram, Apple, Microsoft, email-code and phone-code sign-in. It is not evidence that any social provider is already integrated or live. Existing email/password authentication remains available.

## Sources inspected
1. Google OpenID Connect: https://developers.google.com/identity/openid-connect/openid-connect
2. Meta Facebook Login overview: https://developers.facebook.com/docs/facebook-login/overview/v2.1
3. Meta Graph API getting started: https://developers.facebook.com/docs/graph-api/get-started/
4. Telegram Login / OIDC: https://core.telegram.org/bots/telegram-login
5. Apple Sign in REST API: https://developer.apple.com/documentation/signinwithapplerestapi/
6. Microsoft identity platform OIDC: https://learn.microsoft.com/en-us/entra/identity-platform/v2-protocols-oidc
7. OpenID Foundation OIDC overview: https://www.openid.net/developers/how-connect-works/

## Findings and design decisions
- Use Authorization Code flow on the server for web sign-in. Never accept a profile name/email from browser JavaScript as proof of identity.
- Validate every ID token: signature against provider keys, issuer, audience/client ID, expiry, nonce where used, and provider subject. Use PKCE where supported. Store provider subject and provider name as the stable external identity key.
- Google requires a registered OAuth client and exact redirect URI; validate ID tokens server-side. Existing Google API integration credentials are not automatically a sign-in client.
- Facebook Login can provide public profile and, with the appropriate user permission, email. Do not assume email is returned; require an additional verified email/phone step if needed.
- Telegram Login supports OIDC authorization code with PKCE and signed ID tokens. Validate the signature using Telegram JWKS and validate issuer, audience and expiry. Telegram authentication is not the same as Telegram sending an OTP.
- Apple and Microsoft use their own registered client credentials, callback URIs and token validation rules; do not reuse another provider's credentials or callback.
- Provider sign-in must never grant platform-owner privileges. Owner assignment stays in the separate owner registry and its guarded bootstrap/recovery process.
- Account linking must require a verified identity and prevent silent takeover. If an external provider returns an email already used by a local account, only link/login under an explicit safe policy; never overwrite the local password or owner role.
- OTPs must be random, short-lived, one-time, stored as keyed hashes, rate-limited, attempt-limited and delivered only through a configured provider. Do not claim a code was sent if delivery failed.

## Implementation gate
The provider availability endpoint reports both `configured` and `implemented`. A provider must not be shown as usable unless both are true. At this point, social OAuth routes are not implemented; email/password is implemented, and email OTP depends on configured Resend delivery plus explicit free-tier confirmation.

## Acceptance tests
- Valid/invalid/expired/replayed OAuth state; PKCE and nonce checks.
- Wrong issuer/audience/signature/expiry; missing or unverified email.
- Duplicate identity, existing local email, and account-linking conflict.
- User isolation, owner-role non-escalation, session revocation.
- Provider outage, missing credentials, rate limits, and email/SMS delivery failure.
- Android/mobile popup/redirect and accessibility flows.
