# N Rendering Power — Native PaaS Architecture

## Product decision

N Rendering Power (N-RP) is the NKWASIBWE-owned application platform and service runtime. It is not merely a dashboard or API client for Render.com. IRHCF must be able to deploy and operate its own workloads through N-RP without requiring a Render.com account or Render API key.

The existing Render.com connector remains an optional, separately labelled migration/compatibility adapter. It must never be represented as the native N-RP compute, storage, networking, or deployment engine.

## Product objective

Build a self-owned platform with capability coverage comparable in breadth to a modern application PaaS: source-connected builds, container builds, deploys, web services, private services, static sites, background workers, scheduled jobs, managed data services, persistent/object storage, domains/TLS, secrets/configuration, logs, metrics, health checks, rollbacks, scaling, environments, projects, audit, and APIs.

Comparable capability coverage is a roadmap and acceptance target, not a claim of exact implementation parity with Render or any other provider. Each capability must report planned, implemented, configured, verified, or production_ready separately.

## Architecture

### 1. Control plane
- Native N-RP API and authenticated owner/team dashboard.
- Tenants, projects, environments, services, deployments, resource quotas, service specifications, approvals and audit events.
- Declarative service model and versioned deployment specification. Per-service and transactional owner-aggregate ceilings are enforced for service count, instances, CPU, memory and disk; quota accounting is a hard safety limit, not billing or usage metering.
- Reconciliation controller: desired state versus observed state, idempotent operations, retries, cancellation and drift reporting.
- Provider/driver interfaces so compute, ingress, storage, database, metrics and build backends can be replaced without coupling product APIs to one host.
- Render.com remains an optional adapter under providers/render; it is not the native provider.

### 2. Build plane
- Git repository and source archive inputs; webhook/polling integration; immutable source revision capture. Repository URL validation rejects credentials, query strings, local/private IPs, loopback, metadata endpoints, internal/local DNS suffixes and non-HTTPS ports. A reusable DNS-pinned HTTPS source policy now resolves every A/AAAA answer, rejects any private, special-purpose, documentation, transition or reserved address, and provides a hostname-bound Node HTTPS lookup callback that reuses only the validated addresses. The build worker now resolves and pins a repository target before calling the builder, removes the raw repository URL from the service-spec object, and passes a deeply frozen source target plus pinned lookup callback. Redirects are repinned through a callback capped at three hops. The future isolated checkout provider must wire each callback into its TLS agent, preserve TLS certificate/SNI checks and disable automatic redirects; this is still not a Git clone/archive fetcher.
- Reproducible build jobs, buildpacks and OCI/Dockerfile builds; dependency/build cache with explicit quotas.
- Build logs, provenance, SBOM, image digest, test and vulnerability results.
- Build provenance is accepted only after Ed25519 verification against a pinned public key, bound to the exact build ID, source revision, builder identity, OCI digest/reference and SBOM digest. Missing verifier configuration, expired attestations, changed artifacts or signature mismatch fail closed. Configure `N_RP_BUILD_PROVENANCE_PUBLIC_KEY` and `N_RP_BUILD_PROVENANCE_KEY_ID`; do not reuse the builder-isolation signing key. The signing private key must remain exclusively inside the isolated builder and must never be sent to the API/control plane, logs, CI artifacts or repository. The current verifier accepts one active key ID at a time. Rotation therefore requires a coordinated public-key update; retain historical public keys in a separately controlled archive if later independent re-verification of old attestations is required.
- Isolated ephemeral builders. Untrusted project code must never execute in the IRHCF API/control-plane process or on the production host. Admission profiles are limited to microVM, gVisor or Kata Containers; ordinary rootless containers alone are not accepted as a sufficient isolation boundary.
- Strict CPU, memory, disk, time, concurrency and network-egress limits; cancellation and cleanup.
- No build execution until an isolated runner is configured and its isolation is independently verified. The supervised native build worker is active by default in execution-gated mode: it checks readiness but does not claim queue items while execution is disabled. Once separately approved and enabled, it uses the durable lease/heartbeat contract, passes deeply immutable service/source snapshots and DNS-pinned HTTPS lookup callbacks to the isolated builder, and accepts only signed artifacts. Its bounded controls are configurable through `N_RP_BUILD_WORKER_ENABLED`, `N_RP_BUILD_WORKER_POLL_INTERVAL_MS`, `N_RP_BUILD_WORKER_LEASE_TTL_MS`, `N_RP_BUILD_WORKER_HEARTBEAT_MS` and `N_RP_BUILD_MAX_DURATION_MS`; the defaults do not enable execution.

### 3. Runtime/data plane
- Linux container runtime adapter first; immutable image deployments; service health and readiness probes.
- Web services, private/internal services, static-site delivery, background workers and scheduled jobs.
- Desired replica counts, placement constraints, resource limits, restart policy and graceful shutdown.
- Internal service discovery and private networking; ingress/reverse proxy, routing, TLS and custom domains.
- Persistent volumes and object storage through pluggable backends; explicit backup/restore and retention policies.
- PostgreSQL and Redis-compatible Key Value service adapters with lifecycle, health, backup and restore workflows.
- No assumption that an ephemeral filesystem is durable storage.

### 4. Operations and developer experience
- Live deployment timeline, build/runtime/request logs, structured events, metrics and alerts.
- CPU, memory, disk, network, request rate, latency and error-rate visibility.
- Health checks, deployment strategies, canary/rolling replacement where supported, rollback to verified immutable releases.
- Environment variables and secret files encrypted at rest, scoped access, redaction, rotation and audit.
- Projects, environments, service linking, deploy hooks, API tokens, webhooks and CLI.
- Workflow/task orchestration and cron scheduling with retries, idempotency, concurrency controls and run history.
- Autoscaling only when resource measurements and safe limits exist; no unbounded scaling.

## Initial implementation sequence

1. Foundation and contracts: native resource schema, tenant/owner authorization, service specification, capability registry, provider interfaces, audit, quotas and fail-closed state machine.
2. Local development control plane: API, dashboard integration, SQLite/PostgreSQL adapter tests, fake drivers and deterministic reconciliation tests. No cloud resources.
3. Secure build system: isolated Linux runner contract, source checkout, build logs, OCI image output, provenance and resource/network limits.
4. First native runtime: one explicitly configured Linux host, container deployment, health checks, logs, restart, rollback and private service networking.
5. Delivery: ingress, static sites, domains and TLS with ownership verification and cost gates.
6. Data services: PostgreSQL, Key Value, persistent volumes, object storage, backup/restore and recovery drills.
7. Operations and scale: metrics, alerts, quotas, safe autoscaling, multiple hosts/placement and disaster recovery.
8. Compatibility/migration: optional Render.com import/export adapters, dependency graph, data transfer plans, cutover validation and rollback.

A phase is not complete because files or UI exist. It requires tests, real driver integration evidence, security review, failure-path tests, documentation and explicit readiness status.

## Zero-cost and safety policy

- Development and default configuration must not create billable resources, paid API usage, paid runners, hosted databases, paid storage, paid domains or paid CI.
- Use local development, open-source software and genuinely free/self-hosted resources where available. Open source, private IP, or self-hosted alone does not prove zero cost; electricity, hardware, network, storage and operations still have costs.
- No cloud provisioning, paid plan upgrade, domain purchase, hardware purchase or billable operation without the owner's explicit prior approval of the specific cost.
- A free tier is not assumed to provide durable, unlimited or production-grade compute/storage.
- The platform must expose budgets, quotas, per-operation cost class and hard-stop policy. Unknown cost is blocked.
- No secrets in build logs, browser responses, artifacts, telemetry or error payloads.
- Untrusted builds run with least privilege, no host Docker socket exposure, no production credentials, denied network egress by default, and independently verified isolation.
- Production promotion is separate from build success and requires verified release evidence and an authorized approval. Autonomous agents may propose and test candidates but cannot grant themselves production privileges or deploy autonomously.

## First release acceptance criteria

- N-RP starts and serves its own control-plane API without Render.com credentials or network access to Render.
- A fake compute/build driver can run deterministic lifecycle tests without provisioning infrastructure.
- Native resource CRUD, tenant isolation, authorization, audit, idempotency, quotas and fail-closed cost policy have automated tests.
- The service model supports web, private, static, worker and cron types even if some runtime drivers remain marked planned.
- UI and API clearly distinguish native N-RP resources from imported Render.com resources.
- No capability is labelled verified or production-ready without integration evidence.
- A native Linux host and isolated builder are required before claiming real deployments; until then the platform is control-plane-ready only.

## Explicit non-goals for the first release

- Claiming exact Render parity or unlimited global regions.
- Using Render.com behind the scenes while describing the platform as independent.
- Executing arbitrary customer code on the production API host.
- Automatically creating paid infrastructure, changing plans, purchasing domains or enabling billable services.
- Claiming production readiness based only on mocks, unit tests, UI presence or successful deployment of the IRHCF application itself.

## Implemented native metadata persistence (foundation phase)

The first native resource persistence slice now includes PostgreSQL-backed projects, environments, service specifications, and append-only audit events. Resource queries are scoped through the authenticated platform-owner identity and project ownership joins. Database constraints enforce unique project slugs per owner, unique environment names per project, unique service names per environment, allowed service/runtime/state values, and bounded naming formats.

The native API exposes:
- `GET/POST /api/n-rendering-power/native/projects`
- `GET/POST /api/n-rendering-power/native/projects/:projectId/environments`
- `GET/POST /api/n-rendering-power/native/environments/:environmentId/services`

Creating a service stores a validated desired-state specification only. It does not clone source, build an image, start a container, create a database, allocate a disk, or expose a network endpoint. Those operations remain blocked until isolated native providers and their safety/cost gates are implemented and verified. Schema creation is additive and idempotent; it does not delete existing application data.

## Transactional owner resource quotas

The native store now maintains an owner-scoped quota row in PostgreSQL and serializes concurrent service create/update admission on that row. Before a service is created or its resource specification is changed, the store reads all of that owner's service specifications and evaluates the projected aggregate. A request that would exceed any ceiling is rejected with HTTP 429 and `N_RP_RESOURCE_QUOTA_EXCEEDED`; the transaction does not persist the rejected change.

Default hard ceilings are 100 services, 100 total instances, 64 aggregate CPU cores, 262144 MiB aggregate memory and 1048576 MiB aggregate disk. Omitted per-service resource requests are accounted using conservative defaults (1 instance, 1 CPU core, 512 MiB memory and 1024 MiB disk). These ceilings are bounded by the platform's service-spec maximums and do not imply that compute or storage has been provisioned.

The authenticated owner endpoint `GET /api/n-rendering-power/native/quota` returns configured limits, current aggregate usage and remaining capacity. The quota row is created lazily with database defaults. No billing, payment, metering charge or external resource allocation is performed.


## Native deployment queue and provider contracts

The native control plane now persists deployment requests independently of the Render.com adapter. Each deployment is tied to an owner-scoped service, receives a monotonically increasing per-service revision, and requires a caller-supplied idempotency key. Repeated requests with the same service/key return the original deployment instead of creating duplicate work. Deployment events and audit events record queueing and controller state changes.

The native API supports queueing and inspecting deployment history:
- `POST /api/n-rendering-power/native/services/:serviceId/deployments` (requires `Idempotency-Key`)
- `GET /api/n-rendering-power/native/services/:serviceId/deployments`
- `GET /api/n-rendering-power/native/deployments/:deploymentId`
- `GET /api/n-rendering-power/native/deployments/:deploymentId/events`
- `POST /api/n-rendering-power/native/deployments/:deploymentId/cancel`
- `POST /api/n-rendering-power/native/services/:serviceId/rollback`

Queue acceptance is not a deployment: responses explicitly report `executionStarted: false`, `buildStarted: false`, and `provisioningStarted: false`. State transitions use compare-and-set semantics and an explicit allowed transition graph.

A provider registry contract now separates builder and runtime interfaces. Registration fails closed unless the provider declares independently verified isolation and a local zero-cost cost class. The reconciler refuses to claim queued work; execution remains disabled until a separately reviewed host isolation gate and execution controller are implemented. No Docker socket, shell execution, source checkout, build, container, network exposure, or paid infrastructure is enabled by this change.


## Verification evidence

The current native resource/deployment-queue slice is covered by:
- Backend Node test workflow on Node.js 20: passed.
- Full IRHCF CI matrix on Node.js 20 and 22, plus Python isolated Sandbox runner tests and PostgreSQL integration suite: passed.
- Architecture validation workflow: passed.
- Dedicated native N-RP PostgreSQL integration test: exercised schema creation, owner isolation, project/environment/service persistence, deployment idempotency, queue listing, compare-and-set transition, event history and service lifecycle synchronization.

These checks validate the metadata/control-plane slice only. They do not validate an actual native source build, OCI image, container runtime, public ingress, database provisioning, autoscaling or production PaaS operation.


## Native build queue and artifact metadata

Every accepted deployment now creates one durable build record in the same database transaction. The build captures the service-spec snapshot and requested source revision; build queue inspection and per-deployment build inspection are owner-scoped. Build status transitions are guarded and synchronized with deployment lifecycle. Only a PostgreSQL worker lease claim may move a build from queued to building; ordinary state-transition calls cannot bypass the claim path. Every artifact write and worker-owned terminal transition requires the current worker identity and unexpired lease token to be validated under the same database transaction/row lock. Successful artifact recording consumes the lease, and stale, expired, revoked or superseded worker tokens are rejected. A deployment cannot enter rollout directly from queued; it must first pass through a completed build and a digest-bound artifact record.

The build record can store a content-addressed OCI image reference, SHA-256 artifact digest, optional SBOM digest, builder identity and bounded provenance metadata. The API does not accept arbitrary image tags as immutable artifacts: the OCI reference digest must match the recorded digest. Provenance metadata is checked for builder identity, source revision consistency, size bounds and secret-like fields before persistence. The store also requires a fresh Ed25519 signature that binds the exact build ID, source revision, immutable artifact digest/reference, SBOM digest and builder identity. If the configured public key/key ID is missing, stale, mismatched or invalid, artifact acceptance fails closed. Signature verification does not independently inspect image bytes or prove that the builder host itself is isolated.

The queue now supports `FOR UPDATE SKIP LOCKED`, bounded lease TTLs, hashed random bearer tokens, worker ownership, heartbeats, lease generations, bounded attempts, expired-lease reclaim and exhausted-attempt failure handling. The production store keeps the claim gate disabled by default (`claimEnabled` must be explicitly enabled by trusted internal configuration); the server does not enable it. Tests enable claims only inside their isolated fake/PostgreSQL fixtures. Releasing a lease expires it immediately so another worker can reclaim it; the old token is fenced out. This is still queue and verification plumbing only. It does not fetch Git repositories, run Dockerfiles/buildpacks, create OCI images, publish artifacts, or execute an untrusted build. Those remain blocked pending a separately audited isolated builder. The worker lease is not worker authentication or a sandbox: no build worker is exposed to untrusted callers and no code execution is enabled. Queue claiming itself is separately hard-disabled by default (`claimEnabled` must be explicitly enabled in a controlled test/host configuration); the production server does not enable it. The monitor never claims leases. Builder-provider registration additionally requires bounded isolation evidence (rootless container/microVM/gVisor/Kata profile, no Docker socket or host-path mounts, read-only root, dropped capabilities, no-new-privileges, namespace isolation, default-deny egress and explicit CPU/memory/disk/PID limits) plus an independent host verifier callback. The production server accepts only a fresh (maximum 24-hour age, five-minute future-clock tolerance) Ed25519-signed attestation bound to the builder ID and a configured host-verifier key ID. The verifier remains unconfigured unless `N_RP_BUILDER_ISOLATION_PUBLIC_KEY` and `N_RP_BUILDER_ISOLATION_KEY_ID` are supplied; without them, builder admission is blocked even if a provider asserts `isolationVerified: true`. The matching private signing key must remain exclusively with the separately isolated host verifier and must never be placed in the API service environment or repository.


## Deployment ordering and stale revision protection

Per-service deployment revisions are serialized under a row lock. A revision may not enter rollout when a newer revision for the same service exists. Build completion updates the corresponding deployment and service lifecycle only when that revision is still current; older build completions cannot overwrite the state of a newer queued or active revision. This is intended to prevent out-of-order asynchronous work from promoting stale code. Rollback remains a separately gated capability and is not yet implemented.



## Native build worker cancellation and bounded execution

The supervised build worker now races the provider operation against an abort signal so a non-responsive provider cannot indefinitely block the worker's own event loop after timeout, lease loss or shutdown. It never records an artifact after cancellation/lease loss, and terminal failure transitions are still fenced by the active lease. The provider implementation remains responsible for terminating the actual isolated host process when the signal is aborted; a JavaScript promise race is not a substitute for host-level process teardown. Provider admission and execution remain blocked until the independently verified isolation and operator execution gates are satisfied. A future production builder must demonstrate process kill/reap, cgroup or microVM resource enforcement, network-namespace egress denial, ephemeral workspace destruction and no credential persistence in integration tests.

## Always-on native build queue monitor

The native build queue monitor is enabled by default and supervised by the existing in-process worker supervisor. It polls the durable queue at a bounded interval, reports the exact queued-build count separately from its bounded 50-row sample and builder-provider readiness, and exposes monitor state through the owner-only native API. It never claims a build lease, checks out source, invokes a builder, or runs user code. The execution flag is hard-reported as false. Operators may explicitly disable monitoring with `N_RP_BUILD_WORKER_ENABLED=false`; this setting does not enable or disable the separate execution gate.

## Native runtime release queue

A deployment may enter the rollout phase only after a build artifact digest is recorded. Entering rollout creates a durable release record tied to the exact deployment, service and immutable artifact digest, plus the service health-check path. Release creation and its initial event are committed in the same transaction as the deployment state transition. Owner-scoped APIs expose the release record and its event history.

The release remains `queued`; no runtime provider is invoked. There is no container start, ingress publication, service discovery, health probe, DNS change or external exposure. A later runtime controller must validate the host, provider isolation, cost policy and health-check behavior before it can advance a release.


## Release queue verification

The native release-record slice passed the Backend Node test workflow with the dedicated PostgreSQL integration test. The integration verifies that only a built artifact can create a release, the release is tied to the expected immutable digest, and release/event reads are scoped to the project owner. Architecture validation also passed on this slice. The full IRHCF CI matrix remains in progress.


## Runtime release health gate

The native runtime provider contract now requires `deploy`, `inspect`, `healthCheck` and `stop` methods. Release state transitions validate the provider identifier and credential-free HTTP(S) endpoint, and health observations accept only a strict allowlist of fields (healthy flag, status code, latency and check timestamp). Secret-like extra metadata is rejected. A healthy observation advances the deployment to `live`; a failed observation advances it to `failed`. This is the state-machine contract only: no provider has been registered, no health probe has run and no container has started.


## Native encrypted service secrets

Service-scoped secrets are stored using AES-256-GCM with a fresh 96-bit nonce per write and additional authenticated data bound to the service ID and secret name. The API lists names and timestamps only, never returns values, requires exact-name confirmation for deletion, and records audit metadata without secret contents. Internal execution code can decrypt secrets only through the store's execution-only accessor; no route exposes that accessor.

Secret operations fail closed unless `N_RP_SECRET_ENCRYPTION_KEY` is configured as exactly 32 bytes (hex or base64). The key itself is never returned or logged. The current implementation does not yet provide key rotation, secret files, environment-group inheritance or runtime injection; those remain planned. The PostgreSQL integration test uses an ephemeral test key and verifies ciphertext storage, owner isolation, decryption binding and secret-free audit records.


Secret management endpoints:
- `GET /api/n-rendering-power/native/services/:serviceId/secrets` — names and timestamps only.
- `PUT /api/n-rendering-power/native/services/:serviceId/secrets/:name` — encrypted write; response never echoes the value.
- `DELETE /api/n-rendering-power/native/services/:serviceId/secrets/:name` — requires `confirmName` to match the path name exactly.


## Encrypted secret store verification

Backend Node tests and the native PostgreSQL integration test passed on the current secret-store API commit. The test verifies AES-GCM encryption/decryption, service/name AAD binding, tamper detection, owner-scoped names-only listing, secret-value redaction in audit rows, delete behavior and fail-closed operation when the encryption key is absent. Architecture validation passed as well. The broader IRHCF CI matrix remains in progress.


## Deployment cancellation

Owner-scoped cancellation is supported for queued, building and built deployment requests. Queued/building cancellation transitions the associated durable build request to cancelled in an owner-scoped transaction and revokes any active worker lease (token hash, owner and expiry). A worker holding the previous token can no longer heartbeat or record an artifact after cancellation. Built requests can be cancelled before runtime rollout. Active/live releases are not falsely reported as stopped. The API explicitly reports that execution was not stopped because native workers and runtime execution are not yet enabled. A future worker must observe cancellation before starting work and support cooperative termination and cleanup once actual execution is implemented.


## Durable build-worker leases and fencing

The durable build queue uses PostgreSQL row locks with `FOR UPDATE SKIP LOCKED` so concurrent workers claim distinct queued or expired build records. A claim increments a lease generation and bounded attempt counter, binds the lease to a validated worker identity, and returns a cryptographically random bearer token while persisting only its SHA-256 hash. Lease TTLs are bounded; workers must heartbeat before expiry. Every build transition out of `building` and every artifact write validates the active owner/token/expiry while holding the build row lock in the same transaction. Expired workers cannot heartbeat, release, transition, or attach artifacts; a reclaimed lease receives a new token and generation. Owner cancellation revokes the active lease. Expired leases can be reclaimed up to the attempt limit, after which a bounded recovery operation marks the build and its deployment failed and records events.

This is queue coordination and fencing only. It does not check out source, run Docker/buildpacks, create OCI images, or execute user code. The build queue monitor may remain active for observation while execution remains disabled. PostgreSQL integration coverage exercises concurrent claims, expiry/reclaim, generation fencing, heartbeat ownership, and stale-token rejection; the CI result for the current branch head is the source of truth for verification.

## Native data-plane provider contracts

The provider registry now defines strict interfaces for database lifecycle and backup/restore, persistent/object storage lifecycle and snapshots, ingress publication/health/unpublication, and observability logs/metrics/alerts. Each provider must declare a stable ID, independently verified isolation and the local zero-cost class before registration. Readiness is reported separately by subsystem. Deploy readiness requires builder, runtime and ingress interfaces, but remains informational: execution is still disabled and no provider is configured by default.


## Immutable-artifact rollback queue

A rollback request must target a prior healthy live release belonging to the same service and owner. N-RP creates a new deployment revision and release record, reuses the exact immutable artifact digest and original build provenance, records the rollback relationship and audit event, and applies an idempotency key. It does not rebuild source or claim runtime execution. The new release waits in the normal runtime release queue; actual container replacement and health confirmation remain blocked until a verified native runtime and ingress provider are configured. Once a future runtime reports a successful health check, the transaction marks the replaced healthy release and deployment as rolled back and promotes the new deployment to live.


## Versioned service configuration

Every native service has a monotonically increasing specification version and an owner-scoped immutable revision history. Updates require the caller's expected version and use a row lock plus compare-and-set update to reject stale concurrent edits. Service identity (name, service type and runtime) remains immutable; create a new service to change those fields. A successful update records an audit event and requires a separate deployment request before it can affect a running release.


## Project audit history

The native control plane exposes bounded, paginated audit history for each project. Queries are scoped by both the authenticated platform owner and the project ownership relation; pagination limits are validated at the API boundary. The audit feed contains resource/action metadata and deliberately excludes secret values.


## Immutable deployment configuration snapshots

A deployment request captures the service specification version while holding the service row lock. The durable deployment and build records both retain that version and the complete normalized specification snapshot; subsequent edits cannot mutate an already queued build. Rollback reads the original successful deployment's stored build snapshot, spec version, health-check configuration, artifact digest and provenance. It does not accidentally combine an old image with the current service configuration. PostgreSQL integration tests exercise a service edit after a healthy deployment and verify that rollback restores the historical configuration snapshot.


## Runtime health attestation and promotion gate

A caller cannot promote a release by posting an arbitrary `{healthy:true}` object. The registered native runtime provider must execute the health probe and return a strictly validated result. The provider registry creates an in-process, single-use attestation bound to the exact release ID, runtime provider ID, endpoint and immutable artifact digest. The persistence layer checks the binding and freshness under a row lock before changing release/deployment state. Replayed, stale, forged, mismatched or malformed attestations are rejected. This is a trusted in-process provider boundary, not a cryptographic signature or remote multi-host attestation protocol; that stronger trust mechanism remains required before distributed runtime workers are enabled.


## Execution readiness is distinct from provider registration

Having builder, runtime and ingress adapters registered only sets `providerSetReady`. It does not set `deployReady`. The execution gate remains hard-disabled until host isolation, operator approval, worker fencing, network policy, resource quotas, and end-to-end runtime validation have been independently verified. The API must never describe a complete provider interface set as permission to execute workloads.


## Compatibility inventory mapped into the native roadmap

The existing Render.com adapter was reviewed as an additional source of product-surface requirements. Its current route surface includes workspace connection/inventory; service and runtime inspection; service actions; build-source configuration and build history; service configuration, environment variables and environment groups; deploy history and events; domains, routing and response-header rules; workspace/service notifications; sandbox-group resources; webhook event history; PostgreSQL backups and diagnostics; persistent-disk snapshots; audit; and observability streams.

These are requirements to reimplement natively, not evidence of native parity. The capability catalog now has explicit planned entries for the adapter surfaces that were previously too broad or implicit. The Render connector remains a separate optional adapter; no native feature may be marked verified merely because its external Render endpoint is available.


### DNS-pinned source admission

`backend/core/n-rendering-power-source-policy.js` provides a strict HTTPS-only source target resolver and pinned lookup callback. It validates the hostname and port, resolves all address families, rejects mixed public/private DNS answers, and blocks IPv4/IPv6 special-purpose ranges before a connection can be made. The callback rejects hostname substitution and unsupported address-family requests; it does not perform fresh DNS lookup. This is a security primitive for the future isolated source-fetcher, not a complete Git clone/archive fetcher. Any source provider must attach the pinned lookup to its HTTPS agent, preserve TLS certificate and SNI verification, bound response size/time, and manually validate and repin every redirect. SSH source checkout remains unavailable until a separately designed host-key and credential-isolation path exists.


The native build worker now performs source DNS admission before invoking a registered builder. If any A/AAAA answer is private, reserved, special-purpose or malformed, the worker fails that build without starting builder execution and remains available for subsequent queue work. The provider receives a pinned lookup callback and a separate redirect-repin callback capped at three hops; the raw `repo` field is removed from the service-spec object passed to the provider. This prevents the ordinary builder interface from accidentally re-resolving the initial hostname, but a production checkout implementation still must use the callback for every HTTPS request, manually handle redirects, preserve TLS verification and enforce archive size/time limits.


### External PaaS feature-surface references

The native capability ledger is cross-checked against the public Render documentation, but this is a requirements inventory rather than a claim of feature parity:
- Service types, including Workflow, plus managed Postgres/Key Value and persistent disks: https://render.com/docs/service-types
- Preview environments and pull-request lifecycle: https://render.com/docs/preview-environments
- One-off jobs: https://render.com/docs/one-off-jobs
- Deploy hooks and manual deploys: https://render.com/docs/deploy-hooks and https://render.com/docs/deploys
- Regions and private networking: https://render.com/docs/regions
- Manual scaling and autoscaling: https://render.com/docs/scaling
- REST API surface for services, datastores, workflows, projects, domains, logs, metrics and audit: https://render.com/docs/api

N-RP tracks missing capabilities individually in `CAPABILITIES`; planned items must remain visibly planned until native implementations, isolation controls, integration tests, operational evidence and zero-cost checks are complete. Proprietary features are not assumed to be exactly reproducible.


### Native dashboard surface

The N Rendering Power dashboard now has a separate **Nkwasibwe Native** panel, distinct from the optional Render.com adapter. It reads the native capability ledger, provider readiness, build-monitor state and owner-scoped project inventory. It supports creating native project/environment/service-spec metadata and queueing a deployment request with an idempotency key. Every mutation is metadata-only: the UI explicitly reports that source checkout, build execution, runtime provisioning and paid infrastructure remain disabled. All server-provided labels and notes are rendered as text, not HTML; authenticated requests use no-store responses.

Service specification validation also enforces numeric five-field cron syntax, rejects invalid ranges and zero steps, constrains root/publish/Dockerfile paths to relative non-traversing paths, and restricts health-check URLs to safe absolute paths without query, fragment, backslash or percent-encoded traversal. These are control-plane validation safeguards; actual scheduler and build execution remain unimplemented.


### Native release queue monitor

A second supervised monitor now observes the durable release queue independently of the build queue. It reports queued release depth, provider-set/runtime readiness and the hard-disabled release-execution state through an owner-only endpoint and the native dashboard. It does not claim a release, start a container, publish an endpoint or change a release state. The monitor is active by default and is supervised alongside the build monitor/worker.

## Native workspace inventory API

The owner-authenticated native control plane exposes `GET /api/n-rendering-power/native/inventory`. It aggregates the authenticated owner's projects, their environments and each environment's service specifications, and returns project/environment/service counts. Every nested lookup is scoped with the authenticated owner ID. The endpoint is metadata inventory only: it does not inspect live processes, claim build/release work, provision resources, or imply runtime readiness. Runtime inspection and reconciliation remain separate roadmap capabilities.


## N-RP agent lifecycle and graceful shutdown

The build queue monitor, release queue monitor and native build worker are registered with the shared in-process worker supervisor. The supervisor is started only after the PostgreSQL schema initialization sequence completes and before the HTTP listener accepts requests. It starts the registered agents and performs bounded exponential-backoff recovery if an agent is no longer running. Their constructors keep them enabled by default; this is process-level availability, not a guarantee of 24/7 uptime across host, database, network or region failures.

Graceful shutdown first stops the shared supervisor timer so it cannot restart agents while the process is draining. The native build worker is then stopped before either queue monitor, and all N-RP agents are stopped before the PostgreSQL pool is closed. The build worker rejects new claims during drain, releases a claim that completes while shutdown is pending, aborts active provider work, and waits for the provider teardown path before returning. A provider that cannot confirm termination remains a visible termination-blocked condition; JavaScript cancellation alone is not proof that an external process has been killed.

The supervisor and agents are in-process components. Multi-host high availability, independent failure-domain recovery, externally verified liveness and production 24/7 operation require deployment infrastructure and operational evidence that are not part of this control-plane change. The build execution gate and production claim gate remain closed by default; agent availability never overrides isolation, authorization or zero-cost policy.


### Build-event metadata security boundary

Build transition metadata is normalized before any state mutation or event insertion. Only a small explicit allowlist of flat scalar fields is accepted; unknown fields, secret-like field names, credential-shaped values, nested objects/arrays, oversized strings, excessive field counts and oversized serialized payloads are rejected with a typed validation error. The persistence layer therefore fails closed instead of relying on callers to redact metadata correctly.

The PostgreSQL integration suite verifies that rejected metadata leaves both build state and event count unchanged, and that valid allowlisted metadata is persisted without secret values. This is defense in depth alongside the existing redacted audit feed and encrypted service-secret vault. It does not replace log redaction or runtime secret-injection controls, which remain separate requirements.


### Pinned source transport handoff

The native build worker now supplies a builder with a bounded `fetchSource` capability when a repository source is configured. The capability delegates to the pinned HTTPS transport, binds the worker's abort signal, and forces the worker's source-target resolver; builders cannot replace those two controls through per-request options. The transport re-resolves every initial and redirected URL, pins the admitted public addresses for the TLS request, verifies certificates and SNI, and enforces method, header, redirect, timeout and response-size limits.

This is a safe transport primitive and worker handoff, not a completed Git checkout implementation. A builder still needs a reviewed checkout/archive adapter that uses this capability, validates archive formats and extraction paths, enforces repository/revision consistency, and runs only inside an independently verified isolated builder. Build execution remains gated; the always-on worker controller does not execute queued jobs while the gate is closed.


### Repository-origin source fetch boundary

The worker additionally constrains the source transport to the configured repository hostname, with the GitHub archive host `codeload.github.com` admitted only for `github.com` repositories. The same host allowlist is applied again when the transport resolves each redirect hop. This prevents a builder from using the source-fetch capability as a general-purpose GET client to unrelated public hosts (for example, to exfiltrate source material in a query string). Credentials and sensitive request headers remain blocked.

This host boundary is intentionally conservative. Other Git providers and enterprise archive hosts need explicit provider-specific allowlist rules and tests before they can use the transport. The Git build capability remains planned: no Git checkout, archive extraction, path validation or OCI build pipeline is claimed as complete.


The GitHub archive-host exception is provider-scoped: `codeload.github.com` is admitted only when the configured repository origin is `github.com`. A GitLab or other provider repository cannot use that exception. Additional provider-specific archive hosts must be explicitly added with matching worker regression coverage; there is no wildcard CDN or arbitrary redirect allowlist.


The worker also binds every admitted source request path to the configured repository path (after removing a terminal `.git` suffix). Requests to another repository path on the same allowed hostname are rejected with `N_RP_SOURCE_PATH_BLOCKED`; this applies to initial requests and redirects. This is a repository-path boundary, not a complete checkout implementation.


The repository path boundary now canonicalizes ordinary percent-encoded path characters before comparison and rejects encoded slash/backslash/dot bytes, malformed percent escapes, decoded control characters, literal backslashes, dot segments and double-encoded traversal markers. The configured repository path is validated by the same rules before it is admitted. This avoids relying on a single URL parser's normalization when a proxy, CDN or origin may decode paths differently. Regression tests cover encoded separators, traversal encodings, malformed escapes and invalid encoded repository configuration. Provider-specific checkout and archive extraction are still not implemented.


### Archive manifest admission policy

A standalone archive-manifest admission policy has been added as a pre-extraction security layer. It canonicalizes relative entry paths and rejects absolute/platform-specific paths, traversal segments, backslashes, control bytes, duplicate/case-colliding entries, symlinks, hardlinks and special filesystem objects. It also enforces entry-count, per-file and aggregate expanded-size, path-depth/path-length and compression-ratio bounds, returning frozen normalized metadata.

A separate streamed-entry verifier now consumes decoded file chunks, enforces exact declared uncompressed byte counts and configured byte ceilings, observes cancellation, and returns a SHA-256 digest for each verified stream. Its tests cover short/oversized streams, invalid chunks, cancellation and digest output. This verifier is not yet wired to an archive parser or filesystem extractor. This module validates metadata supplied by a future archive parser; it does not parse ZIP/TAR bytes, verify archive checksums, extract files, or prove that a parser's metadata matches the bytes actually written. The policy additionally canonicalizes Unicode paths to NFC, rejects file/directory parent-path conflicts in either entry order (including case-folded conflicts), and requires directory entries to declare zero compressed and uncompressed payload bytes. The backend dependency lockfile currently contains no dedicated ZIP/TAR parser, so no parser dependency or unsafe hand-written archive decoder was introduced. A production checkout adapter must still use a reviewed parser, validate archive integrity and actual streamed byte counts, extract with directory-handle/no-follow protections inside the isolated builder, and verify the extracted tree before build execution. This policy alone does not enable Git builds.


## Archive extraction policy boundary

The archive extraction orchestration is implemented as a parser/sink-independent policy layer in `backend/core/n-rendering-power-archive-extractor.js`. It validates the complete manifest before staging, streams each file while enforcing declared and configured byte limits, computes SHA-256 digests, aborts incomplete writes, discards failed staging trees, and only promotes a fully completed tree through an atomic sink contract.

This does **not** mean ZIP/TAR parsing or filesystem extraction is available yet. A trusted parser adapter must validate archive structure and checksums; an isolated sink must use exclusive link-safe writes confined to a private staging root and atomically promote that root. Both adapters must run inside the independently attested builder, not the API process. Until those adapters and their host-level isolation behavior are implemented and verified, archive extraction and source-to-OCI builds remain blocked and are not production-ready.


## POSIX TAR parsing — implementation added, verification pending

- Added a read-only POSIX ustar/basic TAR parser with header-checksum validation, strict block alignment, mandatory two-block end markers, bounded archive input, safe numeric fields and rejection of non-zero trailing data.
- Only regular files and directories are accepted. Symbolic/hard links, devices, FIFOs, PAX/GNU extension records and unsupported type flags are rejected. Entry paths and expanded sizes are passed through the shared archive policy before staging.
- Added a concrete `extractTarArchive` entry point that connects the TAR parser to the isolated staging extraction coordinator. File streams are chunked and SHA-256 digests are computed before sink commit.
- TAR has no standard per-file content checksum; the parser validates TAR header checksums and the extraction coordinator computes a content digest. ZIP and compressed TAR (for example .tar.gz) are not supported by this parser.
- The parser and sink do not run in the API host and do not open host filesystem paths. The isolated builder must supply a confined, link-safe sink and enforce process/resource isolation. No build execution is enabled.
- Tests were added to cover valid TAR parsing and staging, header corruption, truncation, missing end markers, traversal paths, and link/extension rejection. They have not been run; verification remains reserved for the dedicated phase.


## ZIP archive parsing — implementation added, verification pending

- Added a bounded ZIP reader for single-disk, non-ZIP64 archives with stored and raw-DEFLATE entries. ZIP input size, entry count, expanded entry size, aggregate expanded size, compression ratio and normalized paths are checked through the shared archive policy.
- The reader validates end-of-central-directory layout, central/local header agreement, UTF-8 entry names, local-record non-overlap, and per-file CRC-32 while streaming file content. Encrypted entries, symlinks, special filesystem entries, unsupported methods, multi-disk and ZIP64 formats are rejected.
- Added `extractZipArchive`, which uses the common staging coordinator; extracted bytes are hashed with SHA-256 before the sink commits a file and atomically promotes the complete tree.
- ZIP parsing is limited to classic single-disk archives using stored or DEFLATE compression. ZIP64, encrypted ZIPs, multi-disk ZIPs and uncommon filename encodings are intentionally unsupported. TAR.GZ remains unsupported.
- Added tests for stored/DEFLATE extraction, CRC failure, traversal, encryption, unsupported methods, symlink rejection, malformed directory records and input bounds. No tests have been run; they remain scheduled for the dedicated verification phase.
- The parser does not write to the API host filesystem. A separately attested isolated builder and confined link-safe staging sink remain mandatory; build execution is still disabled.


## Isolated archive sink capability adapter — verification pending

- Added an adapter that accepts only a builder provider whose isolation evidence is independently verified by the configured verifier. It exposes opaque staging tokens to the extraction coordinator; the underlying workspace handle is not returned to callers.
- All entry paths pass through the shared archive path normalizer. The adapter rejects duplicate/case-colliding paths, file-as-parent conflicts, traversal and writes after staging is closed.
- The provider contract explicitly requires exclusive, no-follow, confined directory/file creation and atomic promotion. File writers are wrapped to enforce byte-only writes, abort/commit lifecycle and prevention of promotion while a writer remains open.
- Staging discard is routed back to the isolated provider with recursive, no-follow and confined requirements. The adapter itself has no host filesystem implementation and cannot make an unverified provider safe.
- Added contract tests for missing isolation verification, confinement flags, path collisions/traversal, active-writer promotion and opaque staging handles. Tests have not been run and remain in the dedicated verification phase.
- This completes the policy adapter boundary only. A concrete microVM/gVisor/Kata provider must implement and independently attest the underlying workspace primitives, including race-free no-follow path resolution and atomic publication. No such provider is configured; build execution remains disabled.


## Isolated builder workspace agent protocol adapter — verification pending

- Added a constrained RPC adapter for a separately running isolated builder agent. It does not invoke shell commands, expose a Docker socket, accept host filesystem paths or execute arbitrary operations.
- Agent admission requires independent verification of the isolation evidence and an explicit allow-list containing workspace create, directory create, file open/write/commit/abort, atomic promote and discard operations.
- Workspace and writer identifiers are opaque capabilities. Archive paths are normalized before requests; file and directory operations require exclusive creation, no-follow handling and explicit workspace confinement. File content is sent as bounded byte chunks; file commit requires byte count and SHA-256 metadata from the extraction coordinator.
- Cancellation is forwarded to the injected agent transport. The adapter itself does not create a microVM, gVisor or Kata boundary and does not claim the agent's filesystem implementation is safe. The remote agent must enforce race-free path resolution, no-follow semantics, quotas, atomic promotion, process teardown and network isolation inside its independently attested boundary.
- Added adapter tests for missing isolation verification, missing protocol capabilities, opaque workspace handles, confined file creation, chunk bounds and cancellation; wired the tests into root/backend N Rendering Power scripts. Tests have not been run and remain part of the dedicated verification phase.
- No agent endpoint, credentials, host runtime or production provider has been configured. Build execution remains disabled.


## Isolated archive sink failure recovery hardening — verification pending

- If cancellation arrives while the isolated provider allocates staging, the adapter now requests recursive, no-follow, confined discard before returning the cancellation error.
- Failed directory/file creation releases the adapter's path reservation so a safe retry is not incorrectly reported as a duplicate. If a provider returns a malformed writer with an abort method, the adapter attempts to abort it before surfacing the contract error.
- A failed discard is surfaced as `N_RP_ARCHIVE_CLEANUP_UNCONFIRMED` instead of being silently treated as successful. The opaque token remains available for a subsequent cleanup retry.
- Added regression cases for path-reservation recovery, cancellation during staging allocation and cleanup retry. These tests are not run yet; verification remains deferred until the build phase is complete.
- The adapter still depends on the isolated provider to guarantee actual filesystem confinement and cleanup; a failed remote discard is not proof that the workspace has been removed.


## Builder agent streamed-file integrity enforcement — verification pending

- The builder-agent workspace adapter now independently counts every successfully transmitted file byte and computes SHA-256 over the exact byte stream accepted by the RPC transport.
- Commit is rejected unless the supplied byte count and digest exactly match the adapter's stream accounting. A caller cannot use a syntactically valid but incorrect digest to commit a file.
- Added a configurable total per-file byte ceiling (default 512 MiB, bounded to 2 GiB) in addition to the existing per-RPC chunk ceiling (default 4 MiB, maximum 4 MiB).
- Added regression cases for mismatched commit metadata and aggregate file-size limits across multiple chunks. Tests remain unrun pending the dedicated verification phase.
- These checks provide control-plane integrity evidence; the remote agent must still enforce its own disk quotas and verify received bytes before atomic publication.

## Additional builder-agent integrity and cleanup hardening — verification pending
- File commit digest comparison now uses a non-destructive hash snapshot, so rejecting mismatched metadata does not finalize the stream hash and a subsequent correct commit can still be attempted.
- Archive extraction now retries isolated staging discard once after a cleanup transport/provider failure. If both attempts fail, it returns the explicit `N_RP_ARCHIVE_CLEANUP_UNCONFIRMED` error instead of silently hiding a potentially orphaned staging workspace.
- Added regression cases for retry-safe file commit metadata and transient/persistent staging cleanup failures. These tests are included in the existing N Rendering Power test script and have not been run.
- The builder-agent transport must enforce the supplied 30-second RPC deadline, and the actual isolated agent must apply bounded workspace lifetime/TTL cleanup for abandoned capabilities. The adapter itself does not enforce remote deadlines or provide a microVM runtime.

## Builder-agent RPC cancellation and lifecycle contract
- The control-plane adapter rejects an RPC response that arrives after its AbortSignal has fired; a late transport success cannot authorize subsequent file/workspace operations.
- The transport must enforce the adapter's 30-second request deadline itself. The deadline field is a protocol requirement, not a local timeout guarantee.
- The isolated agent must enforce workspace TTL/expiry, per-workspace and aggregate disk quotas, per-file limits, writer ownership, request idempotency keyed by request ID, and cleanup of abandoned workspaces after control-plane disconnects.
- Agent responses must not expose host paths, process handles, shell access, container sockets, or arbitrary command execution. Workspace and writer IDs are opaque capabilities scoped to the attested agent.
- Cancellation of an in-flight create/open operation can still leave remote resources if the agent creates them before the transport observes cancellation. The agent therefore must make create/open idempotent and TTL-bound, and must reconcile abandoned capabilities independently.
- Regression coverage was added for a successful RPC response arriving after cancellation. Verification remains deferred to the dedicated post-build test phase.


## Builder-agent concurrent write ordering — verification pending
- File-writer RPC writes are now serialized in the exact order the caller invokes them. This prevents overlapping transport requests from reordering file contents or causing the locally calculated SHA-256 to describe a different byte order than the remote workspace.
- Commit closes the writer to new writes, waits for all queued writes to settle, and only then validates the final byte count/digest and requests remote commit. Abort also waits for queued writes before requesting remote abort.
- Added a regression test that deliberately delays the first write, queues a second write and commit, then checks the resulting byte order and operation sequence. Tests remain unrun until the dedicated verification phase.


## Bounded native builder teardown — verification pending
- Builder stop/termination is now bounded by a configurable deadline (30 seconds by default). A provider that hangs during teardown cannot indefinitely block the worker's in-flight loop or shutdown path.
- If teardown does not confirm both process termination and reaping before the deadline, the worker keeps the execution gate blocked and refuses further build claims. A late stop response can clear the block only when it confirms both conditions.
- Added a regression test with a builder whose stop operation never resolves; it verifies bounded worker return and continued claim blocking. Tests remain deferred to the dedicated verification phase.


## Strict signed build provenance schema — verification pending
- Provenance verification now rejects malformed or oversized build identifiers and source revisions, non-SHA-256 artifact/SBOM digests, unsafe or non-digest-pinned artifact references (the immutable reference must end with the signed artifact digest), invalid builder identifiers, and unknown artifact or provenance fields.
- Ed25519 signatures must use canonical 64-byte base64url encoding. Verification still binds the signature to the build ID, source revision, builder identity, artifact digest/reference and SBOM digest.
- Canonical JSON now fails closed on unsupported values, non-finite numbers and non-plain objects instead of producing ambiguous signing payloads.
- Added regression coverage for malformed artifact metadata, unexpected fields, invalid build IDs and unsupported canonical JSON values. Tests remain deferred to the dedicated verification phase.


## Canonical provenance input hardening — verification pending
- Canonical JSON now rejects cyclic objects, sparse arrays, array extra-properties, symbol keys, accessor properties, non-plain objects and nesting deeper than 32 levels. Accessor getters are never invoked while constructing the signed representation.
- Artifact and provenance records must be plain data records with own data properties only, before any field validation is performed.
- Added regression tests for sparse arrays, cyclic records and accessor-backed properties. Tests remain deferred to the dedicated verification phase.


## Builder artifact admission boundary — verification pending
- The native build worker now validates builder output as a plain data record before reading its fields or passing it to persistence.
- Unknown artifact/provenance fields, accessor properties, symbols, mismatched builder identity, malformed SHA-256 values, non-immutable OCI references, malformed signatures and source-revision mismatches are rejected before persistence.
- Accepted artifact and provenance data are cloned and deeply frozen before crossing into the store boundary, reducing post-validation mutation races.
- Regression tests cover malformed records, getters that must not execute, unknown fields, and frozen persistence input. These tests are intentionally pending the dedicated verification phase.

## Persistence-layer artifact record hardening — verification pending
- The PostgreSQL store now independently validates artifact and provenance inputs as plain data records before reading fields or serializing provenance.
- Both records reject symbol keys, accessors, non-plain prototypes, missing required fields and unknown own properties (including non-enumerable properties). Getter-backed values are never evaluated.
- The build worker applies the same own-property boundary and validates provenance key ID and timestamp shape before passing a cloned, frozen record to the store.
- Added regression coverage for accessor-backed artifact fields, symbol keys and unexpected provenance fields. Tests remain deferred to the dedicated verification phase.

## Pinned source transport hardening — verification pending
- Source request headers must now be plain data records. Symbol keys, accessor-backed properties, duplicate case-insensitive names, sensitive credential-like names, CR/LF/NUL injection and non-string values are rejected without invoking getters.
- HTTP response status codes are validated; an excessive or malformed declared Content-Length is rejected before body buffering, and the streaming byte counter remains the authoritative response-size bound.
- Interrupted/aborted responses that close before completion are rejected instead of returning partial source archives.
- Added regression cases for hostile header records, header injection and oversized declared response lengths. Tests remain deferred to the dedicated verification phase.
- The transport remains a bounded HTTPS fetch primitive only; it is not a complete Git checkout/build pipeline and does not enable execution on the API host.
- DNS/target resolution is now bounded by the same per-hop deadline and AbortSignal as the HTTP request; a resolver that never settles cannot hold the source-fetch promise open indefinitely. Cancellation is rechecked after resolution and after each response.


## DNS pin record validation hardening — verification pending
- DNS resolver output is treated as untrusted input: each answer must be a dense-array element containing only own data properties `address` and `family`; accessors, symbols, extra properties, sparse slots, invalid prototypes and malformed families fail closed without invoking getters.
- Scoped IPv6 addresses (zone identifiers) are rejected because interface-scoped addresses are not valid public network pins.
- Duplicate DNS answers and implausibly large answer sets are rejected; the pinned lookup independently repeats strict record-shape, family and routability checks before snapshotting addresses.
- Added regression coverage for scoped IPv6, duplicate answers, accessors, symbols, extra fields and sparse DNS arrays. Tests remain deferred to the dedicated verification phase.

- The pinned-lookup constructor also validates the target envelope itself as a plain own-data record, rejects accessor-backed metadata, internal hostnames, non-default ports and sparse address arrays before reading the target fields.

## Build lease generation precision hardening — verification pending
- PostgreSQL `BIGINT` lease generations are incremented with JavaScript `BigInt` and persisted as decimal strings, avoiding precision loss above `Number.MAX_SAFE_INTEGER`.
- Negative, malformed or exhausted generations fail closed before a new lease token is persisted; the signed 64-bit PostgreSQL upper bound is enforced.
- Added regression coverage for increments beyond JavaScript's safe integer range and PostgreSQL `BIGINT` exhaustion. Tests remain deferred to the dedicated verification phase.

## Exhausted build lease lifecycle fencing — verification pending
- Expired build attempts are now marked failed only while their deployment remains in an eligible queued/building state. If the deployment has advanced or been cancelled, the guarded update fails and the surrounding transaction rolls back instead of overwriting the newer deployment state.
- Added regression coverage for a deployment that leaves the build lifecycle during exhausted-lease cleanup. Tests remain deferred to the dedicated verification phase.


## Persisted build-attempt budget validation — verification pending
- Build lease claims now validate persisted `attempt_count` and `max_attempts` values before generating or persisting a bearer token. Negative, unsafe-integer, zero, out-of-policy and already-exhausted budgets fail closed with `N_RP_BUILD_ATTEMPT_BUDGET_INVALID`.
- Expired-lease cleanup independently validates that a persisted attempt budget is well-formed and genuinely exhausted before changing build or deployment state. Corrupt counters trigger transaction rollback.
- Added regression cases for corrupt claim counters and corrupt exhausted-lease cleanup. These tests have not been run and remain reserved for the dedicated verification phase.


## Release queue monitor input and concurrency hardening — verification pending
- Release queue counts must be non-negative safe integers; coercible strings, fractional values, negative values and unsafe integers are rejected rather than silently normalized.
- Provider readiness must be a plain own-data record with only the documented boolean fields. Accessors, symbols, unexpected properties and non-plain objects fail closed without invoking getters.
- Concurrent poll requests now share one in-flight observation, preventing duplicate overlapping store/provider reads.
- Polling status and monitor-only execution-disabled state are exposed consistently; errors return a stable blocked observation without enabling release execution.
- Added regression coverage for invalid counts, getter-backed readiness and concurrent polling. Tests remain deferred to the dedicated verification phase.


### Provider registration record integrity

Native provider registration now accepts only plain records with own data properties. Symbol keys, custom prototypes, and accessor properties are rejected before provider fields are inspected or copied, preventing registration-time getters from executing. Builder isolation evidence and its resource-limit record receive the same own-data validation before any evidence fields are read. Regression coverage was added for provider-level and nested evidence getters, symbol keys, and custom prototypes. These changes are implementation-only until the dedicated verification phase; they do not enable build or release execution.


### Runtime health-check data integrity

Release health-check requests and provider responses are now required to be plain own-data records. Accessor properties, symbol keys, and custom prototypes are rejected before any fields are read, preventing untrusted request objects or provider responses from executing getters during validation or attestation creation. Regressions cover both target and provider-result getters and assert that they are never invoked. Verification remains deferred; this hardening does not activate runtime deployment or release execution.


### Owner resource quota input integrity

Aggregate resource quota evaluation now rejects non-plain records, accessor properties, symbol keys, custom prototypes, sparse service arrays, and unsupported or non-integer quota overrides. Owner service records and nested service specs are validated before their fields are consumed. This prevents getter execution and ambiguous quota configuration from influencing admission calculations. Regression cases were added; they remain unexecuted until the dedicated verification phase.


### Project and environment input boundaries

Native store project and environment creation now requires plain own-data input records with exact allowlisted fields and string values. Accessors, symbols, custom prototypes, and unknown properties are rejected before any field read or database mutation. Regression coverage verifies getters are not invoked and invalid requests do not reach PostgreSQL. Tests remain scheduled for the dedicated verification phase.


### Authenticated owner identity input hardening
- Native store owner IDs now accept only positive safe-integer numbers or canonical positive decimal strings. Arbitrary object coercion, whitespace, exponent/decimal notation, zero, negative values and unsafe integers are rejected before database access.
- This prevents hostile valueOf()/toString() hooks from running during authentication identity normalization.
- Added regression coverage for coercion hooks and malformed identity forms. Tests remain deferred to the dedicated verification phase.


### Deployment idempotency key input hardening
- Deployment creation now requires the idempotency key to be a primitive string before trimming or validating its safe character set. Objects and boxed strings are rejected without coercion.
- This prevents caller-controlled toString()/valueOf() execution at the deployment request boundary and ensures invalid key types fail before database access.
- Added regression coverage for hostile coercion hooks and malformed key types. Tests remain deferred to the dedicated verification phase.


### Secret input boundary hardening (verification pending)

- Native secret write/delete paths now accept only primitive, canonical service identifiers and uppercase secret names; boxed strings and coercive objects are rejected without invoking caller-controlled conversion hooks.
- Secret values must be non-empty primitive strings, contain no NUL byte, and remain within a 64 KiB UTF-8 byte bound before encryption or database access.
- Execution-time secret retrieval validates the service identifier before querying storage.
- Regression tests cover coercive objects, boxed strings, empty/oversized values, invalid names and service IDs, and assert rejection occurs before database access. These tests are added but intentionally not run during the build phase.


### Secret listing and byte-boundary correction (verification pending)

- Secret-name listing now validates service identifiers using the same primitive/canonical boundary as secret writes, deletes and retrieval.
- Secret writes bind the validated service identifier consistently for ownership lookup and persistence.
- NUL-byte validation explicitly checks the actual U+0000 character; regression cases cover NUL bytes and invalid listing identifiers.
- Tests remain deferred to the dedicated verification phase.


### Service identity boundary follow-up

- Service specification updates now validate the service identifier as a primitive safe string before entering the owner-scoped transaction; this also fixes the previously undefined validated-identifier reference in the update lookup.
- Deployment creation applies the same service-identifier validation before any database access and consistently uses the validated identifier for owner-scoped lookup, idempotency lookup, revision allocation, persistence, lifecycle update and audit metadata.
- Regression cases cover boxed strings and coercion-bearing objects, and assert rejection occurs before database access.
- Verification remains pending; the regression tests have been added but intentionally not executed during the build phase.


### Rollback request input boundary (verification pending)

- Rollback requests now validate service IDs and target deployment IDs as primitive safe strings before opening a transaction; caller-provided objects and boxed strings are rejected without coercion.
- Rollback idempotency keys must be primitive strings before trimming or pattern validation. The previous implicit string conversion has been removed to prevent caller-controlled coercion.
- All rollback database lookups, inserts, lifecycle updates and returned service identity use the validated service ID.
- Regression coverage verifies hostile objects, boxed strings, malformed identifiers and non-string idempotency keys are rejected before database access. Tests remain unrun until the dedicated verification phase.


### Native read-only lookup identifier boundary (verification pending)

- Owner-scoped service-revision and deployment listings validate service identifiers as primitive canonical strings before database access.
- Deployment, build, release and event-history lookups validate deployment identifiers; boxed strings and coercion-bearing objects are rejected without invoking conversion hooks.
- Regression coverage asserts malformed identifiers are rejected before any PostgreSQL query. Tests remain deferred to the dedicated verification phase.


### Native project and environment identifier boundary (verification pending)

- Project IDs are validated before audit-history and environment-list/create queries. Environment IDs are validated before service create/list queries.
- Service detail lookup now validates owner and service identity before PostgreSQL access; validated identifiers are consistently used in owner-scoped queries and writes.
- Regression coverage includes boxed strings and coercion-bearing objects and asserts rejection before database access. Tests remain deferred to the dedicated verification phase.

## Native mutation identifier boundary (verification pending)

The native store now validates deployment, release and build identifiers at the start of state-changing operations, before transaction acquisition or database access. Deployment transitions and build cancellation use the validated deployment identifier consistently; release transitions use a validated release identifier; build transitions and artifact recording use a validated build identifier through lease checks, database writes and provenance verification. Invalid primitives, boxed strings and coercion-bearing objects are rejected without invoking caller-defined coercion hooks. Build-cancellation reasons must be strings and are no longer implicitly coerced. Regression tests cover malformed identifiers and assert that no database call occurs. These tests have been added but deliberately remain unexecuted until the dedicated verification phase.

## Native metadata input boundary (verification pending)

Native build-event metadata now requires a plain own-data record with only supported fields; accessors, symbol keys, custom prototypes and unsupported values are rejected without invoking caller-defined getters. Release-transition metadata is restricted to supported fields and primitive string provider/endpoint values, removing implicit string coercion. Provider and endpoint fallback values are read only from health attestations registered by the native provider registry, not from caller-supplied lookalike objects. Deployment-transition metadata is checked as a plain own-data record and bounded before JSON persistence. Regression tests cover accessor, symbol and coercion attacks on build and release metadata. The tests remain unexecuted pending the dedicated verification phase.

## Deployment event metadata cloning boundary (verification pending)

Deployment transition metadata is now recursively cloned into fresh JSON-only data before a transaction is opened. The clone rejects accessors (including nested accessors), symbols, custom prototypes, sparse or extended arrays, cycles, non-finite numbers, executable values and reserved object keys; it bounds nesting, field count, string length and serialized size. Persistence serializes only the cloned data, so caller-defined `toJSON` hooks cannot execute. Regression tests cover `toJSON`, nested getters, cyclic objects and custom prototypes and assert rejection before database access. These tests remain unexecuted until the dedicated verification phase.

## Build worker lease input boundary (verification pending)

Build state transitions and artifact recording now validate and snapshot worker lease inputs before opening a database transaction. Lease records must be plain own-data records with exactly the supported worker identity and lease token fields; worker IDs and tokens are primitive, bounded strings. Accessors, inherited properties, boxed strings and malformed tokens are rejected without invoking coercion hooks. Regression coverage asserts that invalid lease inputs do not reach database access. Tests remain pending the dedicated verification phase.


### Native release and artifact input snapshots (verification pending)

Release-transition metadata and build artifact/provenance records are copied from own data-property descriptors into internal snapshots before validation or transaction acquisition. The store does not read caller-controlled record properties through ordinary property access, preventing proxy `get` traps or changing property behavior from substituting values between validation and persistence. Nested provenance is separately snapshotted and validated. Regression coverage uses proxy records with throwing `get` traps and confirms that invalid descriptor values are rejected without executing those traps or reaching the database. Tests remain unexecuted until the dedicated verification phase.


### Build-event metadata and cancellation reason boundary (verification pending)

Build-event metadata is enumerated and copied from own data-property descriptors before scalar and size validation, avoiding ordinary property reads on caller-controlled records. Owner-requested build cancellation now rejects secret-like reason strings (for example, credential assignments) rather than persisting them into event history. Regression coverage exercises proxy records with throwing `get` traps and secret-like cancellation reasons, asserting rejection before database access. Tests remain deferred to the dedicated verification phase.

## Build cancellation reason boundary (verification pending)

Owner-initiated build cancellation now accepts only a primitive string reason, applies a strict 120-character limit, rejects control characters and common secret-bearing patterns, and persists only the validated value. Invalid values are rejected before opening a database transaction. Regression coverage includes coercive objects, credential-like strings, control characters and oversized reasons. Tests remain unexecuted until the dedicated verification phase.

### Build cancellation reason filter correction (verification pending)

- Corrected the cancellation-reason control-character and credential-pattern checks to use actual regular-expression whitespace/control escapes, so newline, tab, bearer-token and credential-assignment content is rejected rather than accidentally matching literal backslash sequences. The control-character range also includes C1 controls (U+0080–U+009F).
- Removed a redundant second secret-pattern check; the consolidated pre-transaction check remains bounded and fail-closed.
- Extended regression cases to include real newline and tab characters plus credential assignments. Tests have been added but remain unexecuted until the dedicated verification phase.


### Native runtime health-check snapshot boundary (verification pending)

Runtime health-check targets and provider results are copied from own data-property descriptors into fresh internal records before any field is consumed. Target records accept only the documented release, endpoint, health-check path and artifact digest fields; required fields and primitive types are checked on the snapshot. Provider result records likewise accept only health, status, latency and check-time fields. This prevents proxy `get` traps or mutable caller/provider property behavior from changing values between validation and attestation creation. Regression coverage checks proxy-backed targets/results and rejects unsupported target fields. Tests remain unexecuted until the dedicated verification phase.


## Release metadata size and content boundary (verification pending)

Release-transition provider identifiers are bounded printable primitive strings, and runtime endpoints are limited to 2,048 characters and reject control/whitespace characters before URL parsing or transaction acquisition. Release event reasons are limited to 200 characters, reject control characters and secret-like assignments or bearer-token content, and are never implicitly coerced. Regression coverage checks oversized endpoints, newline-bearing endpoints and unsafe/oversized reasons. Tests remain deferred to the dedicated verification phase.


### Native release endpoint and reason bounds (verification pending)

Runtime release endpoints are now limited to 2,048 characters and reject whitespace/control characters (including C1 controls), missing hostnames, credentials, query strings and fragments. Release-event reasons reject C0/C1 control characters, excessive length and common credential-bearing patterns before transaction acquisition. Regression cases cover oversized endpoints, tab/newline-like endpoint content and C1 control characters in reasons. Tests remain deferred to the dedicated verification phase.

## Native runtime health target boundary (verification pending)

Provider-issued runtime health checks now validate release identifiers against a bounded primitive-string format, cap endpoint length, reject control/whitespace characters and require credential-free HTTP(S) endpoints with a hostname and no query or fragment. Health-check paths are bounded and reject traversal segments, encoded dot/slash/backslash forms, query strings, fragments, control characters and backslashes before the provider is invoked. Regression coverage verifies invalid targets are rejected without calling the provider. Tests remain unexecuted until the dedicated verification phase.


## Native provider lookup identifier boundary (verification pending)

The provider registry now validates provider kind and ID types before constructing lookup keys. Runtime health checks require a primitive provider ID matching the registered safe identifier format; boxed strings, coercive objects, malformed values and overlong IDs are rejected before registry lookup or provider invocation. The general registry lookup returns no provider for invalid lookup inputs instead of implicitly coercing them into map keys. Regression tests cover coercion-bearing objects, boxed strings and malformed identifiers. Tests remain deferred to the dedicated verification phase.
