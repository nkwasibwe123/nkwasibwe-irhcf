# Nkwasibwe IRHCF — 24/7 Device-Independent Runtime and Hardware Blueprint

Status: architecture target and implementation checklist. This document is not a claim that redundant physical hardware, an always-on hosting contract, or disaster-recovery site has already been provisioned.

## Product objective

Nkwasibwe IRHCF should be reachable from phones, tablets, desktops, browsers, and future native clients without depending on any one client device. The backend owns identity, policy, orchestration, provider access, durable tasks, storage metadata, and worker scheduling. Clients are replaceable interfaces.

The target is continuous service with automatic recovery from process and component failures. No software can guarantee uninterrupted operation when every available host, network path, power source, or data copy is unavailable. The platform must expose degraded/unavailable states honestly rather than fabricate success.

## Device-independent software layers

1. **Client layer** — responsive web and native clients communicate over authenticated HTTPS/SSE or a documented API. No model keys, provider SDK credentials, or durable business logic belong on the phone.
2. **API/control plane** — Node.js application, authentication, rate limits, authorization, capability catalog, policy and audit.
3. **Execution plane** — the existing AdapterRegistry, ExecutionEngine, provider quota pool, cost policy, and Universal AI facade. Keep one provider registry and one execution policy path. All text model calls, including local inference, must pass through this path.
4. **Durable work plane** — PostgreSQL-backed task records and queues, idempotent task handlers, retries, leases/locks, checkpoints, and worker supervision. A restart must not silently lose accepted work.
5. **Data plane** — encrypted native file storage where enabled, PostgreSQL metadata, backup/restore, key rotation, integrity checks, and documented retention.
6. **Integration plane** — optional search, email, payment, cloud, source control, and hardware/device integrations behind capability adapters. Each integration has independent readiness, permissions, quotas, and cost classification.
7. **Observability/security plane** — liveness/readiness, structured logs, metrics, audit events, alert hooks, secret rotation, dependency health and incident diagnostics.

## Chat streaming transport validation

The production `/api/chat` route now uses the shared `backend/core/chat-http-transport.js` SSE writer. Its HTTP integration tests verify event framing, response headers, ready/delta/final sequences, structured error events, and safe handling of ended/disconnected responses. These tests validate the transport layer only; they do not yet claim that a real authenticated `/api/chat` request has completed against PostgreSQL and the full agent runtime.

## Production chat route integration test

The CI integration tests boot the actual backend server against PostgreSQL, create temporary test accounts through `/api/register`, and send requests to the real `/api/chat` route. They verify missing-token rejection, database-backed JWT identity resolution, JSON and SSE fail-closed behavior when no eligible model exists, and successful JSON plus streamed responses through a controlled local OpenAI-compatible mock endpoint. No external model API, provider credential, or paid service is used. The mock validates the adapter and route contract, not actual model quality, throughput, GPU acceleration, or production hardware.

## Hardware abstraction

The application must not require a particular handset, CPU vendor, GPU model, or cloud vendor.

- **Minimum server profile (development/small pilot):** Linux x86-64 or ARM64 host, supported Node.js LTS runtime, PostgreSQL, persistent encrypted storage, network connectivity, and enough memory/CPU for API and worker workloads. Local model inference is optional and sized separately.
- **AI inference profile:** CPU inference can work with small/quantized models but may be slow; GPU acceleration is optional and model/runtime-specific. Hardware acceleration must be detected, not assumed. If unavailable, use an eligible verified free provider or return a clear unavailable response.
- **Storage profile:** persistent disk with capacity monitoring, integrity checks, backup destination and restore tests. Ephemeral container filesystems are not durable storage.
- **Power/network profile:** for self-hosted continuous operation, provide stable power, UPS where appropriate, cooling, router/network redundancy and physical security. These are physical requirements, not software features.
- **Multi-node target:** separate API, worker, database, and inference roles as load requires. Use health-checked routing and durable shared state; do not rely on in-process memory as the source of truth.
- **Hardware connectors:** USB, Bluetooth, camera, microphone, sensors, printers, and device controls require a specific supported OS/driver, explicit user permission, and a local bridge when accessed from a remote server. Never claim universal hardware control.

## Self-hosted single-host bootstrap

A portable, no-paid-hosting starting point is included:

- `backend/Dockerfile` builds the Node.js API as a non-root container.
- `docker-compose.self-hosted.yml` runs the API and PostgreSQL with persistent database storage, restart policies, database health dependency, a readiness probe, and a loopback-only published port by default.
- `.env.self-hosted.example` contains placeholders only; `.gitignore` excludes the real local environment file.

On a Linux machine with Docker Engine and the Compose plugin installed:

```sh
cp .env.self-hosted.example .env.self-hosted
# Replace POSTGRES_PASSWORD and JWT_SECRET with separate outputs from:
openssl rand -hex 32
docker compose --env-file .env.self-hosted -f docker-compose.self-hosted.yml config
docker compose --env-file .env.self-hosted -f docker-compose.self-hosted.yml up -d --build
docker compose --env-file .env.self-hosted -f docker-compose.self-hosted.yml ps
```

The API binds to `127.0.0.1:3000` by default. Do not expose it directly to the public internet; configure a TLS reverse proxy and firewall first. This stack is a single-host recovery baseline, not high availability. It does not install or download a language model, enable a paid provider, provision physical hardware, or guarantee 24/7 uptime. A local model endpoint must be configured separately and must satisfy the strict zero-cost policy.

### Automatic container-health recovery on Linux

Docker restart policies recover a process that exits, but Docker does not automatically restart a container merely because its health check reports `unhealthy`. A host-level systemd timer is included for the single-host Compose setup. It checks the backend container once per minute, asks Compose to recreate a missing or stopped backend, and restarts a backend explicitly marked `unhealthy`. It does not restart a container whose health is still `starting`, and it refuses to treat a missing health check as healthy.

Install and enable the watchdog after installing the main Compose unit:

```sh
sudo install -m 0644 deploy/systemd/nkwasibwe-irhcf-watchdog.service /etc/systemd/system/nkwasibwe-irhcf-watchdog.service
sudo install -m 0644 deploy/systemd/nkwasibwe-irhcf-watchdog.timer /etc/systemd/system/nkwasibwe-irhcf-watchdog.timer
sudo systemctl daemon-reload
sudo systemctl enable --now nkwasibwe-irhcf-watchdog.timer
sudo systemctl list-timers nkwasibwe-irhcf-watchdog.timer
```

The watchdog script expects the repository at `/opt/nkwasibwe-irhcf` and the standard `.env.self-hosted` and `docker-compose.self-hosted.yml` files. Its root, env-file, and Compose-file paths can be overridden with `IRHCF_ROOT_DIR`, `IRHCF_ENV_FILE`, and `IRHCF_COMPOSE_FILE`. It is a recovery aid, not high availability: repeated failures still require logs and operator diagnosis, and it cannot repair a failed host, Docker daemon, database volume, power supply, or network.

### Start the self-hosted stack at Linux boot

A systemd unit template is included at `deploy/systemd/nkwasibwe-irhcf-compose.service`. After cloning the repository to `/opt/nkwasibwe-irhcf`, creating `.env.self-hosted`, and validating the Compose configuration, an administrator can install it:

```sh
sudo install -m 0644 deploy/systemd/nkwasibwe-irhcf-compose.service /etc/systemd/system/nkwasibwe-irhcf-compose.service
sudo systemctl daemon-reload
sudo systemctl enable --now nkwasibwe-irhcf-compose.service
sudo systemctl status nkwasibwe-irhcf-compose.service
```

This only wires boot/start/stop on a Linux host that already has Docker Engine and Compose installed. Docker's `restart: unless-stopped` policy handles container-process exits while the daemon is running. It does not recover from a failed host, failed disk, lost power, or network outage; those require independent physical infrastructure and tested backups.

A separate health watchdog is also included. Install and enable its timer after the Compose service:

```sh
sudo install -m 0644 deploy/systemd/nkwasibwe-irhcf-watchdog.service /etc/systemd/system/nkwasibwe-irhcf-watchdog.service
sudo install -m 0644 deploy/systemd/nkwasibwe-irhcf-watchdog.timer /etc/systemd/system/nkwasibwe-irhcf-watchdog.timer
sudo systemctl daemon-reload
sudo systemctl enable --now nkwasibwe-irhcf-watchdog.timer
systemctl list-timers nkwasibwe-irhcf-watchdog.timer
```

The watchdog checks the backend container once per minute and asks Compose to start a missing/stopped container or restart one Docker reports as unhealthy. It deliberately does not restart a container whose health state is merely `starting` or unknown. CI tests this decision logic.

## Self-hosted hardware inventory

Before selecting or purchasing any server hardware, run the read-only inventory script on the intended Linux host:

```sh
bash scripts/nkwasibwe-irhcf-host-diagnostics.sh
```

It reports OS/architecture, logical CPU count, total RAM, free root-disk space, Node.js, Docker/Compose, systemd availability, and detectable NVIDIA/AMD GPU tooling. It makes no changes and contacts no external APIs. It is a capability inventory only: it does not benchmark inference, prove GPU compatibility, verify power/network redundancy, or authorize a purchase. CI executes the script to keep it operational.

## 24/7 recovery and failure domains

- The current WorkerSupervisor restarts stopped in-process workers with bounded exponential backoff. This covers worker lifecycle inside one running Node process only.
- Graceful shutdown must stop accepting new HTTP work, stop all supervised workers, wait for worker shutdown, then close shared database connections.
- A process supervisor/container orchestrator is still needed to restart a crashed Node process.
- A health checker/load balancer is needed to remove unhealthy instances.
- High availability requires at least two independent application failure domains and a database topology with tested failover; a single free-tier host or single database is not high availability.
- Durable jobs must be safe to replay. Use idempotency keys, transactional enqueue/claim, leases, bounded retries, dead-letter/review states, and checkpointed progress.
- Backups must be encrypted, isolated from the primary host, monitored, and periodically restored in tests. A backup that has never been restored is unverified.
- If a dependency is unavailable, keep unrelated capabilities available where safe; clearly mark degraded functions and retry only within bounded policies.

## Zero-cost and safety constraints

- Development and operation default to no-charge local/self-hosted/open-source resources wherever feasible.
- Never enable a paid API, model, server, domain, storage plan, GPU, network service, or CI runner without explicit prior owner approval.
- A cloud API key is not proof of a free entitlement. Cloud inference is eligible only when its free quota and terms have been explicitly verified and the budget gate permits it.
- The Universal AI facade's `zeroCostOnly` path must exclude paid providers even if a separate paid budget is configured.
- No credentials in client bundles, source control, logs, or chat messages.
- No untrusted code execution on the production host as a fallback for an unavailable sandbox.

## Operational targets to implement and verify

These are engineering targets, not currently achieved service-level guarantees:

| Area | Target |
| --- | --- |
| Process recovery | External supervisor restarts a crashed API/worker process |
| Worker recovery | Bounded exponential restart and visible worker health |
| Job durability | Accepted task survives API process restart |
| Idempotency | Replayed jobs do not duplicate irreversible actions |
| Data protection | Encrypted backups with scheduled restore drills |
| Dependency failure | Capability-specific degraded state, not whole-platform false success |
| Deployment | Health-checked rollout and rollback, with explicit owner approval |
| Security | Least privilege, secret rotation, audit trail, tested recovery |

## Implementation status and honest boundary

Implemented in the current branch: server-side provider adapters, central execution engine, strict zero-cost eligibility checks, durable task infrastructure, worker supervisor, graceful process shutdown, native storage/backup building blocks, and backend tests for provider routing and worker lifecycle.

Still requiring implementation or external validation before claiming production-grade 24/7 availability:
- authenticated `/api/chat` soak/load testing and inference benchmarks on actual supported hardware; current PostgreSQL-backed HTTP integration tests boot the production server, register test accounts, verify missing-token rejection and fail-closed no-provider behavior, and complete both JSON and SSE chat turns through a controlled local OpenAI-compatible mock endpoint;
- external process supervision and health-check wiring for the actual deployment target;
- multi-instance coordination and database failover;
- backup restore drills and recovery-time measurements;
- load, soak, chaos, and security testing;
- a real self-hosted hardware inventory and measured inference performance;
- a separately approved hosting/network/power plan if continuous availability is required beyond existing free resources.

Do not merge, deploy, provision paid infrastructure, or purchase hardware as part of this blueprint without explicit approval.
