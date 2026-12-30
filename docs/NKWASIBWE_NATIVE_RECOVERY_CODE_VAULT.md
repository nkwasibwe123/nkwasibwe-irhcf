# Native Recovery Code Vault

## Purpose
A native PostgreSQL-backed vault issues high-entropy, single-use recovery codes. Plaintext codes are returned once at issuance; only keyed HMAC-SHA-256 digests are stored. The digest key is derived from the native keyring's `service-auth` purpose.

## Security behavior
- Codes contain 80 bits of random entropy and are formatted as 20 hexadecimal characters.
- Issuing a replacement set revokes all previous unused codes in the same database transaction.
- Consumption is a single conditional UPDATE, so concurrent attempts cannot both consume the same code.
- `consumeWithClient(client, input)` allows a recovery coordinator to consume a code on its existing PostgreSQL transaction client, so code consumption can commit or roll back atomically with device replacement and audit records.
- Malformed codes are rejected before database access.
- Plaintext codes are not logged or stored.

## Integration limits
This module is not mounted into authentication or NCC routes. A caller must combine successful code consumption with identity verification, rate limiting, security cooldown, audit logging, and device replacement in a transactionally safe recovery workflow. Do not treat possession of a code alone as full identity verification. Users must be shown the codes once and instructed to store them offline.

## Deployment requirements
Before production use, validate the actual users.id type, provision the native keyring root securely, back up and recover that root, add database migration/retention controls, and perform security review. No production migration is performed by this change.


## Concurrent issuance protection

Recovery-code replacement now takes a PostgreSQL transaction-scoped advisory lock keyed by the user ID before revoking the prior unused set and inserting the replacement set. This serializes simultaneous issuance attempts for one account, preventing concurrent transactions from leaving two separately issued active sets. Different accounts use different lock keys.
