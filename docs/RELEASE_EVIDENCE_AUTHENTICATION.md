# Release Evidence Authentication

## Why this gate exists

The release-readiness evaluator consumes a structured `releaseEvidence` object. Revision matching, timestamps, artifact hashes and zero-cost declarations are useful consistency checks, but they do **not** prove who produced those values. A caller could otherwise fabricate a fully passing evidence object.

The evaluator therefore requires an Ed25519 signature over the complete evidence object before it can return `RELEASE_READINESS_APPROVED`.

## Signature contract

- The trusted verifier key is supplied to the backend as `IRHCF_RELEASE_EVIDENCE_PUBLIC_KEY` (PEM SubjectPublicKeyInfo).
- The evidence producer signs the canonical JSON UTF-8 bytes of the complete `releaseEvidence` object **excluding** its `attestation` member.
- Canonicalization recursively sorts object keys, preserves array order, and emits compact JSON.
- The evidence object includes:
  ```json
  {
    "attestation": {
      "algorithm": "ed25519",
      "signature": "<base64-signature>"
    }
  }
  ```
- The private key belongs only to the separately controlled evidence-attestation service. Never place it in this repository, application environment, client, CI logs, or candidate artifact.
- Missing keys, missing signatures, unsupported algorithms, malformed signatures, and modified evidence fail closed.

## Key setup

Generate a dedicated Ed25519 key pair in a controlled environment:

```sh
openssl genpkey -algorithm ED25519 -out release-evidence-private.pem
openssl pkey -in release-evidence-private.pem -pubout -out release-evidence-public.pem
```

Provision only the public PEM value to the backend as `IRHCF_RELEASE_EVIDENCE_PUBLIC_KEY`. Protect and back up the private key separately. Rotate keys through a reviewed change and a planned overlap strategy; do not silently replace the trust anchor.

## Current integration boundary

This change authenticates evidence; it does not create evidence or independently operate GitHub, test, security-audit, staging, rollback, or cost-accounting systems. Those producers still need to be integrated with a separately controlled signer that verifies their raw outputs before signing. A signature proves the trusted signer attested to the payload; it does not make an inaccurate upstream observation true.

Until the public key and trusted evidence producer are configured, release readiness intentionally remains blocked. CI success for this pull request is not a release attestation for a future candidate revision.

## Safety

- Readiness approval never merges, publishes, promotes, or deploys.
- Human production-promotion authorization remains separate.
- No paid service, hosted signer, sandbox, or deployment is enabled by this change.
