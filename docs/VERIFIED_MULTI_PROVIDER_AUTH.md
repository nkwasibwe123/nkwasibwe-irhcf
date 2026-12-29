# Verified multi-provider authentication

The public discovery endpoint `GET /api/auth/providers` reports which identity-provider integrations have complete server-side configuration. It does not authenticate users and never grants owner privileges.

## Supported provider configuration

- Google: `GOOGLE_LOGIN_CLIENT_ID`, `GOOGLE_LOGIN_CLIENT_SECRET`, `GOOGLE_LOGIN_REDIRECT_URI`
- Facebook: `FACEBOOK_LOGIN_APP_ID`, `FACEBOOK_LOGIN_APP_SECRET`, `FACEBOOK_LOGIN_REDIRECT_URI`
- Telegram: `TELEGRAM_LOGIN_CLIENT_ID`, `TELEGRAM_LOGIN_CLIENT_SECRET`, `TELEGRAM_LOGIN_REDIRECT_URI`
- Apple: `APPLE_LOGIN_CLIENT_ID`, `APPLE_LOGIN_TEAM_ID`, `APPLE_LOGIN_KEY_ID`, `APPLE_LOGIN_PRIVATE_KEY`, `APPLE_LOGIN_REDIRECT_URI`
- Microsoft: `MICROSOFT_LOGIN_CLIENT_ID`, `MICROSOFT_LOGIN_CLIENT_SECRET`, `MICROSOFT_LOGIN_REDIRECT_URI`

Email verification-code delivery requires `IRHCF_SMTP_HOST`, `IRHCF_SMTP_USER`, `IRHCF_SMTP_PASSWORD`, and `IRHCF_EMAIL_FROM`.

## Security requirements for the implementation

1. Complete provider configuration is necessary but not sufficient: callbacks must validate state, issuer, audience, signature, nonce, redirect URI and verified email claims as applicable.
2. Never link accounts solely because two providers return the same unverified email.
3. A successful provider login must complete a separate short-lived email or phone verification challenge before issuing the application session.
4. Store only hashes of one-time codes; enforce expiry, attempt limits, resend throttling and one-time consumption.
5. Provider login never creates or grants platform-owner status. Owner authorization remains a server-side database check.
6. Keep all provider secrets in Render environment secrets, never in Git or browser code.

The current change adds provider readiness discovery only. OAuth callbacks, account linking and OTP delivery must be implemented and tested before any provider is advertised as usable for sign-in.
