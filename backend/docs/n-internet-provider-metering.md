# N-Internet provider metering adapter boundary

This directory contains a provider snapshot verifier, not a live provider integration.

## Accepted snapshot

A provider-specific adapter must obtain the provider's remaining transferable balance using an authorized provider API or signed gateway feed, then normalize exactly these fields:

- `providerId`: configured provider identity.
- `sourceId`: stable provider account or meter identifier (never a credential).
- `sequence`: strictly increasing provider sequence.
- `capturedAt`: canonical UTC ISO-8601 timestamp.
- `availableBytes`: non-negative safe integer representing provider-reported available capacity.

The provider signs the canonical JSON representation of those fields using HMAC-SHA256. The verifier compares signatures in constant time, rejects stale/future snapshots, rejects malformed values, and requires an atomic durable `claimSnapshot` callback before returning a record marked `providerMeteringVerified`.

## Mandatory integration requirements

1. Keep the provider signing secret server-side in a secret manager/environment variable. Never send it to a browser, log it, or commit it.
2. Use `createNInternetProviderMeterReplayStore(pool)` for the PostgreSQL unique constraint on `(provider_id, source_id, sequence)` and its atomic `INSERT ... ON CONFLICT DO NOTHING`. A process-local Set is not sufficient. Pass `replayStore.claimSnapshot` to the verifier.
3. Implement a provider-specific adapter only after an actual provider API contract, authorization, rate limits, balance semantics, and terms have been reviewed.
4. Confirm that the provider balance represents usable data capacity for this network, not an unrelated billing balance or promotional allowance.
5. Feed only the verifier result through `createNInternetProviderMeterQuotaBridge` into the existing internal daily quota ledger. Do not accept client-submitted balances or `providerMeteringVerified` flags.
6. Do not activate user grants until a lawful gateway is connected and its independent byte counters reconcile with provider-side usage.
7. Keep unknown provider status, expired readings, failed signatures, replay, and uncertain cost fail-closed.

## Current production boundary

No provider adapter, provider credential, durable replay table, gateway byte counter, grant activation, or packet-forwarding integration is included in this foundation. The verifier is not mounted as a public route and cannot provision data by itself. No provider purchase or paid service is required or initiated by this code.
