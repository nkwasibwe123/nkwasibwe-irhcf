# Platform owner bootstrap and recovery

This feature establishes one platform owner in PostgreSQL and provides one-time recovery codes. It is separate from HAND OF GOD provider consent and does not enable external-account actions or execution.

## Bootstrap configuration

After the intended existing IRHCF account has been confirmed, configure these backend-only environment variables in the hosting provider's secret/environment settings:

- `IRHCF_OWNER_BOOTSTRAP_EMAIL`: the exact email address of the existing account.
- `IRHCF_OWNER_BOOTSTRAP_TOKEN`: a cryptographically random secret with at least 32 characters.

Do not place either value in source control, browser code, issue comments, or chat. Do not share the bootstrap token with anyone. The application does not generate or reveal this token.

The signed-in account calls `POST /api/owner/bootstrap` with its current password and the bootstrap token. The authenticated account email must match the configured email, and the password must match the existing database password. Only one owner can be established. The response contains ten recovery codes exactly once; save them offline in a secure password manager. The database stores only bcrypt hashes.

## Recovery

Call `POST /api/owner/recover` with the registered owner email, one unused recovery code, and a new password. This endpoint is rate-limited. A successful recovery:

1. Locks the owner record and unused recovery-code rows in one database transaction.
2. Consumes all existing recovery codes.
3. Updates the account password hash.
4. Increments `users.token_version`, revoking all previously issued JWT sessions.
5. Issues ten new recovery codes and stores only their bcrypt hashes.
6. Writes a critical audit event.

The new codes are returned only in the successful response. Save them securely before closing the response. Every previous recovery code becomes invalid.

An authenticated owner can rotate codes through `POST /api/owner/recovery-codes` by providing the current password and `confirmRotation: true`.

## Status

An authenticated user can call `GET /api/owner/status` to see whether an owner has been established and whether their own account is the owner.

## Operational safeguards

- Do not enable bootstrap variables until the correct existing account has been verified.
- Remove `IRHCF_OWNER_BOOTSTRAP_TOKEN` from the hosting environment after successful bootstrap.
- Never send recovery codes or passwords to support staff or paste them into source control.
- This change is not a production deployment. Production configuration and deployment require a separate, deliberate operator action.
