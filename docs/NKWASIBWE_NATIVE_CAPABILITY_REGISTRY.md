# Native Capability Registry

The capability registry is the central inventory for the Nkwasibwe IRHCF ecosystem. It prevents planned features, provider adapters and implemented native modules from being presented as equivalent.

## Ownership labels

- `native`: implemented by IRHCF-owned code without a mandatory third-party API.
- `adapter`: depends on an optional provider or infrastructure service.
- `mixed`: some IRHCF-owned control-plane code exists, but at least one material dependency remains external.
- `planned`: no implementation is claimed.

## Status labels

- `implemented-foundation`: a tested foundation exists; this does not mean production completeness.
- `foundation`: partial implementation exists and needs broader integration or end-to-end verification.
- `provider-dependent`: operation relies on an external provider.
- `optional-adapter`: external integration is optional, not a core dependency.
- `not-implemented`: planned only.

## Cost classes

- `zero-cost-core`: intended to remain available without user charges; actual hosting still consumes resources.
- `infrastructure`: requires compute, storage, networking or other infrastructure.
- `heavy-compute`: model/media workloads may require substantial resources.
- `transactional`: real payment rails may impose transaction costs.
- `provider-billed`: an external provider may bill the operator.

## Safety rules

1. Unknown capabilities must fail closed rather than silently invoke an external provider.
2. Provider adapters must remain optional and must be guarded by explicit cost/consent policy.
3. A status may be promoted only after relevant automated tests and end-to-end evidence exist.
4. Do not claim that an adapter is a native replacement.
5. N Rendering Power is listed as an optional adapter, not a required runtime component.
6. Zero-cost user access does not imply zero infrastructure cost; hardware, electricity, bandwidth and hosting capacity remain real requirements.

This registry is an inventory and validation primitive, not a feature router or proof that the planned capabilities already exist.
