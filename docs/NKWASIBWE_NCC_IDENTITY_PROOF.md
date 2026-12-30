# NCC Recovery Identity Proof

## Password re-authentication adapter

`backend/core/ncc-identity-proof.js` provides a server-side adapter for accounts that have a password credential. It scopes the lookup to the authenticated user ID, reads only the stored password hash, and delegates comparison to the existing bcrypt-compatible adapter. A client-supplied boolean or ordinary bearer token is never accepted as independent identity proof.

The recovery coordinator can receive:

```js
const { createNccIdentityProofVerifier } = require("./core/ncc-identity-proof");
const identity = createNccIdentityProofVerifier({ pool, bcrypt });
const recovery = createNccVerifiedDeviceRecovery({
  pool, recoveryCodeVault, verifyIdentityProof: identity.verifyIdentityProof
});
```

The recovery request's `identityProof` shape for this adapter is:

```json
{ "method": "password", "password": "user-entered-password" }
```

Do not log, persist, or echo this proof. The caller must enforce rate limits on the recovery completion route. Existing route-level limits are still required.

## Explicit limitations

- This adapter is not mounted into the live server and does not change production authentication.
- It supports password-backed accounts only.
- Google/OAuth-only accounts need a separate server-verified fresh OAuth re-authentication flow with a one-time state/nonce bound to this recovery request. Do not accept an arbitrary ID token without nonce, audience, issuer, subject-to-user binding, and replay checks.
- Email login OTP is not automatically treated as independent recovery proof; its current route issues a login session, not a recovery-request-bound proof.
- No schema migration, external provider call, paid service, merge, or deployment is performed by this change.
