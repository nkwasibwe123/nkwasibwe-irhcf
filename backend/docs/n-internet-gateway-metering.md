# N-Internet gateway byte-meter reconciliation boundary

This module is a fail-closed accounting contract. It does not configure a host router, install WireGuard, create tunnels, enable NAT, or forward packets.

## Inputs
A trusted gateway agent must submit monotonically increasing gateway sequence metadata and byte counters for a specific gateway/session. The provider adapter must supply a separately authenticated, fresh provider-side usage snapshot for the exact same gateway/session. Both timestamps must be fresh and not in the future.

## Reconciliation
The reconciler accepts a record only when gateway/provider/session identities are valid; counters are non-negative safe integers; and gateway RX + TX bytes exactly equal provider-consumed bytes. Any mismatch, stale reading, identity mismatch, counter overflow, or duplicate durable claim fails closed.

Use `createNInternetGatewayMeterStore(pool)` for PostgreSQL persistence. Its primary key prevents replay of a provider sequence for the same gateway/provider/session, and database checks enforce equality of persisted byte totals.

## Safety boundary
- Never accept gateway counters from an end-user browser.
- Authenticate gateway agents with rotated, revocable device credentials before exposing a route.
- Provider usage must be independently signed/verified by the provider-meter verifier.
- Counter resets, wraparound, missing readings, and provider rounding are unsupported and fail closed until a provider-specific reviewed adapter handles them.
- A successful reconciliation records usage only. It does not activate grants, create provider capacity, or enable packet forwarding.
- Keep quota grants disabled until a real authorized gateway and provider integration pass end-to-end tests.
- No paid provider, hardware, hosting, or subscription is required or initiated by this module.
