# Nkwasibwe Native Keyring — Foundation

## Purpose

This is the first native security primitive for the independent Nkwasibwe IRHCF ecosystem. It uses Node.js built-in cryptography only; it adds no third-party package and makes no network call.

## Implemented

- HKDF-SHA-256 key derivation from a root secret.
- Purpose separation for credentials, OAuth context, JWT signing, NCC device binding, data encryption, service authentication and audit integrity.
- Versioned derivation context, stable derivation and non-secret fingerprints for inventory.
- 256-bit root-secret generation using the operating-system cryptographic random source.
- Metadata output never includes root or derived key bytes.

## Root-of-trust boundary

The root secret is read from `IRHCF_CREDENTIALS_KEY` unless injected by a caller. This module does not create a durable root of trust on its own. A production root must be provisioned into a protected secret store or hardware-backed key service and backed up under a documented recovery procedure. Do not generate a new production root during every boot: doing so would make previously encrypted data unreadable.

The module is deliberately not wired into production credential encryption yet. Existing encrypted records depend on the current `secure-credentials.js` derivation. A migration must support dual-read, re-encryption, key-version metadata, rollback and verified backup before switching any production data.

## Not yet implemented

- Durable key-version registry and rotation state.
- Root-key wrapping by TPM/HSM or an independently operated IRHCF key appliance.
- Multi-node key distribution, backup and disaster recovery.
- Production integration into credential, OAuth, JWT and NCC device services.
- Key revocation and rotation workflows with audited approval.

This foundation is not a claim that IRHCF is already independent of its hosting hardware or secret-provisioning channel. It is an internal cryptographic building block for the migration to native infrastructure.
