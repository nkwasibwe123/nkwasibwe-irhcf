# OAuth transaction context encryption

The durable OAuth transaction store requires authenticated encryption adapters. The supported adapter is `backend/core/oauth-context-cipher.js`, which uses AES-256-GCM with a fresh 96-bit random IV per payload and versioned associated data.

## Key provisioning

Generate a dedicated 32-byte key outside the application, for example with Node.js:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"
```

Set the resulting value as the secret environment variable `IRHCF_OAUTH_CONTEXT_ENCRYPTION_KEY`. Do not commit the value, put it in source control, expose it to browser code, or reuse `JWT_SECRET`/provider credentials. Use the secret manager and access controls for the production environment. Back up the key securely: losing it makes outstanding transaction contexts undecryptable. Rotate it only with a planned compatibility/migration procedure; replacing it immediately invalidates active OAuth transactions.

## Use

```js
const { createOAuthContextCipher } = require('./core/oauth-context-cipher');
const { createOAuthTransactionStore } = require('./core/oauth-transaction-store');
const cipher = createOAuthContextCipher(); // throws if the dedicated key is absent or invalid
const oauthTransactions = createOAuthTransactionStore({
  pool,
  encryptPayload: cipher.encryptPayload,
  decryptPayload: cipher.decryptPayload
});
```

The adapter fails closed if the key is missing, malformed, or not exactly 32 bytes. It authenticates the envelope and rejects tampering; plaintext is never stored by this adapter. Do not log ciphertext envelopes or decrypted context. OAuth provider status must remain disabled until callback, account resolution, session issuance, credentials, and end-to-end security tests are complete.
