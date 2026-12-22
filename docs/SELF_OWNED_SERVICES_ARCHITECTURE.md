# Nkwasibwe IRHCF — Self-Owned Services Architecture

## Mission
Replace paid third-party capabilities with services owned and operated by IRHCF wherever technically and legally feasible. The target is a zero-RWF monthly policy for optional infrastructure and APIs. This is a design plan, not a claim that hosting, electricity, devices, bandwidth, domains, or storage can universally be made free.

## Non-negotiable operating rules
1. No paid API, model endpoint, cloud resource, subscription, or usage-based service is called by default.
2. Sandbox execution remains disabled under the current 0 RWF/month budget. Never create a paid microVM as a fallback.
3. Every provider adapter declares cost class, local/offline alternative, data handling, quota, and availability.
4. If only a paid capability can satisfy a request, report it as blocked/deferred and queue it. Never silently call a paid provider.
5. Prefer local execution, open-source software, user-owned hardware, and free tiers within their terms and quotas.
6. A capability is not available merely because an adapter or environment variable exists. Require a working test and observable evidence.
7. Candidate generation is separate from production deployment. Production changes require review, explicit authorization, backups, and rollback.

## Service families to own

| Family | IRHCF-owned direction | Replacement target | Limitations |
|---|---|---|---|
| AI and agents | Local model gateway, model registry, quantized open models, routing and orchestration | Paid text/reasoning APIs | Needs suitable hardware, RAM, storage and model licenses |
| Search and research | SearXNG where feasible, permitted crawling, local full-text/vector index and source evaluation | Paid search APIs | Reach and quality depend on public sources and network |
| Software factory | Local code workspace, builds, tests, static analysis, patch generation and approvals | Paid coding agents/build minutes | Mock tests are not secure isolation; paid Sandbox remains off |
| Media | FFmpeg and local image/audio/video pipelines; open speech models | Paid conversion/editing APIs | Generative workloads may need GPU resources |
| Storage and data | Local file service, database, compression, deduplication, export and backup tooling | Paid storage APIs | Off-device backups require separate media or service |
| Communication | Internal messaging, notifications, realtime gateway and file transfer | Paid messaging SaaS | SMS, phone, email and push delivery may have network fees |
| Identity and security | Local identity, sessions, roles, audit logs, secrets and recovery | Paid identity SaaS | External verification channels may cost money |
| Automation | Internal queue, scheduler, retries, workflow state and monitoring | Paid workflow SaaS | Free hosting does not guarantee uptime |
| Analytics | Local metrics, logs, traces, health checks and quota ledger | Paid monitoring SaaS | Retention is limited by storage |
| Commerce | Internal ledger, orders, invoices and reconciliation | Paid commerce platform features | Real payment rails have fees; never simulate settlement |
| Maps | OpenStreetMap data and local geocoding/routing where feasible | Paid map APIs | Data licenses and resource limits apply |
| Email and domains | Templates, local preview, queue and export | Paid email APIs | Sending mail and owning domains generally cannot be self-created for free |
| Speech and language | Local STT/TTS and Kinyarwanda datasets/evaluation | Paid speech APIs | Quality and compute vary |

## Shared provider policy
All external execution must pass one policy decision point before any network call. Each provider declares: costClass (free_local, free_quota, paid, unknown), localAlternative, requiresNetwork, quotaPolicy, dataPolicy, verified status, and fallback.

Default decisions:
- free_local: allow within local resource limits.
- free_quota: allow only while a known quota remains and terms permit; stop at quota.
- paid: deny unless the owner explicitly changes the budget and approves the action.
- unknown: deny until reviewed.

The policy must be enforced in the shared provider gateway, not only in UI controls. Tests must prove blocked providers are never contacted.

## Self-building lifecycle
1. Inventory current code and deployed evidence.
2. Identify a specific paid dependency and its actual use.
3. Evaluate a local/open-source replacement, hardware needs, license and threat model.
4. Implement behind an adapter and feature flag.
5. Run unit, integration, regression, security, resource and offline tests.
6. Measure RAM, CPU, storage, latency and quota behavior.
7. Register as available only after evidence is recorded.
8. Keep candidates unpublished until reviewed and explicitly approved.
9. Deploy only with rollback and post-deployment verification.
10. If resources or free quota run out, pause and resume later without paid fallback.

## Delivery order
### Phase 0 — Protect the zero budget
- Backend and runner execution gates default off.
- Add a shared provider policy blocking paid and unknown providers before network access.
- Test that blocked providers receive zero outbound calls.
- Record cost and quota decisions in an audit ledger.

### Phase 1 — Local foundations
- Reconcile the capability registry with real adapters and deployment checks.
- Verify database, file storage, local transcription, FFmpeg and local model readiness.
- Add a resource manager checking CPU, memory, disk and queue depth.

### Phase 2 — High-leverage replacements
- Local search and indexing.
- Local AI gateway and model registry.
- Local software build/test pipeline without claiming microVM-grade isolation.
- Media processing using installed open-source tools.

### Phase 3 — Platform-owned services
- Internal notifications, job queue, scheduler, observability, file service and identity.
- Commerce ledger and payment-provider boundary; do not pretend settlement is free.
- Communication and collaboration services.

### Phase 4 — Continuous improvement
- Discover missing capabilities from failed/deferred tasks.
- Propose local implementations and estimate resources.
- Build candidates only when a safe, genuinely zero-cost execution environment exists.
- Run tests, security review and regression checks.
- Require human approval for production changes.

## Evidence required for each capability
Record implementation/adapter version; cost class; license/source; hardware/runtime requirements; tests and results; production health evidence and timestamp; resource use and limits; security/privacy review; rollback path; and status (planned, building, testing, available, degraded, blocked, retired).

## Honest limits
Software cannot manufacture free electricity, internet connectivity, compute, durable off-device backups, phone/SMS delivery, domain ownership, or payment-network settlement. IRHCF can own its orchestration, logic, interfaces, local models, processing pipelines and ledgers while using free resources within their terms. High-compute capabilities may remain unavailable until suitable hardware exists. Perpetual self-building is an aspiration implemented as resumable, budget-aware incremental work, not a guarantee of perpetual operation.