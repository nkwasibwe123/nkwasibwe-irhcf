# N rendering power

N rendering power is the cloud and infrastructure workspace inside the Nkwasibwe IRHCF main dashboard. Its provider-neutral target architecture is:

- **Control plane:** Nkwasibwe IRHCF identity, RBAC, audit events, policy engine and provider registry.
- **Provider adapters:** Render API first; IRHCF-native compute, data, networking, workflow, observability and storage adapters over time.
- **Migration layer:** inventory, dependency graph, export/import adapters, data-integrity verification, cutover approvals and rollback.
- **Execution:** all build/test execution must use an approved isolated runner. A Render web-service free tier does not make Render Sandboxes free.

## Render capability catalogue

The workspace tracks these Render product areas:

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
- POST /api/n-rendering-power/workspaces validates a supplied Render API key against GET /v1/owners and returns workspace IDs/names without saving the key. POST /api/n-rendering-power/connect then verifies the selected workspace and stores the key encrypted using IRHCF_CREDENTIALS_KEY.
- DELETE /api/n-rendering-power/connect removes the encrypted connection only. It does not delete or alter Render resources.
- GET /api/n-rendering-power/inventory reads services, Postgres, Key Value, environment groups, projects and up to 20 projects' environments, Workflows, disks, maintenance records and Blueprints, with bounded cursor pagination (up to 1,000 records per collection).
- GET /api/n-rendering-power/service/:serviceId/deploys reads recent deploy history for a service.
- GET /api/n-rendering-power/service/:serviceId/configuration reads service environment-variable names and secret-file names only; values and file contents are never returned to the browser.
- GET /api/n-rendering-power/env-group/:envGroupId/configuration reads environment-group variable names, secret-file names and linked-service metadata only; values and file contents are never returned to the browser.
- PUT /api/n-rendering-power/env-group/:envGroupId/env-vars/:envVarKey updates one environment-group variable after exact typed confirmation; the value is not stored by IRHCF, returned to the browser or written to audit records.
- GET /api/n-rendering-power/service/:serviceId/routing reads response-header and redirect/rewrite rule metadata; values for authorization/cookie/token/secret/key headers are redacted.
- PUT /api/n-rendering-power/service/:serviceId/env-vars/:envVarKey updates one environment variable after exact typed confirmation and service-workspace verification. The value is sent directly to Render, is not written to IRHCF storage or audit rows, and is not returned to the browser. IRHCF does not automatically trigger a deploy after this update; the owner must separately request a deploy if required.
- GET /api/n-rendering-power/service/:serviceId/events and /domains read service events and custom-domain inventory.
- POST /api/n-rendering-power/service/:serviceId/domains can create an ASCII/punycode custom-domain mapping only after exact typed confirmation and service/workspace verification, but it is blocked by default under the zero-budget policy unless IRHCF_N_RENDERING_POWER_ALLOW_BILLABLE_DOMAIN_CHANGES=true is explicitly enabled after budget approval. The owner must configure DNS with the registrar.
- GET /api/n-rendering-power/postgres/:postgresId/backups reads export metadata and point-in-time recovery availability without returning signed download URLs.
- GET /api/n-rendering-power/disk/:diskId/snapshots reads snapshot metadata without returning short-lived restore keys.
- GET /api/n-rendering-power/automation/runs reads bounded task, flow, task-run and flow-run summaries. Input, result and error payloads are deliberately omitted from this view.
- GET /api/n-rendering-power/audit reads the authenticated owner's last 100 action-audit entries.
- GET /api/n-rendering-power/render-audit reads the last 100 Render workspace audit events, omitting actor email addresses and secret-shaped metadata.
- POST /api/n-rendering-power/service/:serviceId/actions supports deploy (without cache clear), restart, suspend, resume and rollback only after an exact typed confirmation phrase. It verifies service and deploy ownership. Deploy, resume and rollback are blocked for paid or unverified plans unless the owner explicitly enables IRHCF_N_RENDERING_POWER_ALLOW_PAID_OPERATIONS=true after approving a budget. Delete, scaling, billing changes and arbitrary secret-file mutation are not exposed.
- GET /api/n-rendering-power/observability?resourceId=... reads a bounded CPU, memory, HTTP latency (web services only) and logs window for a selected resource.
- The inventory and observability sanitizers remove secret-shaped fields before returning resource data to the browser.
- The browser can export a metadata-only migration manifest. It excludes credentials and does not transfer live data or workloads.

## Security model

- All routes require an authenticated session and fail closed unless the authenticated req.user.id matches HAND_OF_GOD_OWNER_USER_ID.
- The browser never receives the Render API key after connection.
- The backend encrypts credentials with the existing AES-256-GCM secure-credentials module. Connection is refused when IRHCF_CREDENTIALS_KEY is absent.
- Provider calls use a fixed https://api.render.com/v1 origin and a fixed resource-path catalogue. No user-supplied URL is fetched.
- Inventory is read-only; a small allowlist of individually implemented owner-confirmed operations is available. No generic API proxy is exposed. Destructive resource deletion, billing changes, broad networking mutations and arbitrary secret-file changes remain unavailable.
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

The current manifest and browser-side dependency analysis are assessment artifacts only. The analyzer builds a dependency order, flags cycles and unresolved references, and reports blockers; it does not provision targets, export data or transfer workloads. They are not a migration engine. Do not claim a Render resource has been moved until the destination is live, data integrity is verified and the owner approves cutover.

## Cost and availability

Render's own product limits and pricing apply when Render is the provider. The Nkwasibwe deployment budget remains 0 RWF/month unless the owner explicitly authorizes a budget. Do not create paid resources, Sandboxes, disks, database upgrades or extra instances under a zero-budget policy. Build IRHCF-native alternatives using available free/local infrastructure and report any capacity limits honestly.

## Service actions and operational safety

The service action adapter supports deploy, restart, suspend, resume and rollback to a previously successful deploy. Every operation requires the exact typed confirmation phrase. The backend independently checks owner authentication, connected workspace ownership and fixed service/deploy identifiers before sending a fixed Render API request. Rollback is restricted to a deactivated deploy whose service ID matches the selected service; Render performs the final eligibility check, including whether the target previously went live successfully. Automatic deploys remain enabled after rollback; the UI states this behavior before confirmation. Deploy requests do not clear the build cache. Suspend is disruptive and requires a visible warning. Provider acceptance is not proof that a deployment completed; inspect deploy history and service events for final state.

Environment-variable updates are supported for an existing service and environment group. The value is accepted only in the request body, is never returned to the browser, is not written into the audit log, and is not persisted by IRHCF. The owner must type an exact confirmation phrase. Changing an environment variable does not automatically deploy the service. Use the separate deploy action when a new deploy is desired.

Custom-domain operations support add, delete and verify for an existing service, with exact typed confirmation and service/workspace ownership checks. DNS changes at the domain registrar remain the owner's responsibility. Render's API can return HTTP 402 when payment information is required. Custom-domain creation is blocked unless IRHCF_N_RENDERING_POWER_ALLOW_BILLABLE_DOMAIN_CHANGES=true is explicitly configured after reviewing workspace pricing and approving any possible charge. Do not enable this under the current zero-budget policy. A successful API response means Render accepted the request, not that DNS or TLS is fully configured.

The workspace audit viewer reads Render audit events and omits actor email addresses and secret-shaped metadata. IRHCF's own action audit records requested and accepted outcomes. If an audit write fails after Render accepted a provider operation, the response indicates pending reconciliation; the operator must inspect the provider state and reconcile the audit trail rather than repeat an operation blindly.

The API exposes read-only service details, events, routing and configuration, environment-group configuration, Postgres logical-export and point-in-time recovery metadata, disk snapshot metadata, safe Postgres performance summaries (without SQL text or client IP addresses), automation task/flow run summaries, deployment history, shared build source history and secret-safe build configuration inspection, service instance and outbound-IP metadata, one-off job summaries, dedicated IP sets, webhooks and redacted webhook delivery history, registry credential metadata, workspace notification settings, notification overrides, metrics-stream and log-stream configuration metadata, CPU/memory/HTTP-latency metrics and bounded recent logs. Sensitive values (including webhook secrets, webhook destination paths, registry auth tokens, environment values, build commands and build secrets) and task/flow result/input payloads are omitted from summaries. Log text is scrubbed for bearer tokens, key/password assignments, all URLs (including paths and query strings), and PEM blocks. Webhook inventory includes only the destination hostname, never its URL path or query string. Delivery history omits response bodies and error details. Render resource inventory and metadata-only migration manifest remain read-only.

No generic Render API proxy, resource deletion, database restore, disk restore, arbitrary networking mutation, billing change, plan upgrade or automatic traffic cutover is exposed. Provisioning new infrastructure and full live data/workload migration are not implemented. The dependency analyzer identifies migration blockers but does not export database contents, transfer files, provision targets or switch DNS. Every blocker must be resolved and verified before any migration is treated as complete.

## Blueprint validation

POST /api/n-rendering-power/blueprints/validate accepts a bounded render.yaml payload (8 MB maximum) and sends it as multipart form data to Render's validation-only endpoint. It returns the validation result and planned resource summary. It does not create a Blueprint, approve a sync, or change any Render resource. The editor does not persist YAML in browser storage.


## Official Render references

- [Render service types](https://render.com/docs/service-types)
- [Render REST API](https://render.com/docs/api)
- [Render deploys](https://render.com/docs/deploys)
- [Render rollback behavior and eligibility](https://render.com/docs/rollbacks)
- [Render pricing and workspace limits](https://render.com/pricing)

Recheck these provider contracts before adding new write operations; pricing, eligibility and API behavior can change.
