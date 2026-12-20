# Nkwasibwe IRHCF — Self-Improvement Intelligence Engine

**Status:** engineering specification; not a claim of autonomous production self-modification.  
**Parent program:** [CAPABILITY_FACTORY_PROGRAM.md](./CAPABILITY_FACTORY_PROGRAM.md)  
**Principle:** learn broadly from the software ecosystem, measure against evidence, build original implementations, and improve only through a verified, reversible process.

## 1. Product objective

IRHCF must continuously answer four questions:
1. What useful software capabilities exist in the world, including specialist, mainstream, open-source, commercial, mobile and lightweight tools?
2. Which capabilities are already present in IRHCF, and do they actually work end-to-end?
3. What is missing, weak, unreliable, expensive, inaccessible or unsafe?
4. What is the highest-value improvement IRHCF can safely research, implement, test and release next?

The target is not to clone every product or copy proprietary code. The target is to build original capabilities that are measurably more useful through better integration, accessibility, reliability, privacy, workflow continuity, localization, cost transparency or performance. “Better than the original” is a testable hypothesis, never an automatic claim.

## 2. Research coverage: software universe

The research catalog must cover more than famous AI chatbots:

| Family | Products to research | Capability dimensions |
|---|---|---|
| AI assistants and model platforms | ChatGPT, Gemini, Claude, Grok, DeepSeek, Qwen, Mistral, Meta AI, Perplexity | reasoning, multimodality, tools, memory, projects, search, voice |
| Coding agents and IDEs | OpenHands, SWE-agent, Aider, GitHub Copilot, Claude Code, Codex, Cursor, Continue, Cline | repository understanding, patching, terminal, tests, review, long tasks |
| Research and knowledge | NotebookLM, Elicit, Consensus, Perplexity, Semantic Scholar, Zotero | source discovery, grounded synthesis, citations, libraries |
| Design and image | Photoshop, Canva, Figma, Adobe Express, Midjourney, Firefly, Stable Diffusion, Flux | editing, layers, generation, masks, typography, export |
| Video editing and generation | CapCut, YouCut, DaVinci Resolve, Premiere Pro, Final Cut, Kdenlive, Runway, Kling | timeline, tracks, captions, keyframes, effects, rendering |
| Audio, music and voice | Audacity, Reaper, Ardour, BandLab, Suno, Udio, ElevenLabs, Whisper | multitrack, cleanup, mastering, synthesis, transcription |
| Browsers and download utilities | Chrome, Firefox, Brave, Phoenix, Opera, Vivaldi, download managers | tabs, privacy, offline files, safe downloads, content permissions |
| Social and messaging | WhatsApp, Telegram, Messenger, Signal, Discord, Instagram, TikTok, YouTube, LinkedIn, X | identity, messaging, calls, feed, creator tools, moderation |
| Productivity and office | Google Workspace, Microsoft 365, LibreOffice, Notion, Obsidian, Trello, Linear | docs, sheets, slides, tasks, calendar, collaboration |
| Automation and agents | n8n, Make, Zapier, LangGraph, AutoGen, CrewAI, Temporal | triggers, workflows, retries, state, observability, approvals |
| Cloud and developer platforms | Render, Fly.io, Railway, Vercel, Cloud Run, AWS, Azure, GitHub | deploys, compute, storage, secrets, logs, scaling, rollback |
| Commerce and payments | Shopify, WooCommerce, Stripe, PayPal, Flutterwave, local mobile money | catalog, checkout, fraud controls, ledger, refunds |
| Learning and career | Khan Academy, Coursera, Duolingo, LinkedIn Learning, job portals | personalized learning, assessment, portfolio, CV, opportunities |
| Security and identity | Passkeys/WebAuthn, 1Password, Bitwarden, Auth0, Keycloak | authentication, recovery, least privilege, audit, secrets |
| Data and analytics | Excel, Sheets, Power BI, Tableau, Metabase, DuckDB | import, cleaning, query, visualization, reproducibility |
| Accessibility and localization | screen readers, translation systems, speech tools, offline dictionaries | Kinyarwanda, low bandwidth, mobile usability, assistive access |

Catalog entries must include product/publisher, official URL, family, platform, pricing model, region notes, last-checked date, observed capabilities, evidence URLs, limitations, API/automation terms, data handling and confidence. Do not infer an API exists because a user-facing feature exists.

### Research protocol

For every high-priority capability:
- Compare at least five relevant products or implementations where five credible options exist; include commercial and open-source/lightweight alternatives.
- Prefer official documentation, changelogs, API references, security documentation, pricing pages and public source repositories. Treat independent reviews and user feedback as secondary evidence.
- Record date, exact observed behavior, prerequisites, platform limitations, pricing, regional restrictions, API terms and confidence.
- Distinguish “available in product UI”, “available through official API”, “open-source implementation”, “paid plan”, “approval required” and “not verified”.
- Recheck time-sensitive details before implementation. Never scrape private APIs, bypass paywalls/DRM, copy protected code/assets or violate platform terms.
- Produce a comparison matrix, user-value ranking, feasibility assessment, threat model, dependency map and acceptance tests before building.

## 3. Capability truth model

Track every capability independently:
- DISCOVERED — found in research; no IRHCF implementation implied.
- SPECIFIED — acceptance criteria and design approved.
- IMPLEMENTED — code exists; not necessarily tested.
- TESTED — automated tests pass in a named environment.
- INTEGRATION_VERIFIED — real dependencies and authenticated workflows work.
- PRODUCTION_VERIFIED — deployed smoke tests and monitoring confirm operation.
- DEGRADED — exists but a dependency or quality target is failing.
- BLOCKED — missing approval, credentials, quota, hardware, budget, legal permission or human decision.
- RETIRED — intentionally removed or replaced.

A menu item, mock response, syntax check or generated code file must never be reported as a working capability. Store evidence, environment, version, test timestamp, limitations and owner for every state transition.

## 4. Gap detection engine

Compare four evidence sets:
1. Desired capability catalog: product research and user requirements.
2. IRHCF capability registry: modules, routes, adapters, UI entry points, permissions and dependencies.
3. Runtime evidence: health checks, task outcomes, provider status, latency, errors, usage, persistence and real user journeys.
4. Quality targets: functional tests, security, privacy, accessibility, localization, mobile/low-bandwidth performance, reliability and cost.

For each capability, produce an explainable gap record:
- coverage: absent / partial / present / unknown;
- operational status: verified / degraded / unavailable / unverified;
- quality and dependency gaps;
- risk, user value, frequency, severity, effort, cost and confidence;
- evidence and exact next action.

Unknown is not equivalent to present. Static code scanning can suggest a module exists, but only runtime tests establish that it works.

Prioritize transparently. Initial score:
(user value × frequency × severity × confidence) / (effort × recurring-cost factor × risk factor).
Normalize inputs to documented scales; security, privacy, data-loss and accessibility blockers can override the score. Prefer reusable platform improvements without indefinitely delaying visible user value.

## 5. Self-improvement cycle

1. Observe user requests, failed tasks, health checks, support reports, usage and quality metrics.
2. Diagnose and reproduce the gap; classify root cause rather than guessing.
3. Research comparable products, open-source approaches, standards, official APIs and legal constraints.
4. Design acceptance criteria, data model, API contract, threat model, migration and rollback.
5. Plan bounded tasks with dependencies and specialist roles.
6. Build on a feature branch in an isolated sandbox with least privilege and resource/time limits.
7. Verify unit, integration, end-to-end, regression, security, dependency, accessibility, performance and cost.
8. Compare baseline and candidate on the same tasks, data, environment and budget.
9. Present diff, evidence, risks and rollback plan for required human approval.
10. Release only through authorized CI/CD; smoke-test and monitor.
11. Save failure causes, successful fixes, evaluation outcomes and reusable engineering patterns.
12. Rescan and update the capability registry.

The engine may autonomously research, diagnose, draft patches, run sandbox tests and prepare pull requests within configured limits. It must not silently merge code, change production secrets, deploy, spend money, publish content, delete user data, alter payment flows or perform irreversible external actions. Those require explicit authorization and auditable approval.


### Request-time capability expansion

Every authenticated task submission runs a bounded, deterministic preflight before the task is queued. It identifies generic execution needs and known specialized product modules, compares them with the built-in contract and persisted registry, and stores a versioned `requestCapabilityPlan` in task metadata.

The plan selects one of three routes:
- `REUSE_EXISTING_MODULES`: route through enabled, declared capabilities.
- `VERIFY_AND_COMPOSE_EXISTING_MODULES`: check disabled or not-yet-verified capabilities and compose existing modules where safe.
- `BUILD_MISSING_MODULE_IN_ISOLATED_WORKSPACE`: ask the existing master-agent workflow for a reusable candidate and focused tests, rather than failing the user's task at the first missing capability.

The master agent receives the plan and reports a visible capability-expansion progress checkpoint. Candidate output must reuse existing code, include tests, and use an approved sandbox runner when configured. If no sandbox is configured, generated code must not be executed and must be marked not sandbox-verified. Production registration, enabling, external actions, credentials, publication, and deployment remain approval-gated.

The preflight is lightweight and heuristic, not a guarantee of perfect intent understanding. A future semantic classifier can improve recall, but must be measured against real user requests and must never block ordinary task submission when the registry query is unavailable. This request-time path creates an implementation candidate; it does not claim automatic installation into production.

## 6. Evaluation: prove improvement

Use a portfolio, not one coding score:
- Repository issue resolution: SWE-bench Verified and, where feasible, SWE-bench Pro.
- Greenfield implementation: Commit0 and IRHCF app-building tasks.
- Frontend and multimodal UI: curated screenshot/interaction tasks.
- Test generation/debugging: SWT-Bench and seeded-defect suites.
- Research/information gathering: GAIA-style tasks with source-grounded grading.
- Security: dependency, static-analysis, secret scanning, permission and sandbox escape tests.
- Product journeys: IRHCF end-to-end acceptance suite for each workspace.
- Longitudinal improvement: pass rate, regression rate, time-to-fix, cost per successful task, recovery rate, user acceptance and uptime.

OpenHands' 2026 Index is a useful model because it evaluates issue resolution, greenfield development, frontend development, software testing and information gathering. Its public benchmark repository lists SWE-Bench, SWE-Bench Pro, GAIA, Commit0, OpenAgentSafety and ProgramBench. These are references, not guarantees of production readiness.

Baseline and candidate must use the same task set, provider budget, tool permissions, timeout and verifier. Report sample size and confidence; preserve failed cases. A candidate is not better if it improves one score while causing material regressions, security weaknesses, cost spikes or poorer mobile access.

## 7. Architecture boundaries

- Research catalog: source-backed external product and standard records.
- Capability registry: canonical IRHCF modules, versions, contracts, permissions and status.
- Gap analyzer: joins desired catalog, registry, runtime telemetry and quality targets.
- Research planner: comparison tasks and source-backed reports.
- Engineering orchestrator: specialist agents, dependency graph, persistent jobs and progress.
- Sandbox runner: isolated candidate builds and tests; no production secrets by default.
- Evaluation harness: reproducible baseline/candidate benchmarks and regression suite.
- Approval service: signed, user-attributed approvals with expiry and scope.
- Release controller: CI/CD, staged rollout, smoke tests and rollback.
- Learning store: versioned evidence, failures, fixes and evaluation history.

Each component needs a documented API, owner, permissions, retention policy and health check. Avoid creating a second competing registry or task engine if an existing IRHCF module already provides that responsibility; extend it behind stable interfaces.

## 8. Existing IRHCF foundations found during repository inspection

The current main branch already contains:
- backend/core/self-improvement.js groups failed tasks into evidence-backed proposals and gates promotion on baseline/candidate metrics, security, regression and explicit promotion.
- backend/core/self-improvement-worker.js periodically scans recent failed tasks and stores proposals.
- backend/routes/self-improvement-routes.js exposes authenticated status, proposal, scan and evaluation endpoints.
- backend/capabilities/discovery.js defines a staged discovery-to-verification plan and risk classification.
- backend/capabilities/capability-factory.js creates sandbox candidates and requires test, security and regression adapters.
- backend/capabilities/registry.js synchronizes built-in capabilities into PostgreSQL.
- backend/core/capability-discovery-worker.js and repository modules provide additional discovery foundations.

These are meaningful foundations, not proof of a worldwide software catalog, automatic product comparisons, full runtime gap detection, autonomous feature implementation or superior feature parity. The next task is to connect these foundations into one evidence-backed catalog → gap → research → candidate → evaluation → approval workflow while retaining existing safety gates.

## 9. Delivery sequence

- SI-0 Baseline and inventory: audit self-improvement, discovery, registry, sandbox, lifecycle, task, research and approval paths; map routes, tables, workers, tests, environment and deployed status; identify duplicates.
- SI-1 Capability catalog: normalized product, capability, source, comparison and IRHCF mapping records; deduplication, source freshness and confidence; seed a diverse high-value catalog.
- SI-2 Runtime gap analyzer: compare desired requirements with registry and runtime tests; produce explainable gaps and ranked proposals.
- SI-3 Research agents: source-grounded multi-product research, API checks, cost/terms analysis and reports.
- SI-4 Candidate engineering loop: connect findings to specifications, branches, sandbox builds, specialist agents and automated pull requests.
- SI-5 Evaluation and learning: reproducible benchmark suites, baseline snapshots, regression detection and longitudinal metrics.
- SI-6 Controlled release: scoped approval, staged rollout, smoke verification, rollback and scheduled rescans.

## 10. Definition of done

On a real IRHCF feature, the engine must demonstrate:
- discover and cite at least five credible comparable products;
- identify a verified IRHCF gap using code and runtime evidence;
- explain root cause and dependencies;
- create an acceptance-tested implementation in an isolated branch;
- pass functional, security, regression, accessibility and performance checks;
- demonstrate measurable improvement against a recorded baseline;
- request and record correct approval;
- release only when authorized, verify production and roll back safely if needed;
- update registry, evidence and user-visible status without claiming unverified abilities.

## Research references

- [OpenHands Index (2026)](https://www.openhands.dev/blog/introducing-the-openhands-index) — broad evaluation across issue resolution, greenfield apps, frontend, testing and information gathering.
- [OpenHands Benchmarks](https://github.com/OpenHands/benchmarks) — SWE-Bench, SWE-Bench Pro, GAIA, Commit0, OpenAgentSafety and ProgramBench.
- [OpenHands Software Agent SDK paper](https://arxiv.org/abs/2511.03690) — composable agents, sandboxed execution, lifecycle control, model-agnostic routing and interfaces.
- [SWE-agent paper](https://arxiv.org/abs/2405.15793) — repository-level software engineering and agent-computer interfaces.
- [Live-SWE-agent paper](https://arxiv.org/abs/2511.13646) — research on agents that evolve their scaffold during real tasks; reported results are paper-specific, not guaranteed production outcomes.
- [SWE-Bench continual learning](https://arxiv.org/abs/2507.00014) — evaluating transfer and forgetting across sequential software tasks.
- [Agent evaluation lecture (Stanford CS329Z, 2026)](https://www.youtube.com/watch?v=_iVIugwpiUI) — task formulation, verifiers, harnesses, budgets and benchmark validity.

---
This specification guides implementation. It does not authorize production mutation or certify that any external product feature is available through an API.


## 11. Continuous operation and fault recovery

IRHCF should operate as a continuously improving service, not as a process that assumes every dependency is always available. The implementation must distinguish recoverable worker failures from infrastructure-wide outages.

### In-process recovery implemented

- A worker supervisor watches the schedule, self-improvement and capability-discovery workers.
- If a supervised worker reports that it has stopped, the supervisor attempts to restart it.
- Restart failures use bounded exponential backoff to avoid tight restart loops.
- Worker start/stop state and restart counts are exposed for operational diagnostics.
- The schedule worker now exposes a runtime state contract so it can be monitored consistently.
- Work queues and database writes must remain idempotent; a worker restart can replay a job.

### Required resilience layers

1. **Dependency isolation:** use timeouts, bounded retries, circuit breakers and fallback paths for database, search, model, media, storage and payment dependencies. A failed optional provider must not take down unrelated workspaces.
2. **Durable work:** persist jobs, checkpoints, leases, attempts and idempotency keys before acknowledging work. Recover expired leases after a process restart.
3. **External watchdog:** Render or another hosting control plane must restart a crashed process. An in-process supervisor cannot restart a dead process.
4. **Independent recovery domain:** maintain tested backups and a separately hosted recovery deployment/region with replicated data and DNS/failover procedures. This is necessary for host, region, account or network outages.
5. **Graceful degradation:** if a provider is unavailable, keep local features and unrelated tasks available; queue tasks that can safely wait; report blocked capabilities honestly.
6. **Safe self-improvement:** research and candidate generation may continue within resource budgets, but generated code remains isolated and untrusted. Functional, security, regression and resource checks are mandatory. No autonomous production promotion, credential changes, payments or deployments without explicit authorization.
7. **Finite resource controls:** use CPU/memory/disk budgets, queue limits, rate limits, concurrency limits and backpressure. “Forever” means continuous operation with monitoring and maintenance, not unlimited compute or guaranteed zero downtime.

### Operational truth

The current supervisor is an in-process recovery mechanism for three background workers. It is not yet a multi-region failover system, cannot recover a failed host or unavailable database by itself, and does not guarantee zero downtime. External monitoring, backups, a second failure domain and deployment-level restart policies remain required before claiming high availability.


## Guarded autonomous candidate-build queue

Failure proposals can be converted into durable candidate-generation tasks, but this feature is deliberately opt-in because task execution can call a billable external model provider.

Required deployment configuration:
- `IRHCF_AUTONOMOUS_BUILD_ENABLED=true`
- `IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_PROVIDER_USAGE=true` (explicit operator approval for model-provider usage)
- Either a self-hosted OpenAI-compatible local model (`IRHCF_LOCAL_LLM_BASE_URL` plus `IRHCF_LOCAL_LLM_MODEL`) or an OpenAI credential with explicit billable-provider approval must be available, together with the isolated sandbox runner (`IRHCF_SANDBOX_RUNNER_URL` plus `IRHCF_SANDBOX_RUNNER_TOKEN`). When the local model is configured, it is preferred and does not require the billable-provider approval flag.

Optional:
- `IRHCF_AUTONOMOUS_BUILD_INTERVAL_MS` (default 60000; minimum 15000)

When any required condition is absent, the worker remains disabled and reports the exact reason. Before it claims a proposal or invokes a model, it probes the sandbox health endpoint and skips the cycle if the expected runner identity is not healthy. When enabled, it claims at most one eligible proposal per tick using PostgreSQL row locking and starts the existing durable capability lifecycle (research, design, implementation, isolated tests, security review, regression, bounded repair and release-candidate preparation). The lifecycle record carries the source proposal ID so a worker restart can find and reconcile an already-created run instead of starting a duplicate. The worker marks a proposal ready only when the lifecycle has persisted an unpublished candidate; a candidate is never treated as production-ready. Missing sandbox or required adapters block the run. It cannot change production, register capabilities, promote, merge, or deploy. Human review and existing lifecycle gates remain mandatory.

The task engine is also registered with the in-process worker supervisor. This only recovers a stopped worker while the Node process itself remains alive; it is not host-level high availability.


### Local model option

The lifecycle adapter supports an OpenAI-compatible self-hosted model endpoint. Configure `IRHCF_LOCAL_LLM_BASE_URL` and `IRHCF_LOCAL_LLM_MODEL`; `IRHCF_LOCAL_LLM_API_KEY` is optional for protected local gateways. HTTPS is required for remote endpoints; plain HTTP is allowed only for loopback/private IPv4 networks. When configured, the local model is preferred over OpenAI for lifecycle generation and security review, so the candidate worker can run without external model API charges. The local inference host still consumes its own compute, power, bandwidth and storage. A reachable endpoint and healthy isolated sandbox are both required.


## Independent external watchdog

`.github/workflows/irhcf-watchdog.yml` adds a GitHub Actions health probe every 15 minutes and supports manual runs. It checks the deployed `/api/health` endpoint, allows up to 65 seconds for a sleeping service to wake, and opens or updates a GitHub incident issue when the endpoint is unhealthy. Set the repository variable `IRHCF_HEALTH_URL` if the deployed health URL differs from the default.

The watchdog runs in GitHub Actions, outside the Render service's process. It can detect and report an outage while the Render process is unavailable, but it does not restart Render or alter production. Automatic restart would require a separately authorized Render API credential and a carefully scoped recovery policy. The scheduled watchdog becomes active only after this workflow is merged into the repository's default branch.
