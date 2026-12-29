# Nkwasibwe IRHCF — All-in-One Digital Infrastructure Blueprint

**Program:** Nkwasibwe as Right Hand of God  
**Status:** foundational target architecture; not evidence that the listed services are already implemented.  
**Design principle:** one coherent, mobile-first platform with shared identity, navigation, permissions, data portability, billing controls and operational visibility.

## 1. Mission and promise

Nkwasibwe IRHCF aims to become a comprehensive digital ecosystem through which a person, creator, family, organization or developer can communicate, publish, search, create, store, collaborate, build software, operate online services and manage digital work without needing a separate application for every ordinary task.

The product should offer first-party IRHCF services wherever feasible, and carefully integrated external networks where IRHCF cannot independently provide the underlying infrastructure. The user experience should remain unified even when a lawful external carrier, payment rail, app store, domain registry or content source is involved.

This is a long-term engineering and infrastructure program. A feature is not complete because it appears in a menu, has an adapter, or has a design document. Completion requires an end-to-end user journey, persistent data, security controls, failure handling, automated tests and deployment evidence.

## 2. Important boundary: platform ownership versus global infrastructure

IRHCF can build and operate its own software platforms, servers where resources permit, APIs, identity system, messaging, social network, search index, cloud workspace, developer tools and media services.

IRHCF cannot simply replace the physical global Internet or independently create universal access to every network. Internet access depends on physical fibre, submarine cables, routers, spectrum, peering, autonomous systems, data centres, power, spectrum and national regulation. Telecom services, public numbering, card/mobile-money settlement, domain registration and some identity checks require licensed operators, registries, banks or other authorized partners.

Therefore:
- Build an IRHCF-owned application and service layer first.
- Add network infrastructure, peering, hosting regions and telecom partnerships only through lawful, technically sound and financially sustainable agreements.
- Do not claim to be an ISP, mobile operator, certificate authority, bank, app store or global CDN until the required operations, permissions and evidence exist.
- Do not bypass third-party access controls, paywalls, licensing or platform terms.
- Always disclose when a capability depends on an external provider.

## 3. Unified platform foundation

All first-party services should use shared foundational components rather than building separate, inconsistent systems.

### 3.1 Identity and account
- One IRHCF account, secure sign-in, passkeys where supported, multi-factor authentication and session/device management.
- Profiles for personal, creator, business, team and organization use.
- Roles, groups, service-specific permissions, consent and age-appropriate protections.
- Account recovery, export, deletion and transparent retention controls.
- Optional federation or standards-based sign-in only after threat-model and privacy review.

### 3.2 Shared data and storage
- Durable object/file storage abstraction, metadata, version history, deduplication and resumable upload/download.
- Relational data for transactional records; search index for discovery; cache for transient data; queues for background work.
- Tenant isolation, encryption in transit and at rest where supported, backup/restore drills and audit logs.
- User-controlled export in documented, portable formats.
- No service may read another service's private data without an explicit permission and purpose.

### 3.3 Platform gateway and service registry
- Versioned internal APIs, service discovery, authentication, authorization, rate limits and request tracing.
- Provider registry that records cost class, data handling, quota, region, terms, local alternative and verification evidence.
- Circuit breakers, timeouts, retries with idempotency, queueing and graceful degradation.
- Default-deny for unknown or paid providers under the zero-cost policy.
- Capability directory must distinguish planned, configured, available, tested and production-verified.

### 3.4 Security and trust
- Secure development lifecycle, dependency and secret scanning, least privilege, abuse reporting and incident response.
- Threat models for account takeover, spam, fraud, malware, data leakage, prompt injection and unsafe generated code.
- Human approval for destructive actions, public publishing, financial operations and production deployments.
- Independent security review and penetration testing before high-risk public launches.
- Never execute untrusted code on the production application host as a substitute for isolation.

## 4. Service universe and first-party ownership targets

The following is the target inventory, not a declaration that every item exists today.

### A. Internet and network services
- IRHCF web portal, service status, public APIs and developer documentation.
- DNS management interface and domain integrations; DNS hosting only when authoritative infrastructure and abuse controls are ready.
- Website hosting, static delivery, application hosting, certificates and deployment automation.
- Edge caching/CDN capabilities when global points of presence and traffic economics justify them.
- Secure remote access and private service networking for IRHCF-owned workloads.
- Network diagnostics, speed/latency checks, connectivity help and outage status.
- Later-stage ISP, MVNO, community-network or connectivity partnerships subject to licensing, spectrum, interconnection, capital and operational requirements.

### B. Social network and publishing
- Personal profiles, pages, creator/business profiles, follows, friends and communities.
- Feed, posts, stories, short and long video, live broadcasts when reliable streaming infrastructure exists.
- Reactions, comments, sharing, moderation, reporting, blocking and privacy controls.
- Groups, events, channels, newsletters and creator subscriptions where lawful payment rails are available.
- Search and discovery with user controls, safety ranking and transparent recommendation settings.
- Content ownership, licensing, copyright reporting, appeals and export.

### C. Communication
- One-to-one and group messaging, channels, voice notes, file sharing and presence.
- Delivery/read states, message search, pinning, replies, reactions and multi-device sync.
- Audio/video calls using established real-time protocols and reliable TURN/SFU infrastructure.
- End-to-end encryption for eligible message/call types with a reviewed key-management design.
- Email client and mailbox integration; first-party email sending only when domain reputation, abuse prevention and deliverability operations are ready.
- SMS, phone calls and public phone numbers only through lawful carrier/operator partnerships.

### D. Search, browser and knowledge
- Global IRHCF search across public web sources and user-authorized private workspaces.
- Search engine, crawler, index, ranking, freshness, source evaluation and citations.
- Browser workspace, bookmarks, tabs, history and safe browsing controls.
- Document library, OCR, semantic search, knowledge bases and research reports.
- Respect robots policies, copyright, privacy, rate limits and source terms.

### E. AI and agent platform
- General Chat, multi-model routing, local/open models, tools, structured output and streaming.
- Research, coding, data analysis, file/image/audio/video understanding and generation where actually supported.
- User-created assistants, reusable skills, projects, memory controls and scheduled tasks.
- Specialist agent orchestration with bounded concurrency, durable progress, cancellation and recovery.
- Tool permissions, source citations, prompt-injection defenses and explicit confirmation for sensitive actions.
- Honest provider/quota status and local/offline fallback where feasible.

### F. Cloud, productivity and collaboration
- Personal/team drive, documents, spreadsheets, presentations, notes, calendars and task boards.
- Forms, surveys, workflow automation, approvals and shared workspaces.
- Video meetings, collaborative editing and file sharing.
- Cloud compute and application deployment for IRHCF workloads and user projects, constrained by real capacity and cost.
- Backup, restore, portability and service health dashboards.

### G. Software and developer ecosystem
- Software Factory for websites, apps, APIs, databases, scripts and integrations.
- Git repository workflows, issue tracking, code review, CI, test reports and artifact registry.
- Isolated build/test execution, dependency scanning, secret scanning and deployment approvals.
- SDKs, API keys with scoped permissions, webhooks, documentation and developer console.
- App directory/marketplace for vetted integrations and user-built applications.
- Never promise secure autonomous builds until a genuine isolated runner is deployed and tested.

### H. Media and creator tools
- Photo editor, graphic design, video timeline editor, audio editor and format conversion.
- Captions, transcription, translation, dubbing, voice-over and accessible media workflows.
- Media generation only through verified local models or explicitly approved providers.
- Render queues, resumable jobs, quality presets, validated exports and asset provenance.
- Respect copyright, likeness rights, licensing and platform policies.

### I. Commerce, money and business operations
- Marketplace, seller storefronts, catalogues, inventory, orders, buyer/seller chat and dispute handling.
- Invoices, receipts, accounting exports and internal usage/credit ledger.
- Payment orchestration through authorized banks, mobile-money operators and payment providers.
- Clear distinction between internal credits, test transactions and real settled funds.
- Fraud controls, reconciliation, refunds, taxes and regulatory obligations.
- Never simulate real settlement or imply IRHCF is a bank without authorization.

### J. Maps, travel and local services
- Maps, geocoding, directions, local discovery and business listings using properly licensed datasets and providers.
- Booking, delivery and transport integrations where partners and local regulations permit.
- Clear source, freshness and accuracy indicators.

### K. Learning, health, public-interest and personal tools
- Learning management, courses, study plans, assessments and collaboration.
- Personal records and document vaults with strict consent and privacy.
- Health-related features only with appropriate safeguards, qualified review and regulatory compliance.
- Translation, accessibility, calculators, converters, notes and everyday utilities.

### L. Administration and platform operations
- Admin console, support desk, moderation, audit trails and incident management.
- Billing/usage transparency, quotas, service health, backups and release management.
- Localization, accessibility, low-bandwidth mode and Android-first usability.
- Public status page and clear service-level statements based on measured performance.

## 5. Architecture shape

Use a modular monolith where it is simpler and safer today, with explicit domain boundaries and APIs. Split into independently deployed services only when load, security isolation, team ownership or reliability justify the operational complexity.

Core layers:
1. Client applications: responsive web/PWA first, Android-first testing, native apps only when justified.
2. Edge/API gateway: authentication, routing, rate limiting, request IDs and abuse protection.
3. Domain services: identity, social, messaging, files, search, AI, media, commerce, cloud and developer services.
4. Data layer: PostgreSQL for transactional data, object storage for files, cache/queue for transient work, search/vector indexes where needed.
5. Async execution: durable jobs, scheduler, event bus/outbox, retries, cancellation and dead-letter handling.
6. Provider adapters: external networks behind policy-enforced interfaces.
7. Observability: structured logs, metrics, traces, alerts, audit events and user-visible status.
8. Security plane: secrets, key management, permissions, isolation, scanning and incident response.

Avoid premature microservices. Each domain must have an owner, data boundary, API contract, threat model, runbook, tests and rollback plan.

## 6. Mobile-first usability requirements

- The main screen shows only primary destinations, global search, recent work and genuine alerts.
- Each service has a focused workspace and consistent navigation.
- Common actions should be discoverable with few taps; advanced controls remain inside the relevant workspace.
- Fast loading on low-end Android devices and unstable connections.
- Offline drafts and resumable transfers where safe.
- Clear language, Kinyarwanda-first quality with multilingual support, accessible controls and low-data mode.
- No fake progress, disabled-looking controls that do nothing, or menus advertising unavailable services.

## 7. Delivery phases and gates

### Phase 0 — establish a truthful baseline
- Inventory existing routes, modules, APIs, database tables, providers and deployed services.
- Map each capability to code, tests, owner, data, dependencies and production evidence.
- Fix CI and critical security/reliability failures before expanding scope.
- Verify backups, health checks, error reporting and zero-cost policy.

### Phase 1 — unified platform core
- Identity, permissions, navigation, service registry, API gateway, shared files, notifications and audit trail.
- Stable conversation/task persistence and realtime event delivery.
- Mobile-first design system and accessibility.

### Phase 2 — daily-use platform
- General Chat, research/search, personal drive, documents, social feed, messaging, groups and profiles.
- Search across public sources and permitted private content.
- End-to-end tests for account isolation, data persistence, moderation and recovery.

### Phase 3 — creator and business ecosystem
- Media Studio, marketplace, storefronts, seller tools, calendar, forms and collaboration.
- Payments only through verified authorized rails; internal ledger reconciled separately.
- Abuse, copyright, fraud and dispute workflows.

### Phase 4 — developer and cloud ecosystem
- Software Factory, Git/CI integrations, secure isolated runner, app directory, APIs and deployment tools.
- Resource metering, quotas, tenant isolation, backups and rollback.
- Production verification under realistic load.

### Phase 5 — network and infrastructure expansion
- Operate more first-party hosting, storage, DNS, edge delivery and regional capacity only when funded and operationally supportable.
- Evaluate lawful ISP/MVNO/community-network partnerships and peering opportunities.
- Publish independent uptime, security and capacity evidence.

### Phase 6 — continuous improvement
- Detect unmet user needs from consented, privacy-preserving signals.
- Research comparable products and open standards; write capability specifications.
- Build candidates in isolated branches/environments, test security and regressions, then request approval.
- Deploy with backups, staged rollout, monitoring and rollback.
- Never let an AI agent grant itself privileges, approve its own production release or bypass cost/security gates.

## 8. Definition of done for every service

A service may be marked **production-verified** only when all applicable checks pass:
- A real user can complete the full workflow on the deployed system.
- Authentication, authorization and tenant isolation are tested.
- Data persists and can be exported or recovered as promised.
- Normal, invalid, denied, offline, quota-exhausted and provider-outage cases are tested.
- Mobile usability, accessibility and low-bandwidth behavior are checked.
- Security, privacy, abuse and licensing reviews are complete.
- Monitoring, support runbook, backups and rollback exist.
- Costs, limits, dependencies and external providers are visible.
- Automated tests pass and deployment smoke tests confirm the deployed commit.
- No critical unresolved security or data-loss issue remains.

Use explicit statuses: **IDEA → RESEARCH → SPECIFIED → BUILDING → TESTING → BLOCKED / VERIFIED → PRODUCTION-VERIFIED**. A blocked dependency must remain visible; do not relabel it as complete.

## 9. Non-negotiable operating constraints

- Respect the owner's zero-RWF/month budget unless the owner explicitly changes it.
- Do not create paid resources, consume paid APIs or upgrade plans without explicit approval.
- Free tiers have quotas, terms, suspension risk and no guaranteed uptime.
- Keep user data private, portable and protected by least privilege.
- Use open standards and open-source components where licenses permit; maintain a software bill of materials and license notices.
- Do not copy proprietary source code, protected designs, branding or private APIs.
- Do not claim that IRHCF replaces the global Internet, telecom operators, banks or every external service until the relevant infrastructure and legal authority actually exist.

## 10. First engineering actions

1. Complete and stabilize the existing General Chat PR and CI without merging failing checks.
2. Produce a verified repository/service inventory from the current deployed commit.
3. Define shared identity, permissions, API gateway and service registry contracts.
4. Implement one end-to-end vertical slice: account → social post → feed → notification → message, with persistence and moderation.
5. Add durable messaging and realtime delivery with account-isolation tests.
6. Add global search over IRHCF content and permitted public sources.
7. Add a production evidence dashboard that shows tested status, deployment SHA, last successful smoke test, provider/quota state and known limitations.
8. Expand one service family at a time using the five-source feature research and acceptance-test gate in FEATURE_ARCHITECTURE.md.

**Success measure:** users can accomplish more of their real digital work safely and simply inside IRHCF, with fewer external dependencies over time—not a marketing claim that every service on Earth has already been replaced.
