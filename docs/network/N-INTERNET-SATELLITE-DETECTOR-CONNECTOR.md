# N-Internet satellite detector and connector adapter

## Purpose
The satellite adapter is a provider-neutral integration boundary. It does not claim that every satellite can provide internet to a handset. It separates three distinct things:

1. **Orbital visibility:** computed from current, timestamped orbital elements (for example TLE/OMM) and the user's observer coordinates using a validated SGP4 implementation.
2. **RF acquisition:** measured by a compatible, physically connected satellite receiver/terminal. A prediction that a satellite is above the horizon is not proof of RF lock.
3. **Internet service:** provided by an authorized satellite operator and compatible terminal, then independently verified at the N-Internet gateway.

## Detector configuration
The status adapter recognizes these server-side environment variable names:
- `N_INTERNET_SATELLITE_EPHEMERIS_SOURCE_URL`: HTTPS endpoint for a future approved orbital-data provider.
- `N_INTERNET_SATELLITE_OBSERVER_LAT` and `N_INTERNET_SATELLITE_OBSERVER_LON`: observer coordinates. They are not returned by the status API.
- `N_INTERNET_SATELLITE_RECEIVER_ID`: identifier for a compatible receiver.

Presence and syntax validation only produce `CONFIGURED_UNVERIFIED`. The current implementation deliberately returns no detected satellites and no visibility prediction until a trusted ephemeris ingestion, SGP4 pass predictor, freshness checks and physical receiver telemetry adapter are implemented and tested.

## Connector configuration
- `N_INTERNET_SATELLITE_PROVIDER`: provider adapter identifier.
- `N_INTERNET_SATELLITE_TERMINAL_ID`: provisioned terminal identifier.
- `N_INTERNET_SATELLITE_CONNECTOR_URL`: HTTPS provider/gateway integration endpoint.
- `N_INTERNET_SATELLITE_CONNECTOR_TOKEN`: server-side credential; never returned to clients.

Presence of these values is not authentication or proof of service. A real provider adapter must implement the operator's documented API, terminal activation and service entitlement checks. Gateway reachability, upstream health and metered provider counters must then be reconciled before forwarding or subscriber quota can be enabled.

## Safety invariants
- No RF scanning, transmission, terminal control, provider API calls or socket activity is performed by the current status adapter.
- No satellite is marked detected based only on a configured TLE URL or observer coordinate.
- No generic satellite is treated as an internet provider.
- No connector state can enable forwarding or quota.
- Never expose provider credentials or observer coordinates in API responses.
- Do not configure or operate radio equipment without the required RURA approvals, spectrum assignment and provider permissions.
- The status route is authenticated and read-only.

## Hardware and handset reality
Most satellite broadband systems use a dedicated antenna/terminal as the satellite link. The N-Internet gateway can then distribute that backhaul through licensed LTE/5G radio access equipment or an authorized wholesale mobile partner. A normal LTE handset does not become a universal satellite terminal through software alone. Direct-to-device satellite service requires compatible handset radio hardware and an operator/satellite-provider arrangement.

## TLE input validation foundation

The backend now includes `core/n-internet-satellite-ephemeris.js`, a bounded parser/validator for externally supplied two-line element (TLE) records. It checks line length and checksum, matching catalog identifiers, epoch syntax, calendar validity, and configurable freshness limits. Input is capped at 500 records and names are sanitized.

This component only classifies data as `FRESH_UNPROPAGATED`, `STALE`, or `INVALID`. It does not download orbital data, run SGP4, calculate azimuth/elevation or pass windows, detect RF signals, or claim internet connectivity. A reviewed SGP4 propagation implementation and real receiver telemetry remain required before visibility or signal-lock claims are permitted.


## SGP4 pass-prediction adapter boundary

The backend now includes `core/n-internet-satellite-pass-predictor.js`. It accepts an explicitly supplied SGP4-compatible engine interface and computes sampled topocentric pass windows from fresh, checksum-valid TLE records and validated observer coordinates. It bounds the horizon, sample interval, observer altitude, elevation threshold and input count. It reports pass prediction separately from RF lock and internet service.

The SGP4 engine is deliberately dependency-injected: no satellite propagation package is bundled or downloaded by this change. Without a reviewed engine implementation, the predictor returns `SGP4_ENGINE_UNAVAILABLE` and no passes. Tests use a deterministic fake engine only to test adapter plumbing; those test passes are not real orbital predictions. Before production use, pin and review a maintained SGP4 library, wire it into the server, verify against published reference vectors, and add pass-boundary interpolation and receiver telemetry validation.
