# NCC Recovery Runtime Composition

## Composition

`backend/core/ncc-recovery-runtime.js` composes the existing native components:
- native keyring (root from IRHCF_CREDENTIALS_KEY);
- recovery-code vault (key purpose service-auth);
- AES-256-GCM OAuth context cipher (key purpose oauth-context);
- password identity verifier using the existing bcrypt adapter;
- dedicated Google OIDC recovery callback adapter;
- one-time Google re-auth transaction store;
- verified NCC device recovery coordinator;
- authenticated and rate-limited recovery router.

The factory fails closed when required configuration or security dependencies are missing. It returns only missing environment-variable names, never their values.

## Required environment configuration

- IRHCF_CREDENTIALS_KEY (at least 32 UTF-8 bytes)
- GOOGLE_SIGNIN_CLIENT_ID
- GOOGLE_SIGNIN_CLIENT_SECRET
- GOOGLE_OAUTH_STATE_SECRET (at least 32 characters)
- NCC_GOOGLE_RECOVERY_REDIRECT_URI (public HTTPS callback, registered separately in Google OAuth Console)
- NCC_GOOGLE_RECOVERY_FRONTEND_ORIGIN (fixed HTTPS frontend origin)

No production environment values were inspected or changed during implementation. At server startup, the runtime reads only these named variables to decide whether recovery can be enabled. Configure values only through secure deployment environment settings. Do not put secrets in source control, chat, browser code, or logs.

## Schema ordering

The server initializes the existing NCC card schema first, then calls runtime.ensureSchema() only when the runtime is enabled. The runtime creates device-proof nonce storage, recovery-code storage, recovery request/audit storage, and Google re-auth transaction storage in foreign-key dependency order. Schema initialization is idempotent at runtime level.

## Activation boundary

The server now mounts the recovery router conditionally, only when all required security configuration is present. It initializes recovery schemas only after the existing NCC card schema. No production environment values were read or changed, no Google callback URL was registered, no reverse-proxy query logging was changed, and no production migration, merge, or deployment was performed. Production activation requires:
- securely provisioned and backed-up root/state secrets;
- dedicated callback URL registration and reverse-proxy redaction of code/state query parameters;
- exact frontend origin verification and browser popup source/origin/message checks;
- end-to-end tests for password and Google recovery, cooldown, one-time code consumption, old-device revocation, and replacement-device activation;
- operational approval for schema creation and deployment.

The recovery code issuance UI and endpoint remain unavailable in environments where required runtime configuration is absent. In configured environments, route availability still depends on secure deployment configuration and the outstanding end-to-end and browser security checks.
