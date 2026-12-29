# N-Internet: Universal Network & Technology Intelligence Foundation

## Status and non-negotiable truth
N-Internet is the network and knowledge-infrastructure programme inside Nkwasibwe IRHCF. This document defines the architecture and delivery gates; it is not a claim that a global independent carrier network already exists.

Software cannot provide worldwide connectivity when a device has no physical path to any node. Connectivity outside local coverage requires a powered reachable peer, licensed radio infrastructure, fibre, satellite, or another backhaul provider. The first release therefore provides an offline-first private network and secure overlay where nodes can reach each other, with optional upstream Internet gateways. It must never misrepresent upstream-dependent access as independent Internet.

No product can contain every future invention before it exists. The programme must instead continuously discover, classify, evaluate, and safely integrate relevant technologies, recording coverage gaps and evidence.

## Product goals
1. Continue scheduled research, maintenance, tests, and approved builds when the owner's phone is off.
2. Keep core private services available on a local network during upstream outages.
3. Connect enrolled remote nodes through authenticated encrypted tunnels when a physical uplink exists.
4. Cache and synchronize useful content to reduce latency, bandwidth, and outage impact.
5. Maintain an extensible catalogue of technology domains, capabilities, standards, products, research, and emerging inventions.
6. Build and deploy improvements only through reproducible tests, security checks, budget gates, and auditable approvals.

## Architecture

### Control plane
- Node registry: stable node IDs, ownership, capabilities, software version, last heartbeat, and revocation state.
- Identity and policy: short-lived enrollment tokens, device keys, role-based access, per-service ACLs, key rotation, and revocation.
- Desired-state controller: signed configuration versions, rollout rings, health checks, rollback, and drift detection.
- Scheduler: durable jobs for research, indexing, maintenance, builds, and reports. Jobs must be idempotent, retry-bounded, and observable.
- Technology intelligence catalogue: taxonomy, source provenance, discovery time, evidence level, maturity, compatibility, risk, and integration status.

### Data plane
- Initial transport: LAN-first connectivity plus WireGuard overlay between enrolled nodes. IPv4/IPv6 support is required where host networks permit it.
- Later transports: QUIC-based application transport and supported mesh links. Wi-Fi Direct, 802.11s, Bluetooth, and routing protocols require device/driver validation; do not promise universal Android mesh support.
- Gateway: explicit optional bridge to public Internet. Never expose an unauthenticated open proxy or open relay.
- DNS/service discovery: private namespace, authenticated service records, local resolver/cache, and clear split-DNS policy.
- Edge cache: content-addressed objects, bounded TTL, integrity hashes/signatures, eviction policy, and offline availability metadata.
- Sync: conflict-aware replication for messages, files, task state, and knowledge records.

### Offline-first services
- Local portal and service discovery.
- Local messaging, file exchange, task queue, documentation, and cached knowledge.
- Local AI only when a model is installed and hardware capacity is measured; report unavailable models honestly.
- Queue upstream-dependent work and resume when a gateway returns.

### Internet and technology intelligence
- Multi-source crawler with robots.txt/terms compliance, rate limits, provenance, deduplication, and source trust scoring.
- Search index and knowledge graph with versioned records and citations.
- Specialist research agents submit structured proposals; reviewer agents check novelty, evidence, security, licensing, cost, and feasibility.
- Builder agents create isolated candidate changes; CI runs tests and security scans.
- Deployment controller uses staged rollout, health verification, rollback, and owner approval for risky or production-impacting changes.

## Current node registry milestone

The backend includes an owner-controlled node enrollment registry: one-time enrollment tokens are stored as SHA-256 hashes, a joining node submits only its WireGuard public key and an allowlisted capability list, and new nodes enter `pending` until the owner explicitly approves them. The owner can revoke pending or active nodes. State changes are persisted and audit events are recorded. The owner dashboard exposes a bounded recent audit history for token issuance, enrollment, approval and revocation. After approval, `POST /api/n-internet/nodes/:nodeId/heartbeat` accepts the node-specific bearer token and updates `last_seen_at`; the token hash is stored and revocation clears it. The private WireGuard key is never requested or stored. When a node is approved, the owner receives a one-time node heartbeat credential; only its SHA-256 hash is stored. The node can use that credential to update its last-seen timestamp, and revocation invalidates it. The owner dashboard classifies heartbeats as recent, stale or never seen; these labels describe API reachability only, not tunnel health.

A portable Node.js heartbeat agent is provided for an approved Linux/Termux device. It uses the node-specific bearer credential, sends bounded HTTPS heartbeats, prevents overlapping requests, applies capped retry backoff, and handles shutdown signals. It never runs shell commands or changes network interfaces. Set `N_INTERNET_NODE_ID` and `N_INTERNET_NODE_TOKEN` in the device environment, then run `npm run n-internet:agent`; enter the token through a hidden prompt or a protected environment store rather than putting it in shell history. The default API origin is the IRHCF Render backend and custom origins are rejected unless explicitly allowed by the embedding configuration.

The owner-only `GET /api/n-internet/wireguard/plan` endpoint can produce a peer configuration preview when `N_INTERNET_WIREGUARD_CIDR`, `N_INTERNET_WIREGUARD_SERVER_PUBLIC_KEY`, and `N_INTERNET_WIREGUARD_ENDPOINT` are valid and every active node has a unique assigned overlay address and valid public key. Client templates contain only a local private-key placeholder; server templates never contain the gateway private key. `AllowedIPs` is limited to the configured private overlay CIDR, and no default Internet route is added. The preview reports `configurationApplied=false` and `networkForwardingActive=false`.

The owner can optionally set `N_INTERNET_WIREGUARD_CIDR` to an unused RFC1918 IPv4 subnet (`/16` through `/29`) and assign a persistent overlay address to an approved node. The allocator reserves the network address, `.1` gateway address and broadcast address, serializes allocations per owner, and enforces uniqueness in PostgreSQL. Address assignment is a planning step only; it does not write WireGuard configuration or modify routes.

This registry does not yet generate peer configurations, install WireGuard, exchange traffic, or enable routing. A successful heartbeat proves only that the node can reach the IRHCF API using its node credential; it does not prove WireGuard tunnel reachability, peer-to-peer traffic, mesh operation, or upstream Internet access. Node enrollment and approval are not evidence that a tunnel or mesh is live. `networkForwardingActive` remains false.

## Phone-off operation
The phone is a client, not the host. Persistent execution must run on an always-on worker or independently managed node with durable storage and scheduler. A phone-off test must demonstrate:
1. A scheduled research task is created and claimed without a phone session.
2. Results and provenance are persisted.
3. A review task is dispatched and completed.
4. A safe candidate build is tested in an isolated runner.
5. A report is stored and visible when the phone reconnects.

Render Free web services can host a control/API surface but may sleep and are not a dependable always-on network data plane or background worker. Never claim phone-off continuity until an always-on execution host and durable state have been verified. Keep the initial deployment within the zero-cost policy; paid resources require explicit approval.

## Security and governance
- Encrypt node-to-node traffic; authenticate every node and service.
- Do not store private keys in Git, logs, client bundles, or plaintext database fields.
- Apply least privilege, signed artefacts, dependency scanning, secret scanning, audit logs, backups, and tested restore procedures.
- Sandbox untrusted builds with network egress denied by default, resource/time limits, and disposable workspaces.
- No autonomous production deploy, billing change, destructive action, public network exposure, or privileged device control without explicit policy and approval.
- Respect local spectrum, telecom, privacy, copyright, and cybersecurity requirements before operating public infrastructure.

## Current configuration diagnostics

The authenticated N-Internet status endpoint performs syntax-only validation of configured gateway URLs, private DNS resolver addresses/hostnames, and cache directory paths. It reports `invalid_configuration`, `configured_unverified`, or `not_configured` without echoing the configured values. A syntactically valid setting is not a live connectivity test and never enables network forwarding. WireGuard, QUIC, mesh, gateway, DNS, cache, and phone-off operation remain unverified until independently tested on real nodes.

## Delivery phases and exit criteria

### Phase 0 — Inventory and evidence
Map existing services, workers, queues, databases, auth, CI, sandbox, and deployment controls. Produce a gap report. No duplicate infrastructure until the current system is understood.

### Phase 1 — Private N-Internet MVP
Implement node registry, enrollment/revocation, WireGuard peer configuration, private DNS, LAN service discovery, health/metrics, and a documented gateway bridge. Test two independent nodes and revocation.

### Phase 2 — Offline-first edge
Add content-addressed cache, local portal, durable sync queue, offline messaging/file transfer, and upstream reconnection tests.

### Phase 3 — Durable autonomous operations
Deploy a continuously running worker and durable queue/store on a verified host. Prove phone-off research, review, test, reporting, retry, and recovery. If zero-cost hosting cannot guarantee uptime, mark the limitation and offer a local always-on node design rather than silently adding cost.

### Phase 4 — Technology intelligence and factory
Maintain a broad, versioned technology taxonomy; schedule multi-source discovery; rank gaps; route proposals to specialist reviewers; build isolated candidates; publish evidence-backed reports.

### Phase 5 — Distributed edge and mesh
Add supported router/PC/mobile nodes, peer discovery, routing, cache replication, and adaptive path selection. Benchmark only on real hardware and licensed spectrum.

### Phase 6 — Physical infrastructure partnerships
Evaluate fibre, data-centre, wireless, satellite, and carrier partnerships. Obtain required authorizations before public ISP-like service. Expand geography only after capacity, resilience, and compliance tests.

## Required metrics
- Node availability and last-seen age.
- p50/p95/p99 latency, throughput, jitter, and packet loss.
- Cache hit ratio, upstream bytes saved, and stale-content rate.
- Route convergence and failover recovery time.
- Queue age, task success/retry/dead-letter rates.
- Research source diversity, evidence quality, duplicate rate, and review turnaround.
- Build pass rate, vulnerability severity, rollback success, and deployment lead time.
- Cost per task and monthly spend; enforce a hard zero-cost gate until explicitly changed.

## Definition of done
A phase is complete only when code is merged, automated tests pass, deployment is live where applicable, real end-to-end evidence is captured, security and cost gates pass, and rollback is demonstrated. A health endpoint alone is not proof that network forwarding, autonomous execution, or global connectivity works.
