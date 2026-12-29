# N rendering power

N rendering power is the cloud and infrastructure workspace inside the Nkwasibwe IRHCF main dashboard. Its provider-neutral target architecture is:

- **Control plane:** Nkwasibwe IRHCF identity, RBAC, audit events, policy engine and provider registry.
- **Provider adapters:** Render API first; IRHCF-native compute, data, networking, workflow, observability and storage adapters over time.
- **Migration layer:** inventory, dependency graph, export/import adapters, data-integrity verification, cutover approvals and rollback.
- **Execution:** all build/test execution must use an approved isolated runner. A Render web-service free tier does not make Render Sandboxes free.

## Render capability catalogue

The read-only workspace inventory tracks services, Postgres, Key Value, environment groups, projects, workflows, disks, maintenance, blueprints, build sources, webhooks, registry credentials, notification overrides, sandboxes and sandbox groups. Provider permission gaps are reported as unavailable rather than treated as empty resources.\n\nThe workspace tracks these Render product areas:

1. Compute: web services, static sites, private services, background workers, cron jobs, Docker and native runtimes, instance plans and autoscaling.
2. Delivery: Git/image deploys, build pipelines, health checks, zero-downtime deploys, rollback, deploy hooks, PR previews and one-off jobs.
3. Data: PostgreSQL, Key Value, persistent disks, shared filesystems, backups, point-in-time recovery, replicas, high availability and connection pooling.
4. Automation: Workflows, tasks, retries, task runs and disposable Sandboxes.
5. Configuration: environment variables, secret files, environment groups and Blueprint / render.yaml infrastructure-as-code.
6. Networking: private network, internal DNS, service discovery, outbound IPs, IP allowlists, regions, edge caching, custom domains and managed TLS.
7. Operations: application/build/request logs, metrics, health checks, notifications, events, SSH, audit logs and OpenTelemetry export.
8. Security and governance: scoped API keys, workspace roles, MFA, DDoS protection, network isolation, credential rotation and reviewable change approvals.
9. Integrations: public REST API, webhooks, Git providers, container registries and external observability tools.

This catalogue is intentionally broader than the currently implemented adapter. A listed product feature is not represented as operationally integrated until its adapter, authorization, tests and live verification exist.

## Current adapter behavior

- GET /api/n-rendering-power/status reports whether the authenticated owner has a saved Render connection.
- POST /api/n-rendering-power/workspaces validates a supplied Render API key and returns only safe workspace IDs/names; it does not persist the key.
- POST /api/n-rendering-power/connect requires the selected workspace ID when the key exposes multiple workspaces, then stores the key encrypted using IRHCF_CREDENTIALS_KEY.
- DELETE /api/n-rendering-power/connect removes the encrypted connection only. It does not delete or alter Render resources.
- GET /api/n-rendering-power/inventory reads services, Postgres, Key Value, environment groups, projects, Workflows, disks and maintenance records, with bounded cursor pagination (up to 1,000 records per collection).
- GET /api/n-rendering-power/service/:serviceId/deploys reads recent deploy history for a service.
- GET /api/n-rendering-power/observability?resourceId=... reads a bounded CPU, memory, HTTP latency (web services only) and logs window for a selected resource.
- The inventory and observability sanitizers remove secret-shaped fields before returning resource data to the browser.
- The browser can export a metadata-only migration manifest. It excludes credentials and does not transfer live data or workloads.
- The migration workspace can analyze dependencies in the loaded inventory, order resources topologically, and report cycles, ambiguous IDs, missing dependencies and incomplete inventory groups. The generated plan is assessment-only and never provisions or mutates resources.

## Security model

- All routes require an authenticated session and fail closed unless both owner identity settings are present and the authenticated req.user.id matches HAND_OF_GOD_OWNER_DB_USER_ID (the internal PostgreSQL users.id). HAND_OF_GOD_OWNER_USER_ID remains the external platform-owner identity; it is not compared directly with the database principal.
- The browser never receives the Render API key after connection.
- The backend encrypts credentials with the existing AES-256-GCM secure-credentials module. Connection is refused when IRHCF_CREDENTIALS_KEY is absent.
- Provider calls use a fixed https://api.render.com/v1 origin and a fixed resource-path catalogue. No user-supplied URL is fetched.
- Resource inventory is read-only in this integration. Deploy, suspend, delete, secret mutation, billing and networking changes are not exposed as generic proxy operations.
- Do not put Render credentials in Git, browser storage, logs, task prompts, or migration manifests. Prefer a scoped API key with the minimum permissions needed.
- Rotate any credential that may have been exposed. Keep owner verification tied to the server-authenticated account record.

## Migration to IRHCF

The migration workflow is deliberately staged:

1. Discover resource inventory and dependencies.
2. Map each provider resource to a tested IRHCF-native capability or compatible open-source component.
3. Export source and permitted data while excluding secrets.
4. Provision the target only after capacity, security and zero-cost policy checks.
5. Restore and verify data integrity, functional parity, load, recovery and security.
6. Require explicit owner approval for traffic/DNS cutover and keep a tested rollback path.

The current manifest and dependency-aware plan are assessment artifacts only. The dependency graph is derived from the sanitized inventory already loaded in the browser; it does not call provider mutation endpoints. It is not a migration engine. Do not claim a Render resource has been moved until the destination is live, data integrity is verified and the owner approves cutover.

## Cost and availability

Render's own product limits and pricing apply when Render is the provider. The Nkwasibwe deployment budget remains 0 RWF/month unless the owner explicitly authorizes a budget. Do not create paid resources, Sandboxes, disks, database upgrades or extra instances under a zero-budget policy. Build IRHCF-native alternatives using available free/local infrastructure and report any capacity limits honestly.
