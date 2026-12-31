# N-Internet: Satellite Backhaul + Own RAN Architecture

Status: engineering blueprint only. No radio transmission, provider activation, purchase, paid infrastructure, production deployment, or regulatory application is authorized by this document.

## 1. Target outcome

Build an independently operated N-Internet access network in which a satellite service is an upstream/backhaul option and N-Internet radio access sites provide local mobile coverage. Compatible ordinary LTE/5G handsets may attach only after lawful spectrum, network, SIM/USIM, device-band, and regulatory prerequisites are satisfied.

A satellite terminal is the backhaul endpoint; it is not a magic direct-to-phone satellite receiver. The Infinix Smart 10 (X6725) is treated as a conventional 2G/3G/4G/4.5G handset unless its manufacturer documents otherwise. The Android companion app can monitor connectivity and account state; it cannot create a base station, grant radio spectrum, or turn the handset into a satellite terminal.

## 2. Logical architecture

```text
Satellite provider / other authorized upstream
                 |
          Satellite terminal
                 |
       Secure N-Internet edge gateway
                 |
       IP transport / routing / firewall
                 |
     N-Internet packet core (EPC / 5GC)
                 |
       RAN control + site management
                 |
    Authorized LTE eNodeB / 5G gNodeB sites
                 |
     Compatible phones + provisioned USIM
                 |
      NCC identity / quota / customer portal
```

The initial software lab uses a simulated RAN and synthetic counters only. It must not transmit RF or expose a public proxy.

## 3. Software components

- **Subscriber identity:** NCC-to-N-Internet account mapping; unique subscriber identity; status, revocation, and audit trail. NCC remains a membership identity, not a bank/payment card.
- **Core network integration boundary:** adapter interface for a standards-based EPC/5GC such as Open5GS. Keep vendor/core-specific code behind an adapter.
- **RAN integration boundary:** adapter interface for an LTE/5G RAN implementation such as srsRAN/OCUDU. No RF operation is enabled by this blueprint.
- **Gateway:** authenticated upstream interface, route policy, DNS policy, NAT, firewall, health checks, and fail-closed behavior.
- **Gateway readiness evidence gate:** an owner-only read-only endpoint (`GET /api/n-internet/gateway/readiness`) evaluates fresh server-side evidence for provider authentication, terminal/uplink health, gateway reachability, packet-core and RAN health, site/spectrum authorization, reconciled metering, cost/regulatory/security approval, and a clear emergency stop. Evidence older than 60 seconds, missing, future-dated, or incomplete is blocked. Even a complete evidence report is not an activation command: the evaluator always returns `internetLive:false`, `networkForwardingActive:false`, `radioTransmissionEnabled:false`, and `quotaGrantActivated:false`.
- **Satellite/backhaul abstraction:** provider-neutral uplink state, latency/loss/throughput observations, usage counters, cost ceiling, and disconnect-on-cost-uncertainty policy. No provider credentials or subscription are configured.

- **Orbital pass prediction:** the backend pins the MIT-licensed `satellite.js` 6.0.2 SGP4/SDP4 implementation and uses it to propagate fresh TLE records, transform positions into observer look angles, and produce sampled visibility windows. The current predictor defaults to a 10-degree minimum elevation, a 24-hour horizon, and 30-second samples. Pass boundaries are linearly interpolated between adjacent valid samples to improve on raw 30-second boundary quantization; this remains an approximation, not precision acquisition timing. The current test confirms that the pinned library loads and propagates a generated checksum-valid test TLE and checks synthetic crossing interpolation; it is not yet a published Vallado reference-vector validation.
- **Ephemeris source client:** an owner-only backend operation can retrieve TLE text from an explicitly allowlisted HTTPS hostname, reject redirects, enforce a timeout and response-size ceiling, validate TLE checksums/epochs, and pass fresh records into the SGP4 predictor. It requires both `N_INTERNET_SATELLITE_EPHEMERIS_SOURCE_URL` and the exact hostname in `N_INTERNET_SATELLITE_EPHEMERIS_ALLOWED_HOSTS`; no source is selected or contacted by default. The prediction endpoint is `/api/n-internet/satellite/ephemeris/predict` and remains owner-only. It reports geometry only; no receiver lock, terminal session, or internet forwarding is activated.\n- **Important separation:** orbital visibility is not RF detection. This predictor does not fetch TLE/OMM data, scan radio frequencies, control a dish, verify a modem lock, authenticate a satellite terminal, establish an uplink, or route internet traffic. `signalLock` and `internetLive` remain false. A fresh trusted ephemeris feed, reference-vector validation, receiver telemetry, and an authenticated provider gateway are still required before any operational claim.

- **Quota ledger:** daily account quota is a policy ceiling, not a promise of capacity. The 3 GB/day target may only be activated after independently verified upstream capacity, provider allowance, fair-share calculations, and actual usage metering. Never mint or display real data as granted from a simulation.
- **NCC client:** shows account identity, provisioning state, gateway state, measured usage, and explicit reason when access is unavailable.
- **Observability:** per-site health, backhaul health, core health, subscriber sessions, measured traffic, alerts, and immutable audit events.

## 4. Fail-closed operating states

- `LAB_SIMULATION`: synthetic topology/counters only; no RF and no real internet claim.
- `NO_UPLINK`: upstream absent; subscriber data access disabled.
- `UPLINK_READY`: authenticated, authorized upstream has passed health and cost checks.
- `CORE_READY`: core services are healthy; no implication that a radio site is live.
- `RAN_AUTH_PENDING`: radio equipment is configured only for lab/no-transmit mode pending written regulatory clearance.
- `SITE_AUTHORIZED`: site and spectrum approvals have been verified by an operator; still requires equipment and field acceptance tests.
- `SERVICE_ACTIVE`: end-to-end internet path has passed live tests and usage metering is reconciled.
- `COST_BLOCKED`, `REGULATORY_BLOCKED`, `SECURITY_BLOCKED`: access remains disabled.

Unknown, stale, contradictory, or unauthenticated state must resolve to blocked, never active.

## 5. Required security controls

- Default-deny routing; no open relay, public proxy, or unapproved VPN exit.
- Mutual authentication between gateway, core adapters, and site agents.
- Per-device credentials, rotation, revocation, replay protection, and signed telemetry.
- Encryption in transit; secrets only in protected runtime configuration.
- Subscriber privacy: least-privilege access, short retention where feasible, and auditable administrative actions.
- Usage accounting reconciles gateway counters with core/session counters; simulated counters are labelled synthetic and excluded from billing/quota grants.
- Emergency stop disables forwarding and site activation controls.

## 6. Rwanda regulatory and deployment gates

Before any transmission or commercial service:
1. Obtain written RURA guidance on the exact business model and applicable license categories (infrastructure provider, network/service provider, satellite earth station, and radio-frequency authorizations as applicable).
2. Confirm spectrum assignment, permitted bands, emission limits, equipment type approval, site authorization, and any interconnection/numbering obligations.
3. Complete site survey, land rights, structural engineering, environmental and aviation clearances where required.
4. Confirm upstream satellite provider service availability, terminal approval, contract terms, capacity limits, fair-use policy, data residency/security obligations, and total cost in writing.
5. Obtain explicit owner approval for every non-zero cost before ordering equipment, starting a subscription, activating a paid service, or deploying billable resources.
6. Complete a controlled field acceptance test with authorized equipment and a written rollback/emergency-stop plan.

RURA's online Network Infrastructure Provider page lists application documents and an application fee marked free, while RURA's published electronic-communications licensing fee schedule lists fees for national fixed/mobile infrastructure and international gateway facilities. These sources do not support assuming the overall license or project is free. Obtain a written, current fee determination from RURA before proceeding.

## 7. Zero-cost development boundary

Allowed now:
- architecture and API contracts;
- software-only simulator and deterministic synthetic tests;
- NCC identity/state integration;
- gateway policy and health-check code that cannot forward production traffic;
- documentation, threat modelling, and CI tests using existing free repository workflows.

Not allowed without separate explicit approval:
- buying towers, antennas, radios, USIMs, servers, satellite terminals, or power systems;
- satellite subscriptions, data bundles, spectrum/license/site fees, paid APIs, or paid cloud resources;
- RF transmission, public service launch, production routing, or changes that incur charges.

## 8. Milestones and acceptance criteria

### M0 — Software architecture and compliance gate
- This document reviewed.
- All radio and upstream actions remain disabled by default.
- CI checks the architecture contract and prohibited activation defaults.

### M1 — Software-only network simulator
- Model sites, satellite backhaul state, core state, subscriber sessions, and health.
- Generate synthetic metrics explicitly marked `synthetic=true`.
- Prove that synthetic capacity cannot activate quota grants or report internet as live.

### M2 — Core/gateway integration in isolated lab
- Run only in a local, non-broadcast lab after hardware and runtime are separately approved.
- Test subscriber authentication, route policy, fail-closed, metering reconciliation, and emergency stop.

### M3 — Regulatory/provider readiness
- Written RURA scope and fee confirmation.
- Written upstream provider availability and full cost/allowance confirmation.
- Site, spectrum, equipment, and interconnect approvals.

### M4 — Authorized field pilot
- Install only approved equipment at approved sites.
- Validate attach, DNS, HTTPS, latency, packet loss, throughput, roaming/hand-off where applicable, quota reconciliation, and emergency stop.
- Only then mark the service active and consider any user quota.

## 9. Upstream technical references

- Open5GS provides open-source EPC/5GC functions and USIM support; integration still requires compatible RAN, devices, configuration, and lawful spectrum.
- srsRAN/OCUDU documents LTE/5G RAN components and integration with a third-party core; running a real network requires Linux compute and radio hardware.
- Satellite NTN demonstrations are distinct from a conventional satellite broadband terminal used as IP backhaul.

This blueprint is a build specification, not proof of a working radio network or internet service.
