# Nkwasibwe IRHCF N-Internet Platform Architecture

Status: architecture and implementation contract; not a claim that a working public Internet network exists.

## Mission

Build an IRHCF-owned, zero-cost-by-default networking software platform that can operate local IRHCF services during upstream outages, coordinate approved peer nodes, conserve scarce upstream data, and use a lawful external backhaul when one is available. No module may claim Internet access unless a real gateway and data path have passed end-to-end probes.

## Physical boundary

Software can implement control planes, routing policy, peer orchestration, cache, DNS policy, monitoring, and device agents. Software cannot manufacture radio frequency hardware, antennas, modems, satellite terminals, power, spectrum rights, or upstream connectivity. A gateway needs a physical interface and a lawful upstream. Satellite connectivity needs a compatible terminal, service authorization, and provider capacity. These are explicit external dependencies and must not be purchased or enabled without owner approval.

## Platform modules

1. **N-Internet Control Plane** — owner-authenticated node enrollment, device identity, revocation, inventory, topology, policy, audit events, and desired-versus-observed state.
2. **Node Agent** — open-source, least-privilege agent for Linux gateways/routers. Reports health, applies signed configuration, and exposes local diagnostics. Android/mobile clients are clients, not assumed routers.
3. **Secure Overlay** — WireGuard first, with explicit peer allowlists, unique keys, address allocation, rotation/revocation, and no public relay by default. A configuration plan is not a live tunnel.
4. **Gateway Manager** — discovers and probes explicitly configured Ethernet/Wi-Fi/cellular/satellite uplinks, records cost/capacity/health supplied by the operator, and selects only authorized routes. No automatic carrier bypass or unauthorized tethering.
5. **Data Plane** — OS routing and firewall integration, NAT only where authorized, IPv4/IPv6 handling, DNS forwarding, MTU/path-MTU checks, and fail-closed policy. Never enable packet forwarding based on an environment flag alone.
6. **Edge Cache** — local content-addressed cache, bounded storage, TTL, integrity checks, quotas, eviction, optional peer replication, and measured hit/miss/bandwidth metrics. Cache misses require an upstream.
7. **Data Saver** — compression only where protocol-safe, metadata minimization, image/media quality adaptation, update batching, deduplication, offline queues, and per-user/device quotas. Never break TLS or intercept private traffic.
8. **Offline IRHCF Services** — local auth/session policy, queued messages, cached app shell, local status, and eventual synchronization with conflict handling. Clearly mark stale data and pending delivery.
9. **DNS and Service Discovery** — controlled resolver, local service names, DNSSEC-aware upstream behavior where supported, split-horizon rules, and protections against DNS rebinding.
10. **Observability and SRE** — signed heartbeats, gateway probes, latency/loss/throughput measurements, resource/disk limits, structured logs, alerts, and incident history.
11. **Security and Governance** — device attestation where available, mTLS or WireGuard identity, encrypted secrets, role-based access, owner approvals for topology/routing changes, abuse controls, privacy-preserving telemetry, and auditable revocation.
12. **Backhaul Adapters** — provider-neutral adapters for fibre, fixed wireless, mobile broadband, and satellite terminals. Each adapter reports capabilities and requires operator configuration; no provider integration is presumed active.

## Network operating modes

- **LOCAL_ONLY**: IRHCF local services and already cached content work; no public Internet is claimed.
- **UPLINK_CONNECTED**: one verified authorized gateway provides upstream access.
- **MESH_DEGRADED**: peers can exchange allowed local traffic, but no upstream path is verified.
- **MULTI_UPLINK**: multiple independently probed authorized gateways; routing policy may fail over or balance.
- **OFFLINE_QUEUEING**: store-and-forward services queue permitted writes until a route returns.
- **EMERGENCY_BLOCKED**: security or policy failure disables forwarding while preserving safe local diagnostics.

## Security invariants

- Default deny for forwarding, peer access, and gateway enrollment.
- Node enrollment secrets are one-time, short-lived, hashed at rest, and never logged.
- Every node has a unique identity and revocable credentials.
- Never expose an unauthenticated open proxy, SOCKS relay, DNS resolver, or public VPN exit.
- Do not route one user's traffic through another user's device without explicit, revocable consent and clear bandwidth/privacy controls.
- Never silently merge or trust devices based only on matching names or IP addresses.
- Configuration flags are not health checks. Report configured, applied, and verified as separate states.
- No production deployment, paid resource, paid provider, hardware order, or billable API without explicit owner approval.

## Delivery sequence and acceptance gates

### Phase A — Offline foundation
- Finish edge-cache unit tests, quota/eviction, metadata validation, and safe initialization.
- Integrate cache behind authenticated, bounded application routes only after route-level tests.
- Add offline status and queued-sync contracts.
- Acceptance: repeatable tests prove cache integrity, expiry, eviction, quota enforcement, no arbitrary URL fetching, and offline local-service behavior.

### Phase B — Node control plane
- Harden node registry and lifecycle: enroll, approve, heartbeat, revoke, rotate credentials, audit.
- Add signed desired-state configuration and idempotent agent registration.
- Acceptance: revoked node is rejected; replayed/expired enrollment tokens fail; owner-only actions are audited.

### Phase C — One real gateway
- Build Linux gateway agent with explicit install/uninstall, health probes, firewall preview, and dry-run mode.
- Start with a lab gateway and one authorized uplink; WireGuard peer configuration remains disabled until keys and endpoint are operator-provided.
- Acceptance: end-to-end traffic test, DNS resolution, MTU, reconnect, revocation, and firewall leak tests on real hardware.

### Phase D — Mesh and distributed cache
- Add peer discovery through the control plane, explicit allowlists, encrypted peer transport, replication, consistency and quota rules.
- Acceptance: at least two independently operated nodes exchange only permitted traffic; partitions and node revocation are tested.

### Phase E — Multi-uplink and satellite adapters
- Implement provider-neutral health/capability interfaces, then adapters only for documented compatible hardware/providers.
- Acceptance: real backhaul availability, route failover, cost accounting, lawful service authorization, and sustained soak test. Satellite is not considered integrated until tested against an actual terminal and service.

### Phase F — Operations and resilience
- Independent always-on gateway/worker hosting, backup/restore, monitoring, capacity planning, incident response, and disaster recovery.
- Acceptance: restart recovery, power/network interruption, disk-full behavior, credential compromise drills, and documented recovery objectives.

## Zero-cost policy

Development uses existing repository tools, local test fixtures, open-source software, and existing free-tier capacity only. Do not create paid infrastructure or consume paid APIs. Free-tier hosting may sleep, impose bandwidth/CPU/storage limits, or be unsuitable as a permanent network gateway; do not claim 24/7 availability until independently measured. Hardware and satellite service are outside the zero-cost software assumption and require separate explicit approval.

## Current implementation status

- Existing node registry and status route provide an owner-controlled control-plane foundation.
- The edge-cache module stores local content-addressed objects only; it is not yet connected to an HTTP data path or replicated across peers.
- The new gateway policy module selects a candidate only from owner-approved, enabled gateways with fresh successful probes. Paid backhaul is excluded unless both the policy flag and explicit owner confirmation are present.
- Gateway selection is policy evaluation only: `forwardingMayBeEnabled` remains false. It does not configure OS routes, NAT, firewall rules, WireGuard, or satellite access.
- WireGuard, mesh transport, gateway routing, satellite backhaul, and continuous independent operation remain unverified/not implemented. The API must continue to report those states honestly.

## Definition of done

N-Internet is not complete when code merely exists. Each module needs automated tests, threat-model review, documented configuration, telemetry, rollback, and an acceptance test on the intended operating system/device. Public Internet connectivity is complete only after real traffic traverses an authorized gateway and independent probes confirm it.


## Linux node-agent service deployment (health-only)

The repository now includes a minimal service entrypoint at `backend/scripts/n-internet-node-agent.js` and a hardened systemd unit template at `deploy/systemd/nkwasibwe-n-internet-node-agent.service`. This is a health-reporting client only. It has no Linux network-administration capabilities and does not change routes, firewall rules, NAT, DNS, or tunnels.

Before an operator installs it on a lab gateway:

1. Install a supported Node.js 20 runtime and deploy a reviewed copy of this repository under `/opt/nkwasibwe-irhcf`.
2. Create a dedicated unprivileged `n-internet` system user/group. Do not add it to privileged network groups.
3. Create `/etc/nkwasibwe/n-internet-node-agent.env` owned by root and readable only by root and the service group (for example mode `0640`). Set `N_INTERNET_CONTROL_URL`, `N_INTERNET_NODE_ID`, and `N_INTERNET_NODE_TOKEN`; never commit this file or paste its token into logs/issues.
4. Review the unit paths and Node executable for the target host, then install the unit and enable it through the host's normal systemd administration process.
5. Verify service state and control-plane heartbeat. A heartbeat proves only control-plane reachability, not an Internet gateway or user traffic path.

The agent sends an immediate heartbeat, then repeats at the configured interval (10 seconds to 5 minutes; default 30 seconds). It stops scheduling on SIGTERM/SIGINT and aborts an in-flight request where supported. The systemd unit restarts the process after an unexpected exit. No service installation or host mutation is performed by CI or by this repository change.

This template has not been validated on physical gateway hardware. A production installation still requires host-specific review, package integrity checks, secret provisioning, and acceptance tests. Do not grant `CAP_NET_ADMIN`, root, or forwarding permissions to this health-only agent.


## Node credential revocation and fail-closed behavior

- Enrollment tokens are random one-time credentials; only their SHA-256 hashes are stored. Enrollment consumes the token inside a database transaction and locks the token row to prevent reuse.
- Enrolled nodes remain `pending` until the verified owner explicitly approves them. Approval creates a fresh random node credential; only its hash is persisted.
- Every heartbeat is accepted only for an active node whose node ID and credential hash both match. Pending, revoked, unknown, or incorrectly credentialed nodes receive an authentication rejection.
- Revocation changes the durable node state to `revoked`, clears its stored credential hash, and writes an owner-attributed audit event in the same transaction. A previously issued token can no longer authenticate after that transaction commits.
- The Node Agent treats HTTP 401/403 from the heartbeat endpoint as terminal `revoked_or_unauthorized`: it stops scheduling heartbeats and cannot restart in that process. A network timeout or server error is instead `offline_or_unverified`; it never means the node was revoked or online.
- Owner-only node inventory and lifecycle events are scoped to the configured verified owner. One-time secrets must be provisioned directly into the node's root-controlled environment file and must never be added to source control or audit details.
- This revocation flow disables control-plane heartbeat authentication. It is not yet proof of immediate cryptographic peer removal from a running WireGuard interface, because this project does not apply WireGuard configuration or manage packet forwarding. Any future overlay data-plane implementation must separately verify peer revocation, key rotation, route removal, and firewall state before claiming enforcement.


## Offline queue engine (local durable foundation)

The new `backend/core/n-internet-offline-queue.js` module provides a local filesystem-backed queue for application operations that are explicitly safe to defer. It is not yet wired into chat, payments, identity, or other application routes.

- Queue records are stored under an absolute operator-selected directory with private directory/file modes, bounded payload sizes, validated operation types, and opaque random IDs.
- Every operation requires a caller-supplied idempotency key. Reusing a key with different content is rejected. Completed records retain a small tombstone so a later replay cannot silently create the same operation again.
- Workers claim due items with a time-limited lease, acknowledge successful work, and retry transient failures with bounded exponential backoff. Expired leases can be reclaimed after a worker crash.
- Exhausted items move to a dead-letter state. Version conflicts move to a separate conflict state and require an explicit retry or discard decision; the engine never automatically overwrites newer server data.
- The queue is a local single-process/single-worker foundation. Atomic file replacement protects individual record writes, but this first version does not provide a cross-process claim lock or multi-host coordination. Deployments must run one queue worker per directory until a transactional shared-store adapter is implemented and concurrency-tested.
- Completed and dead-letter records require a future retention/compaction policy; do not assume unlimited disk capacity. Queue payloads must not contain passwords, raw access tokens, payment secrets, or other credentials.
- A queued record is not proof of delivery. The application must surface pending, conflict, dead-letter, and completed states, and the server must independently enforce idempotency when operations are applied.

Acceptance still requires CI on the current branch head, concurrency/chaos tests, filesystem permission checks on target Linux hosts, integration with specific offline-safe routes, and end-to-end reconnect tests. Financial transfers, payment capture, authentication changes, and other high-risk operations must not be replayed from this generic queue without domain-specific authorization, server-side idempotency, and reconciliation.


## Data Saver policy and cache quota planner

The new `backend/core/n-internet-data-saver.js` module is a conservative policy evaluator, not a traffic proxy or packet modifier.

- Optimization candidates require both explicit user opt-in and owner enablement. A depleted byte budget blocks the candidate.
- TLS-opaque, encrypted, unknown-encoding, and already-compressed content is left unchanged. The module never decrypts, intercepts, or rewrites private traffic.
- It can recommend an application-boundary text-compression candidate, an explicitly supported lower-media-quality option, batching only for idempotent operations, or deduplication only after content-digest verification.
- It reports zero estimated savings until an integration measures actual before/after wire bytes. A policy recommendation is not evidence of bandwidth savings.

The new `backend/core/n-internet-cache-quota.js` module is a pure deterministic eviction planner.

- It selects expired objects first, then least-recently-used objects, with a stable hash tie-break.
- Pinned, in-use, and caller-protected objects are never selected. If protected objects prevent quota recovery, the planner reports the unreclaimable byte count rather than deleting protected content.
- It validates SHA-256 identifiers, duplicate entries, timestamps, and byte counts.
- It does not delete files itself. A future cache integration must revalidate metadata and remove objects only through the cache's safe hash-based API; quota metadata must be derived from trusted on-disk records.
- These modules are policy foundations only. They are not yet connected to HTTP routes, media encoders, request batching, or the edge-cache storage lifecycle. Real savings and safe eviction need integration tests and measured traffic results.


### Cache storage quota enforcement integration

The edge-cache API now exposes `listEntries()`, `setPinned(hash, boolean)`, and `enforceQuota({ maxBytes, protectedHashes })`.

- Inventory is built from metadata files whose hashes, size fields, timestamps, and matching blob file sizes validate. Corrupt or incomplete entries are omitted from the quota inventory; normal cache reads still perform full SHA-256 integrity verification.
- `setPinned` explicitly protects or unprotects a known object. Pinned objects are excluded from the eviction plan.
- `enforceQuota` applies the pure planner's expired-first/LRU selection and removes only validated content-addressed hashes through the cache's own removal method. It reports before/after bytes, removed hashes, quota status, and unreclaimable bytes.
- Cache reads update last-access metadata using an atomic metadata-file replacement, allowing the LRU planner to use recorded access time.
- The integration is currently a single-process local filesystem implementation. It does not provide cross-process locking, distributed leases, automatic background scheduling, or a production disk reservation. Operators must call quota enforcement from a controlled maintenance path and monitor actual filesystem free space.
- Pinning is a cache policy flag, not an authorization boundary. Only trusted application code should expose pin/unpin controls. A future implementation must add an explicit in-use lease if cache objects are streamed directly from disk while eviction can run concurrently.
- Quota accounting covers valid indexed blob objects, not temporary files, filesystem metadata, logs, or unrelated files under the storage root. Leave operational disk headroom and do not set the cache quota equal to the entire filesystem capacity.


### Non-destructive cache health inspection

The edge-cache API now exposes `checkHealth()` as a read-only integrity inventory.

- It verifies metadata shape, blob presence, recorded byte length, and SHA-256 content digest. It separately reports expired objects, corrupt metadata, missing blobs, size/hash mismatches, orphan blobs, and leftover temporary files.
- The report includes verified object/byte totals and an explicit `destructiveRepairsPerformed: 0` field. Health inspection never deletes, rewrites, or repairs files; operators can review evidence before scheduling a separate controlled repair.
- Health inspection is serialized with this cache instance's mutations to avoid reporting a transient state during in-process writes or quota eviction. It still has no cross-process lock, so multiple processes must not share the same directory.
- A healthy report is only a local filesystem integrity result. It does not prove disk durability, hardware health, upstream connectivity, cache freshness, or internet availability.


### Measured application-boundary text compression

The Data Saver foundation now includes `compressNInternetTextPayload()`, a bounded gzip implementation for content handled by an application that owns the plaintext.

- Both the user's explicit opt-in and the operator's enablement are mandatory. It accepts only allowlisted text media types with identity/no existing content encoding.
- Encrypted, TLS-opaque, unknown-encoding, already-compressed, undersized, over-limit, and over-budget payloads are returned unchanged.
- Compression uses a bounded input size and returns the compressed bytes only when the measured result saves at least the configured minimum. The response reports actual input/output/savings bytes; it does not infer savings from a policy recommendation.
- The helper requires an explicit `Accept-Encoding` value that permits gzip (including q-value handling) before compressing. The caller must set the HTTP `Content-Encoding: gzip` header only when `applied` is true, and must preserve correct content length and cache variation.
- This helper is not yet wired into public API routes or static asset delivery. It must not be used as a TLS interception proxy or to compress arbitrary third-party traffic.


## Authenticated node sync and conflict-safe recovery foundation

The new `backend/core/n-internet-sync-protocol.js` module defines an application-layer authenticated envelope for future owner-approved node synchronization.

- Each envelope binds a sender, intended recipient, operation type, issue/expiry times, random nonce, payload digest, and HMAC-SHA-256 signature. Verification checks identity, time window, size, payload integrity, and signature using a per-node secret of at least 32 bytes.
- The bounded in-memory replay guard rejects repeated nonces and fails closed when its capacity is full. It is process-local and is not a durable or distributed replay database.
- HMAC authenticates and detects tampering; it does not encrypt payloads. Confidential data must use an independently verified encrypted transport such as correctly configured TLS or a future authenticated tunnel. Never send secrets in queue payloads.
- `resolveNInternetSyncConflict()` applies a local update only when the server version still equals the caller's base version, treats identical content as a duplicate, and otherwise holds the operation for explicit resolution. It never silently overwrites newer server data.

The new `backend/core/n-internet-sync-worker.js` provides a bounded polling worker that processes only explicitly registered operation handlers. It catches transient handler and queue errors, delegates exponential retry and dead-letter policy to the durable queue, and places version conflicts in the explicit conflict state. Unsupported operation types are retried/held rather than executed by a fallback handler.

This worker is a reusable engine, not an active production daemon yet. It must be started by a trusted host process and supplied with narrowly scoped, idempotent handlers. It is not wired to user-facing routes or launched automatically by the Render web service. A single-process local queue and its worker must not be shared by multiple hosts. Production activation requires a persistent queue directory, process supervision, server-side idempotency, authenticated transport/key provisioning, and end-to-end reconnect tests.

### Automatic recovery boundaries

- Temporary upstream failures are retried with bounded exponential backoff; a crashed worker's expired leases can be reclaimed.
- Queue/storage unavailability is reported and the worker continues polling on its next interval; this cannot recover a failed disk, lost power, stopped host, or unavailable upstream.
- Conflicts and unrecognized operations are held; they are not automatically overwritten or passed to arbitrary code.
- No payment, transfer, identity, authentication, or other high-risk operation is eligible for generic offline replay.
- No claim of continuous internet or 24/7 availability is valid without tested physical connectivity, power, durable storage, host supervision, and a real upstream.

The protocol and worker tests are added to the backend Node test suite. The current branch head still requires exact-head CI and end-to-end integration validation before merge or deployment.


### Queue lease recovery and local concurrency guard

- Queue mutations and claims are serialized through one in-process promise chain. Concurrent claims in the same Node.js process therefore cannot lease the same pending item twice.
- A worker may reclaim an item whose previous lease expired. This is at-least-once delivery: a previous handler may have completed its remote side effect just before the worker crashed or lost its acknowledgement. Every approved handler must pass the stable idempotency key to a server-side idempotency boundary before any side effect.
- A stale acknowledgement after lease expiry is rejected. Expired-lease reclaim does not prove that the previous attempt did not execute.
- The local serialization guard does not coordinate multiple Node.js processes, containers, or hosts. A shared transactional queue adapter and concurrency tests are required before horizontal scaling.
- The sync worker now exposes the runtime-state interface expected by the existing in-process WorkerSupervisor. It remains a reusable module and is not automatically registered in production because no approved application sync handlers or durable production queue storage have yet been configured.


### Durable PostgreSQL queue and lease fencing

The new `backend/core/n-internet-postgres-queue.js` adapter provides a PostgreSQL-backed alternative to the local filesystem queue, using the existing application database pool (no additional hosted service is required).

- Queue claims run inside a database transaction and use `FOR UPDATE SKIP LOCKED`, so multiple processes can safely claim different items.
- A unique `(owner_id,idempotency_key)` constraint prevents duplicate enqueue records. Reuse with different type or payload digest is rejected.
- Every claim receives a fresh random lease token. Acknowledge, retry, and conflict transitions require the current token and an unexpired lease. A stale worker cannot mutate a lease reclaimed by another worker.
- Expired leases are reclaimed with a new token and count toward bounded retry attempts; repeated worker crashes eventually dead-letter the item.
- Completed and discarded records remain as tombstones so the idempotency key cannot be silently reused.
- The adapter is implemented and unit-tested with a deterministic PostgreSQL pool mock. A real PostgreSQL migration/concurrency integration test is still required against the configured production database before enabling it.
- The adapter is not yet selected by the production server and no N-Internet sync worker is registered in the production supervisor. This is deliberate until operation handlers, node authorization, durable storage validation, and end-to-end idempotency are in place.


## High-performance and 6G-readiness strategy

The performance policy in `backend/core/n-internet-performance-policy.js` ranks only fresh, measured, owner-approved and cost-authorized uplinks. It supports latency-first, balanced, throughput-first and data-saver profiles using measured RTT, jitter, packet loss, downlink and uplink capacity. Stale or invalid samples fail closed. Paid cellular or satellite links remain excluded unless both policy permission and explicit owner confirmation are present.

The policy exposes the sum of measured eligible link capacities as a planning metric only. It is not actual application throughput and must never be presented as a speed test result. The module does not change routes, aggregate traffic, configure MPTCP/QUIC multipath, or enable forwarding. Those require separately reviewed data-plane implementations and end-to-end tests.

Performance engineering acceptance gates:
- Run repeatable throughput, latency, jitter, loss, DNS, MTU and reconnect tests from each supported gateway and client class.
- Use active/passive probes with freshness limits and distinguish probe RTT from application latency.
- Select routes by the workload profile while accounting for packet loss, jitter, capacity, congestion and explicitly authorized cost.
- Add congestion-aware pacing, queue management (AQM), fair queuing, and per-user/device rate limits at the actual gateway data plane; never claim a policy-only module implements these.
- Consider Wi-Fi 6/6E/7, 5G standalone/non-standalone and fibre backhaul where locally available and compatible. Real capability depends on modem/router radio bands, antenna design, spectrum, signal quality, provider plan, backhaul, and device support.
- Keep a standards-neutral capability interface so future 6G-compatible hardware can be integrated after standards, spectrum, equipment and commercial networks are actually available. Software cannot upgrade a 4G/5G radio into 6G.
- Do not promise a 6G-equivalent speed or fixed Mbps target. Report observed performance from real measurements and expose confidence, sample age and test conditions.

The practical near-term target is to maximize the real capacity of the fastest lawful available uplink, reduce latency and loss, and avoid wasting data. It is not to label a network “6G” without real 6G access hardware and service.


The dedicated backend Node CI workflow includes the offline filesystem queue, PostgreSQL queue adapter, authenticated sync protocol, sync worker, and measured-link performance policy tests. The suite verifies stale/expired lease rejection and malformed/duplicate link sample rejection; CI must pass on the exact final branch head before merge.
