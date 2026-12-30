# Native OAuth Context Cipher

This module protects short-lived OAuth recovery context (OIDC nonce, PKCE verifier, and exact callback URI) before it is stored in PostgreSQL.

- AES-256-GCM authenticated encryption using Node's built-in crypto.
- Derives a dedicated 32-byte key from the native keyring purpose oauth-context.
- Uses a fresh 96-bit random IV for every encryption and fixed versioned additional authenticated data.
- Stores a versioned envelope containing IV, authentication tag, and ciphertext only.
- Rejects malformed, oversized, unsupported-version, and tampered envelopes.
- Does not log or persist plaintext context.

The module is a native primitive only. It is not wired into server composition, has not changed production keys, and does not activate Google recovery. The native keyring root remains an operational secret that must be securely provisioned and backed up before production use.
