# NCC Device Enrollment and Replacement Recovery Browser UI

## Initial phone enrollment

The Friends page provides an explicit "Secure this phone" action:
- checks the authenticated account's current device-binding status;
- creates a P-256 ECDSA key pair with a non-exportable private key;
- stores the private CryptoKey in IndexedDB before requesting enrollment;
- obtains a short-lived server challenge, signs it, and submits the challenge, signature, and public JWK;
- never sends or persists the private key;
- refuses silent replacement when an active or revoked binding already exists.

The server currently labels enrollment as ENROLLMENT_ONLY. This UI does not claim that every NCC endpoint is protected by device signatures.

## Replacement-device recovery

The replacement flow creates another non-exportable P-256 key, stores it with the pending challenge in IndexedDB, waits for the server cooldown, and requires an unused recovery code plus either password re-authentication or linked Google OIDC re-authentication. Google popup messages are accepted only from the exact popup, API origin, and expected message type. The recovery code and password are not persisted in browser storage.

## Browser storage warning

Clearing browser data, uninstalling the browser, or losing IndexedDB data destroys the local private key. If that happens while recovery is pending, the user must begin again and the server starts a new cooldown. Recovery codes must be saved offline before device loss.

## Activation prerequisites

- NCC recovery runtime from PR #635 must be enabled with secure environment variables.
- The dedicated Google callback must be registered in Google OAuth Console.
- Reverse-proxy and application access logs must redact OAuth code/state query parameters.
- The deployment must serve the frontend and callback over HTTPS.
- Full real-browser E2E testing is still required. No production activation is claimed.
