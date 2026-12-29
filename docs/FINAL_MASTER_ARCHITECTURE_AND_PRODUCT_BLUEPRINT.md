# Nkwasibwe IRHCF — Final Master Architecture and Delivery Blueprint

**Status:** authoritative target architecture and evidence-based delivery plan. This document is not a claim that every target capability is already implemented or production-ready.
**Budget constraint:** owner-funded platform spend is 0 RWF/month unless the owner explicitly approves a specific exception in advance.
**Baseline:** repository `main`, reviewed 2026-12-29.

## 1. Product mission and engineering rules

Nkwasibwe IRHCF is a modular, mobile-first AI technology ecosystem. It combines an assistant and orchestration core with research, software production, knowledge management, media, collaboration, commerce, infrastructure and specialist domain modules.

The system is one product with multiple independently deployable capabilities—not one giant process and not one model that is trusted to do everything.

Non-negotiable rules:

1. Evidence before claims: distinguish designed, implemented, configured, available, tested and production-verified.
2. Zero-cost by default: unknown or paid providers, quotas, resources and automatic upgrades are denied. A provider key alone is not permission to spend.
3. Least privilege: every user, agent, worker, integration and service receives only the access needed for its task.
4. Human approval for high-impact actions: money movement, external publication, production deployment, destructive data changes, credential changes and permission expansion.
5. Durable operations: long tasks persist state, checkpoints, leases, attempts, audit events and artifacts.
6. Failure isolation: a failed provider or module must not take down unrelated services. Use timeouts, bounded retries, circuit breakers, queues and graceful degradation.
7. Reversible change: production releases require tests, review, deployment evidence, monitoring and rollback.
8. Original implementation: learn from public product capabilities; do not copy proprietary code, branding, private APIs or bypass controls.
9. Privacy: private user data is not a public-search index. Sensitive data is minimized, encrypted and permission-scoped.
10. No false autonomy: an agent's plan or generated code is not proof of execution, correctness or successful deployment.

## 2. Target architecture

```mermaid
flowchart TB
  U[Users / Teams / Organizations] --> UI[Universal Web and Mobile Interface]
  UI --> EDGE[API Gateway / Auth / Rate Limits]
  EDGE --> CORE[Central Intelligence and Policy Orchestrator]
  CORE --> ROUTER[Model and Tool Router]
  CORE --> PLAN[Planner and Durable Task Engine]
  CORE --> MEM[Memory and Knowledge Services]
  CORE --> AGENTS[Specialist Agent Teams]
  CORE --> CATALOG[Capability and Integration Registry]
  PLAN --> QUEUE[Durable PostgreSQL Task Queue]
  QUEUE --> WORKERS[Independent Background Workers]
  WORKERS --> SANDBOX[Isolated Candidate Sandbox]
  SANDBOX --> VERIFY[Tests / Security / Independent Verification]
  VERIFY --> GATE[Policy and Human Approval Gates]
  GATE --> RELEASE[Release / Deployment / Rollback]
  CORE --> SEARCH[Research and Universal Search]
  CORE --> FACTORY[Software Factory and CodeForge]
  CORE --> MEDIA[Media Studio]
  CORE --> SOCIAL[Communication and Communities]
  CORE --> COMMERCE[Marketplace and Venture Engine]
  CORE --> NET[N-Internet and Device Nodes]
  CORE --> SCI[Science and Education]
  CORE --> OBS[Audit / Metrics / Logs / Alerts]
  MEM --> DATA[(PostgreSQL / Object Storage / Search Index)]
  SEARCH --> SOURCES[Approved Public Sources and APIs]
  RELEASE --> OBS
```

### 2.1 Service boundaries

- **Identity and API edge:** authentication, sessions, authorization, rate limiting, request validation and API versioning.
- **Central intelligence:** intent classification, planning, policy decisions, routing and response synthesis. It coordinates; it is not a single point of failure for storage or independent services.
- **Task platform:** durable task records, queue claiming, leases, checkpoints, retries, cancellation, progress and result verification.
- **Agent runtime:** role registry, capability-scoped assignments, bounded concurrency, independent review and audit.
- **Capability registry:** one source of truth for capability owner, contract, dependencies, status, provider, quota class, permissions, tests and evidence.
- **Data platform:** PostgreSQL for transactional state; bounded object storage for files; search/semantic indexes as separately managed projections.
- **Integration gateway:** provider adapters, OAuth scopes, webhooks, secret references, quotas and provider health.
- **Operations plane:** health, logs, metrics, alerts, backups, migration checks, release evidence and rollback.

Each service must expose a health/readiness contract and a versioned API. Optional modules must fail independently and return an explicit unavailable state.

## 3. Capability maturity and status vocabulary

Every feature in UI, API and registry must use the same lifecycle:

- `planned`: specified but not implemented.
- `implemented`: source code exists; live dependencies may be absent.
- `configured`: required settings are present; this is not proof of a successful request.
- `available`: dependency health and policy gates currently permit use.
- `tested`: automated and integration tests passed for the declared scope.
- `production_verified`: a real deployed user journey passed and its output was inspected.
- `degraded`: feature is partially available with stated limitations.
- `blocked`: a required credential, approval, quota, provider, infrastructure or security condition is missing.
- `disabled`: deliberately switched off by policy or owner.

Do not mark a capability `available` merely because an environment variable exists. Every status response should include a safe reason, checked-at time, evidence/test reference and next action where applicable. Never return secret values.

## 4. Central Intelligence and model routing

Required components:

1. Intent understanding and language detection (Kinyarwanda and English first; extensible language support).
2. Request clarification only when an essential ambiguity blocks safe execution.
3. Planning and dependency graph generation.
4. Capability lookup and preflight checks.
5. Model routing based on task type, quality, privacy, latency, current health and cost eligibility.
6. Tool registry with typed schemas and per-user permission checks.
7. Context and memory selection with source/provenance labels.
8. Execution supervision, cancellation and deadlines.
9. Independent output evaluation and evidence verification.
10. Recovery and user-facing explanation.

Routing rules:

- Use a deterministic policy layer before calling a model or tool.
- In zero-cost mode, block paid/unknown providers and exhausted or unverified quotas.
- Do not automatically switch to a paid provider after a free provider fails.
- Keep secrets server-side and redact them from logs and prompts.
- Provider failures should produce bounded retries and then a clear degraded/unavailable response.
- The router must not infer consent to access private files, accounts or external services.

## 5. Autonomous Agent Workforce

Agents are specialized workers, not independent administrators. Each role declares: purpose, accepted task types, allowed tools, data scopes, maximum concurrency, timeout, budget class, output schema, verification method and escalation rules.

Departments:
- Executive planning and operations.
- Research, source verification and knowledge extraction.
- Product, architecture, frontend, backend, database, DevOps, mobile, QA and security engineering.
- Business discovery, market analysis, product, marketing, sales and support.
- Media, education, science, data, documentation and localization.
- Infrastructure, compliance and incident response.

Execution sequence:

`request → preflight → plan → assign → execute → independent review → integrate → verify → approval → release → monitor`

Agents may propose code or actions. They may not grant themselves permissions, change spend policy, reveal secrets, approve their own high-impact work, or publish/deploy without the required gate. Parallelism must be bounded by actual capacity, not a target agent count.

## 6. Universal Search and Knowledge

Search domains: web, news, public entities, companies, products, images, videos, maps/places, academic/scientific sources, software/developer documentation and user-authorized files.

Search result contract:
- title, canonical URL, source/domain, publication/update date where available;
- snippet and content type;
- retrieval time and freshness;
- relevance and source-quality signals;
- claims with citations and uncertainty;
- deduplication and entity-resolution confidence.

Entity resolution must not merge people or organizations solely by matching names. Private files and personal information remain within their authorized user/team scope. Search must respect robots, API terms, rate limits, copyright and access restrictions.

Knowledge records store provenance, owner, permissions, version, source date, confidence and expiry/recheck policy. Stale or contradicted knowledge must be marked and refreshed rather than silently treated as current fact.

## 7. Software Factory and CodeForge

Software Factory workflow:

1. Convert request into requirements and acceptance criteria.
2. Inspect the existing repository and avoid duplicate infrastructure.
3. Produce architecture, dependency map and threat model.
4. Create an isolated branch and candidate patch.
5. Run lint, syntax, unit, integration, regression, accessibility and security checks appropriate to the project.
6. Inspect generated artifacts and verify expected files.
7. Produce a reviewable pull request with evidence and rollback notes.
8. Deploy only after required owner approval.
9. Run live smoke tests, inspect actual output and monitor.
10. Roll back when release health fails.

CodeForge is a future native Git collaboration product: repositories, branches, commits, pull requests, reviews, issues, workflows, releases, registries, webhooks, access control, secrets, audit and recovery. GitHub integration is not itself a native CodeForge implementation. Do not advertise CodeForge as complete until its own Git storage/protocol, authentication, collaboration, CI, registry and recovery journeys are implemented and tested.

## 8. Google and external ecosystem integrations

Google services are separate integrations with separate scopes, quotas, API enablement, consent and sometimes billing. Implement an integration catalog for Google Sign-In, Gmail, Drive, Docs, Sheets, Slides, Calendar, Meet, Maps and YouTube. Each connector must document:
- official API and supported operations;
- OAuth scopes and least-privilege consent;
- redirect URI and verified app requirements;
- quota and billing implications;
- token encryption, refresh, revocation and audit;
- sandbox/test and production verification.

Google Sign-In is distinct from Workspace data access. Secure account linking must verify control of both identities before merging accounts. Existing email/password users must not be silently merged with Google identities.

## 9. N-Internet

N-Internet is a private overlay/network and node-management product, not a replacement for global physical internet infrastructure. Required capabilities: node enrollment, device identity, public-key authentication, revocation, peer configuration, private DNS, service discovery, health, policy-based routing, offline sync and audit.

Default-deny network access. Nodes must have explicit owners and scopes. Test enrollment, peer connectivity, revocation, key rotation and recovery on at least two independently controlled nodes before claiming network readiness. WireGuard or other transport availability depends on real device/network configuration.

## 10. Cloud, workers and secure sandbox

Cloud platform capabilities include hosting, databases, bounded object storage, backups, background workers, cron, workflow scheduling, monitoring and deployment management. Use independent workers for long-running tasks; keep user-facing web processes responsive.

Untrusted code must never execute on the production API host. Sandbox network egress is denied by default; secrets are not mounted unless narrowly required and approved. Apply CPU, memory, time, storage and concurrency limits. Verify runner health and isolation before enabling execution. If the free runner is unavailable, return blocked and use static checks only.

Render Free resources can sleep, have limited compute and are not unlimited durable storage. Do not create new services or upgrade plans without explicit approval. Existing deployment is not proof of all modules running.

## 11. Wealth, commerce and venture engine

Modules: opportunity research, market analysis, business planning, product discovery, venture project tracking, marketing content, sales CRM, customer support, analytics and internal finance reporting.

Financial safety:
- research and scenario analysis are allowed without moving money;
- maintain a double-entry or otherwise reconciled internal ledger for platform transactions;
- distinguish simulated/test payments from live settlement;
- never store raw card credentials;
- use official regulated payment providers for real settlement;
- require explicit confirmation for purchases, payouts, refunds, transfers, advertising spend and contracts;
- display fees, currency, provider, status and reconciliation evidence;
- never promise revenue or investment returns.

## 12. Media, communication, education, science and hardware

- **Media Studio:** asset library, rights/provenance, timeline, tracks, edit operations, render queue, export verification and resource limits. AI generation requires a real eligible provider/model.
- **Communication:** profiles, privacy, friends, messages, groups, reports, blocks, moderation and notifications. Calls require tested realtime infrastructure and device permissions.
- **Education:** learning plans, lessons, exercises, assessments, progress and source-backed explanations.
- **Science:** reproducible research records, datasets, citations, methods, uncertainty and peer-review workflow.
- **Robotics/hardware:** device registry, signed commands, telemetry, safety interlocks, simulation and explicit physical-action confirmation. Never issue hazardous physical commands based only on unverified model output.

## 13. Security, privacy and governance

Baseline controls:
- secure password hashing, session/token lifecycle and revocation;
- OAuth state, nonce, PKCE and exact redirect/origin validation;
- verified email recovery with expiring single-use tokens and anti-enumeration;
- passkeys/WebAuthn where implemented;
- encryption in transit and at rest, key rotation and server-side secret storage;
- tenant/user-level authorization on every data access;
- CSRF/CORS, input validation, output encoding and rate limits;
- audit trails for authentication, permissions, financial and administrative actions;
- dependency and secret scanning;
- backups and tested restoration;
- prompt-injection defenses and untrusted-source isolation;
- data export, retention and deletion controls.

Biometric matching should remain in the device OS/hardware through platform authenticators. Do not collect raw fingerprints, face templates or voiceprints as server-side login secrets.

## 14. Reliability and operations

Every critical service needs:
- liveness and readiness endpoints;
- structured, redacted logs;
- request/task correlation IDs;
- metrics for latency, error rate, queue age, retries, provider health and resource use;
- bounded retries with exponential backoff and jitter;
- idempotency for retried mutations and webhooks;
- database migrations with rollback/forward-repair strategy;
- backup/restore drills;
- incident runbooks and owner alerts;
- graceful degradation when optional providers are down.

The PostgreSQL-backed Task Engine is the durable task source of truth. Workers must use leases and ownership checks; stale workers must not overwrite newer results. A task is complete only when its declared output passes independent verification.

## 15. Delivery roadmap and gates

### Phase 0 — Baseline and blockers
Inventory code, routes, tables, environment keys, services, tests and real deployed behavior. Fix authentication, account recovery, task execution and provider status truthfulness. No new paid infrastructure.

**Exit gate:** account registration/login works end-to-end; Google sign-in either passes with valid owner-configured credentials or displays a precise blocked reason; recovery is enabled only with a verified zero-cost sender; health and task APIs have live evidence.

### Phase 1 — Reliable core
Harden API gateway, identity, task engine, worker supervision, capability registry, audit and observability. Add end-to-end smoke tests and documented rollback.

**Exit gate:** real task survives restart, reports progress, retries safely, can be cancelled, persists artifacts and only completes after verification.

### Phase 2 — Research and knowledge
Unify search providers, citations, provenance, file search, knowledge library and freshness checks.

**Exit gate:** source-backed research journey passes with citations, permissions and stale-source handling.

### Phase 3 — Software Factory
Complete repository inspection, branch/PR workflow, candidate verification, secure sandbox readiness and release gates.

**Exit gate:** build/test/repair/review flow produces an inspected artifact and a human-approved deploy with rollback evidence.

### Phase 4 — Agent workforce
Connect role registry to durable task dispatch, bounded worker execution, independent review and transparent progress.

**Exit gate:** multi-agent task completes with per-agent evidence, no duplicate dispatch and no privilege escalation.

### Phase 5 — Product modules
Deliver media, social, market, education, science and N-Internet as separate MVPs with end-to-end acceptance tests.

**Exit gate:** each module has its own production-verified user journey and operational owner.

### Phase 6 — Native CodeForge and cloud expansion
Only after the core is stable, build native Git hosting and additional cloud primitives. Prefer integration over rebuilding expensive infrastructure when official APIs are safer and cheaper.

**Exit gate:** protocol, storage, identity, collaboration, CI, registry, backup and recovery all pass tests.

### Phase 7 — Continuous discovery and improvement
Research capability gaps, propose changes, implement candidates, benchmark and test them. Keep human review for merge, release, external publication and spend.

**Exit gate:** a complete evidence-backed improvement cycle can be repeated and rolled back without autonomous production mutation.

## 16. Zero-cost policy and resource guardrails

- Keep `IRHCF_ZERO_COST_MODE=true`.
- Keep paid AI and spend-guard readiness disabled unless metering, atomic reservation, reconciliation and hard-stop behavior are production-verified and explicitly approved.
- Do not infer free access from a trial, promotional credit, API key or provider marketing.
- Confirm provider quota, terms, billing status and intended use before enabling any free-quota adapter.
- No paid Render plan, sandbox, database, storage, API, domain, SMS, email or payment operation without explicit prior approval.
- When capacity is exhausted, queue, degrade or block. Never silently spend.
- Report external costs that may still apply to the user, such as mobile data, electricity, device costs or regulated payment-network fees.

## 17. Current repository evidence and known gaps (2026-12-29)

Existing source foundations found in the repository include:
- PostgreSQL-backed persistent task engine and task orchestration;
- specialist workforce/agent routing and workforce dispatch components;
- capability discovery, registry, lifecycle and candidate services;
- self-improvement proposal/build-worker scaffolding with production promotion gates;
- search/research routes and source/claim verification components;
- N-Internet node registry and route/UI;
- payment ledger and finance-related components;
- media routes and local transcription/image-processing components;
- Google OIDC sign-in flow and auth-provider status route;
- security/consent controls, audit events and Render integration tooling.

These are foundations, not proof that the full target ecosystem is operational.

Known blockers or limitations requiring separate fixes and live verification:
- Google OAuth exchange has returned `invalid_client`; the owner must replace the mismatched Google client secret in Render. Never send the secret in chat.
- Password recovery is disabled until a verified sender domain, valid sender address, Resend API key and explicit zero-cost/free-tier confirmation are in place.
- Secure linking of an existing email/password account to Google is not yet implemented; do not silently merge identities.
- Zero-cost policy intentionally keeps arbitrary sandbox execution disabled. The sandbox runner has reported HTTP 502/unavailable in previous health diagnostics; no untrusted code execution is allowed on the production backend as a workaround.
- Free AI provider quota/rate limits can make model features unavailable; do not fall back to paid calls.
- Native CodeForge, full Google Workspace equivalents, global internet infrastructure, universal cloud, autonomous physical robotics and guaranteed business revenue are long-term product programs, not existing complete features.
- A passing CI run proves the tested code paths only. It does not prove secrets, provider quotas, external OAuth, real device connectivity, production data migration or every user journey.

## 18. Acceptance and reporting template

For every capability, record:
- capability ID and owner;
- user journey and acceptance criteria;
- source files/routes/database tables;
- dependencies and required scopes;
- cost class and quota evidence;
- automated test commands and results;
- integration test evidence;
- production URL/deployment ID and timestamp;
- actual output inspected;
- failure modes and rollback;
- current lifecycle status and next blocker.

Do not close a phase until all mandatory exit-gate evidence is attached. Update `IMPLEMENTATION_STATUS.md` with verified facts only.
