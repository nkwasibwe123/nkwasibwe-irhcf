# HAND OF GOD — Independent Network and Infrastructure

Status: architecture specification only. No network hardware, carrier service, radio spectrum, satellite link, or production network is provisioned by this document.

## Goal
Make Nkwasibwe IRHCF local-first and resilient, reducing dependence on third-party AI APIs and cloud platforms while preserving lawful connectivity to external networks.

## Important reality
A self-owned network can provide private connectivity among enrolled devices and sites, and can host services locally. It cannot provide worldwide reach or reach arbitrary internet destinations without some combination of licensed carrier/ISP transit, lawful radio spectrum, physical fiber/microwave links, or authorized satellite connectivity. Mesh networking extends connectivity only where participating nodes and backhaul exist; it is not a magic replacement for global infrastructure.

## Architecture layers
1. **Local-first core:** self-hosted application APIs, database, object storage, identity, audit log, task queue, and local inference where hardware permits.
2. **Private overlay:** authenticated WireGuard-based site/device mesh or equivalent, with device enrollment, key rotation, ACLs, and revocation. Never expose administrative services directly to the public internet by default.
3. **Site networking:** Ethernet/Wi-Fi LAN, managed routers, VLAN segmentation, firewall rules, DNS, DHCP, and monitored gateways.
4. **Store-and-forward:** encrypted queues and synchronization for intermittent links; conflict resolution and clear stale-data indicators.
5. **External transit adapters:** connect to licensed ISP/carrier services or authorized satellite providers. Track provider, terms, bandwidth, latency, uptime, and costs.
6. **Optional community mesh:** only with node-owner consent, compliant equipment, permitted frequencies/power levels, and documented routing/peering agreements.

## Independence and resilience requirements
- Local operations continue during WAN outages for functions whose data and compute are local.
- Cache only content the platform is permitted to store; respect provider licensing and expiry.
- Local AI uses installed open-weight models and local compute, with transparent capability limits.
- Automatically select among configured, authorized links based on health and policy; do not evade captive portals, payment, authentication, or provider restrictions.
- Queue external requests during outages and retry with bounded backoff.
- Back up configuration and data; test restoration.
- Publish a status view showing local/mesh/WAN connectivity separately.

## Cost policy
- Default to local software, open standards, and genuinely free tiers.
- No paid subscription, API, bandwidth plan, satellite service, or hardware purchase may be activated without the owner's explicit approval.
- The current project budget constraint is 0 RWF for recurring AI/API spend; preserve it unless the owner explicitly changes it.
- Never obtain paid service by bypassing payment, abusing trials, stealing credentials, or impersonating another subscriber.

## Network security
- Mutual authentication for enrolled nodes; unique device keys; short-lived credentials where possible.
- Default-deny firewall and least-privilege network ACLs.
- Separate user, server, camera/IoT, and management segments.
- Encrypted links, secure DNS configuration, signed updates, patch management, and intrusion monitoring.
- Rate limits, DDoS protections at owned boundaries, and incident-response procedures.
- No scanning or controlling networks outside the explicitly authorized scope.

## Password and account administration
- HAND OF GOD may rotate, reset, or recover credentials only for IRHCF-owned accounts and systems, or accounts where the owner has granted explicit administrative authority.
- Use documented provider recovery and administrator APIs; require step-up authentication and audit records.
- Never change another person's password, defeat MFA, extract password hashes, or take over an account.
- Store secrets in a vault; do not reveal passwords to agents or logs. Prefer passkeys and scoped service tokens.

## Acceptance tests
1. Local chat, task execution, and local storage remain available with WAN disconnected.
2. Enrolled nodes can communicate over the private overlay; unregistered nodes are denied.
3. Revoking a node key immediately blocks its access.
4. WAN failover selects only configured and authorized links.
5. Queued tasks synchronize safely after connectivity returns.
6. No paid provider is activated without explicit approval.
7. Attempts to access an unowned network or account are denied and audited.
8. Password recovery works for an IRHCF test account and requires owner authentication.
9. Restore drills recover network configuration and service data.
10. Monitoring distinguishes local network health from external internet availability.

## Delivery sequence
- N1: inventory current Render deployment and identify local/self-hosted runtime needs.
- N2: local-first API, data, and model capability audit.
- N3: secure private overlay proof-of-concept between owner-controlled devices.
- N4: offline queue and synchronization.
- N5: authorized WAN failover and cost/usage dashboard.
- N6: multi-site mesh only after hardware, spectrum, and backhaul feasibility review.
- N7: penetration tests limited to owned lab assets and documented authorization.

## Capability labels
Every feature must be labelled PLANNED, IMPLEMENTED, TESTED, or PRODUCTION-VERIFIED. This document alone does not make any network capability operational.
