# HAND OF GOD Network and Universal Control Model

## Product objective

HAND OF GOD should provide one owner-controlled control plane for as many digital and physical systems as can be integrated lawfully and technically. "Universal" means broad interoperability and a consistent operator experience; it does not mean silently defeating another operator's security controls or obtaining authority that the owner has not granted.

## Authority model

Every target must be classified before an action:

1. **Owned and enrolled** — the owner controls the asset and has enrolled it using a documented pairing flow, local agent, administrator credential, or provider API.
2. **Delegated** — a third party has explicitly granted a scoped role or API permission.
3. **Public/read-only** — only information and actions explicitly exposed to the public are available.
4. **Unavailable / unauthorized** — no control action is attempted. HAND OF GOD explains what authorization or integration is required.

A request to "do anything" is translated into a capability plan. The planner checks the asset registry, permission scope, safety policy, action impact, and rollback path before execution. Missing access is reported as a blocker, never treated as permission to bypass authentication, MFA, encryption, payment, or access controls.

## HAND OF GOD private network (VPN)

The first independent-network milestone is a self-hosted private overlay, not a claim that the project owns the global Internet.

### Recommended open architecture

- **WireGuard** provides encrypted point-to-point tunnels between enrolled devices and gateways.
- **Headscale** may provide a self-hosted coordination/control server for compatible clients where its current compatibility and maintenance status are verified. A direct WireGuard configuration remains the fallback.
- **IRHCF Network Controller** owns device enrollment, identity binding, key lifecycle, peer inventory, ACL policy, route advertisement, health checks, and audit events.
- **Gateway nodes** run on owner-controlled computers, phones where supported, or servers. A gateway can connect a trusted LAN/site to the private overlay.
- **DNS** uses an owner-managed resolver for private service names, with explicit split-DNS rules.
- **Exit nodes** are opt-in. Users must see when Internet traffic is routed through a gateway, what logs are retained, and which gateway operator is responsible.
- **Site-to-site links** connect only networks whose administrators have approved the tunnel and routes.
- **Offline operation** queues permitted tasks locally and synchronizes when a trusted link returns.

### Network modes

- Device-to-device secure access.
- Remote access to the user's own home/office lab.
- Site-to-site connectivity between enrolled locations.
- Split tunnel for selected IRHCF services.
- Full tunnel through an explicitly selected, trusted exit gateway.
- Local-only mode when all external connectivity is unavailable.

### Security requirements

- Unique device identity and explicit owner enrollment.
- Short-lived enrollment tokens; no reusable shared bootstrap secret.
- WireGuard private keys generated and stored on the endpoint; never committed to Git.
- ACLs default-deny and grant only required routes/services.
- MFA/passkey protection for the controller's administrative console.
- Key rotation, device revocation, and lost-device recovery.
- Signed configuration updates, versioning, and rollback.
- Rate limits, anomaly alerts, connection audit, and privacy-conscious log retention.
- No public admin ports; management access only over the private control network or a documented break-glass path.
- DNS and routing changes require a preview and explicit approval when they can disconnect users or expose private networks.

## Universal system integration

Adapters should support, in order of practical availability:

1. Official provider APIs with OAuth or scoped service credentials.
2. Local agents installed by an authorized administrator.
3. Standard protocols such as SSH, HTTPS, MQTT, ONVIF, and documented management interfaces, only on enrolled assets.
4. User-approved browser automation for permitted workflows.
5. Manual guided setup when no supported integration exists.

Each adapter declares its capabilities, required scopes, data access, supported operations, risk level, rate limits, and rollback support. A capability being technically discoverable does not itself authorize its use.

## Protection and control

HAND OF GOD may administer or replace security settings on assets the owner controls, after verifying ownership/administrative authority and explaining the impact. It must not disable protections on third-party systems, defeat access controls, steal credentials, evade payment, or take over accounts. For a user's own locked-out asset, use official recovery, documented break-glass credentials, or a previously configured recovery channel.

## Global reach and honest limits

A private VPN can connect enrolled nodes across countries only where each node has a working path to another node or an authorized relay/backhaul. It cannot create radio coverage, fiber, cellular service, satellite capacity, or Internet transit from nothing. The project can operate locally without Internet, but global connectivity requires reachable gateways and authorized connectivity providers. No paid provider, hosting, bandwidth, or satellite service may be enabled without explicit budget approval.

## Delivery phases and acceptance tests

### Phase 1 — design and inventory
- Define controller API, device identity, enrollment and revocation lifecycle.
- Document supported client platforms and gateway deployment targets.
- Confirm that secrets are kept outside source control.

### Phase 2 — minimal VPN prototype
- Deploy a test controller and two owner-controlled nodes.
- Establish an encrypted WireGuard tunnel.
- Verify peer reachability, DNS, route restrictions, reconnect behavior, and revocation.
- Test split tunnel and opt-in exit node separately.
- Confirm that a revoked node cannot reconnect with its old key.

### Phase 3 — IRHCF integration
- Add Network workspace showing enrolled devices, tunnel state, routes, last-seen time, and security alerts.
- Add safe actions: enroll, pause, revoke, rotate key, approve route, and run connectivity diagnostics.
- Require confirmation for route, DNS, firewall, and exit-node changes.

### Phase 4 — adapter expansion
- Integrate owner-approved systems incrementally.
- Run permission tests and negative tests proving unauthorized targets are rejected.
- Add monitoring, recovery, and rollback before expanding automation.

## Status vocabulary

- **PLANNED** — documented only.
- **IMPLEMENTED** — code exists.
- **TESTED** — automated or manual tests passed in a stated environment.
- **PRODUCTION-VERIFIED** — deployed and independently checked in production.

This document is an architecture specification. It does not claim that a VPN, controller, gateway, or global network has already been deployed.
