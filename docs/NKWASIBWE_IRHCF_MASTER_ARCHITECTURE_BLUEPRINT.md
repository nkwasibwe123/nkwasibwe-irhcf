# Nkwasibwe IRHCF — Final Master Architecture & Product Blueprint

**Status:** Architecture baseline and implementation roadmap  
**Repository:** `nkwasibwe123/nkwasibwe-irhcf`  
**Branch:** `feature/irhcf-master-architecture-blueprint`

## 1. Product vision

Nkwasibwe IRHCF is intended to become an AI-first technology ecosystem: a unified user experience backed by independently deployable, independently recoverable services. It is not merely a chatbot. The platform combines conversational AI, research, search, agents, software engineering, communications, commerce, knowledge, media, infrastructure, and governance.

This document is the architecture baseline. It is not a claim that every listed capability is already implemented or operational. Every capability must pass its own implementation, security, integration, and acceptance tests before being marked **working**.

## 2. Product-wide requirements

1. One coherent, accessible, mobile-first interface across web and Android-friendly layouts.
2. ChatGPT-class interaction capabilities where technically and legally feasible: conversations, conversation history, memory controls, file workflows, web research, image creation and understanding, voice experiences, data analysis, coding assistance, tool use, projects, and task automation.
3. A modular architecture with versioned APIs, explicit service ownership, and independently recoverable components.
4. User authentication, authorization, tenant isolation, rate limits, abuse controls, auditability, and privacy-by-default.
5. Durable long-running jobs with idempotency, checkpoints, retries, dead-letter handling, cancellation, and user-visible progress.
6. Quality gates: automated tests, security checks, source verification, observability, rollback plans, and release approvals.
7. Clear distinction between implemented, experimental, externally integrated, coming-soon, and unavailable capabilities.
8. No fabricated capabilities, results, integrations, payment status, or test outcomes.

## 3. Zero-cost development and commercial safeguards

- Development defaults to free/open-source tools and existing free resources.
- Do not add a paid API, model, hosting plan, database tier, storage tier, domain, deployment, or other billable resource without the owner's explicit prior approval.
- Do not deploy or merge changes that may trigger a billable service or production deployment without explicit approval.
- Keep ordinary chat and everyday tasks free after launch.
- A premium or heavy task must show its exact price/credit cost and obtain user confirmation before execution.
- Keep payment processing, user credits, service-fund accounting, and peer-to-peer balances as separate ledgers and capabilities.
- External integrations require official APIs, permissions, credentials, licences, compliance review, and provider approval. Never scrape or reverse-engineer protected services.

## 4. System architecture

### 4.1 Main layers

1. **Universal Interface:** responsive web, mobile-friendly experience, accessible controls, APIs.
2. **API Gateway and Identity:** authentication, authorization, sessions, rate limits, request validation, routing.
3. **Central Intelligence and Orchestrator:** intent understanding, planning, model/tool routing, agent coordination, policy enforcement, evaluation, recovery.
4. **Domain modules:** search, knowledge, agents, software factory, CodeForge, communications, media, commerce, research, education, cloud, and network.
5. **Durable execution layer:** queues, event records, independent workers, retries, checkpoints, cancellation.
6. **Secure execution layer:** isolated sandboxes, resource limits, network egress denied by default for untrusted code, secret isolation.
7. **Data layer:** relational data, object storage, search indexes, knowledge graph where justified, backups and retention controls.
8. **Operations layer:** monitoring, logs, metrics, traces, audit records, incident response, rollback and disaster recovery.

The central orchestrator coordinates work but must not be a single point of failure. Domain services should continue safe independent operations where possible.

### 4.2 Long-running task lifecycle

Request → identity and policy checks → intent classification → plan → user confirmation when required → durable task record → specialist workers → independent review → integration tests → approval gate → execution/release → monitoring → result and evidence report.

Jobs must support idempotency keys, bounded retries, leases, checkpoints, cancellation, and dead-letter recovery. A worker restart must not silently lose accepted work.

## 5. Central Intelligence

Required modules:

- Intent Understanding
- Reasoning and Planning
- Agent Orchestrator
- Memory Manager
- Model Router
- Tool Registry
- Policy and Permission Engine
- Self-Evaluation and Source Verification
- Recovery Manager
- Cost and Quota Guard
- Audit and Observability

The model router must only select models that are configured, authorized, reachable, and within the approved cost policy. Do not imply that an external model is available unless credentials, access, and a successful health check are confirmed.

Memory must be user-controlled, scoped, inspectable, and subject to retention and deletion rules. Private data must not become public search material.

## 6. Autonomous Agent Workforce

### Executive agents
Chief Intelligence, Operations, Technology, Research, Security, Finance, and Innovation.

### Research agents
Web Research, Academic Research, Scientific Research, Technology Discovery, Market Research, Competitor Intelligence, Source Verification, and Knowledge Extraction.

### Development agents
System Architect, Frontend, Backend, Database, DevOps, Mobile, API Integration, Testing, Debugging, Security Review, and Documentation.

### Business and specialist agents
Business Discovery, Product, Marketing, Sales, Customer Support, Pricing, Financial Analysis, Growth, Media Production, Legal/Compliance Review, Education, Cybersecurity, Robotics, and Data Science.

Agents are role-scoped workers, not independent authorities. They must receive least-privilege tools, bounded budgets, task-specific context, and explicit approval gates for sensitive or irreversible actions. Independent review and evidence are required before a task is marked complete.

## 7. Universal Search and Knowledge Intelligence

Search categories:

- General web and news
- Public people/entities and organizations
- Products and commerce
- Images and video
- Academic and scientific material
- Maps and local places
- Software and developer documentation
- Files and user-provided documents
- Historical and technology research
- Semantic and conversational retrieval

Search results must show source, title, URL, publication/update date where available, and uncertainty or verification status. Entity resolution must avoid merging people with similar names without reliable identifiers. Private personal information, non-public contact details, sensitive traits, and family information must not be exposed or inferred.

Knowledge records should retain query, summary, source URLs, retrieval time, verification state, confidence, and project association. Volatile information should be rechecked before being presented as current.

## 8. Software Factory

Required stages and modules:

- Idea-to-Product and Requirements
- Architecture and threat modelling
- UI/UX design
- Frontend and backend generation
- Database and API design
- Mobile development
- AI integration
- Automated testing
- Bug diagnosis and repair
- Security and dependency checks
- Release preparation and deployment planning
- Monitoring and maintenance

Generated changes must be reviewed, tested in isolated environments, and traceable to source commits. Production release requires a separate approval gate.

## 9. Nkwasibwe CodeForge

Target capabilities:

- Git repositories, organizations, teams, public/private access
- Clone, push, pull, fetch, branches, commits, merge and rebase
- Pull requests, reviews, issues, discussions, projects, milestones
- CI/CD workflows and release management
- Package and container registries
- Webhooks, APIs, SDKs, secret management
- Dependency and security scanning
- Permissions, audit logs, backups, and recovery

CodeForge must not approve its own production changes without the configured independent review and release policy. GitHub integration may be used as an external provider where permitted; it is not equivalent to having built a fully independent Git hosting platform.

## 10. Google-compatible ecosystem

Target equivalents and integrations:

- Search, Mail, Drive, Documents, Sheets, Presentations, Forms
- Calendar, Meetings, Maps, Translate, Photos, Video
- App Market, Analytics, Advertising
- Cloud, App Backend, Device Ecosystem, Academic Research

These are capability targets, not claims of affiliation with Google or access to Google's internal systems. Each integration requires its own official API, OAuth scopes, user consent, quotas, licence review, and tests. Native Nkwasibwe equivalents should be clearly distinguished from third-party integrations.

## 11. N-Internet

Modules:

- Node Registry and Secure Enrollment
- Node Authentication and Device Management
- Private Network and Routing
- Private DNS and Service Discovery
- Secure Gateway and Network Policies
- Edge Caching and Offline Synchronization
- Network Monitoring and Traffic Analytics

N-Internet can provide a private overlay network between enrolled nodes. It cannot create global internet access, radio coverage, or connectivity where no physical network/provider exists. Nodes must be revocable, authenticated, and monitored.

## 12. Cloud and Secure Sandbox

Target capabilities:

- Compute and application hosting
- Database and object/file storage
- Backup and restore
- Containers and isolated execution
- Scheduled jobs and background workers
- Workflow execution and model inference
- Monitoring and resource scheduling

Sandbox controls:

- Isolated ephemeral environments
- CPU, memory, disk, and time limits
- Network egress denied by default for untrusted code
- No automatic injection of production secrets
- Dependency allowlists or controlled registries
- Test output capture, cleanup, and audit records

A managed cloud or hosted runtime may incur charges. It must remain disabled until cost and owner approval are explicit.

## 13. Wealth, Venture, Commerce and Finance

Target modules:

- Opportunity Discovery and Market Intelligence
- Business Planner and Venture Builder
- Product Factory and Marketing Engine
- Sales, Customer Support, Pricing, and Growth
- Marketplace and merchant tools
- Financial analysis and accounting reports
- Payment-provider integrations and settlement reconciliation

Financial functions must be ledger-based, auditable, and separated by purpose. No real money movement, lending, custody, card issuing, or regulated financial service should be enabled without licensed providers, compliance approval, and required contracts. Users must see prices before optional paid work starts.

## 14. Communications and social ecosystem

NCC remains the Nkwasibwe communications identity and service directory. Existing messaging, media, voice notes, discovery, and WebRTC calls should be maintained and hardened. Calls require internet connectivity on both devices; free NCC calling does not mean free mobile data or guaranteed connectivity.

MTN MoMo, Airtel Money, Irembo, WhatsApp, Facebook, and other third-party services must be represented honestly:
- official hand-off/links until approved integrations exist;
- official APIs and provider permissions for live integrations;
- never request or store provider PINs or OTPs;
- never claim third-party functionality is live without end-to-end verification.

## 15. Media, creativity, science, education, robotics and enterprise

Target capability areas:

- Image understanding and generation
- Audio transcription, speech, and voice interfaces
- Video understanding and production workflows
- Scientific and academic research support
- Data science and visualization
- Learning, tutoring, and personal development
- Robotics and hardware integrations through approved protocols
- Enterprise and government solutions with strict tenant isolation and compliance

Physical-world actions require device-specific safety controls, authorization, and human confirmation where risk or irreversibility warrants it.

## 16. Security, governance and resilience

- Least privilege, secure session management, and tenant isolation
- Encryption in transit and at rest where supported
- Secret management outside source control
- Input validation, output encoding, CSRF protection where applicable
- Rate limits, abuse detection, and audit trails
- Dependency scanning, SBOM, vulnerability handling
- Backups, restore drills, incident response, and rollback
- Data minimization, retention controls, export and deletion workflows
- Human approval for payments, deployments, destructive actions, and sensitive data access
- Independent service health checks and graceful degradation

## 17. Implementation and acceptance stages

### Stage 0 — Inventory and baseline
Map existing routes, pages, schemas, tests, integrations, costs, security controls, and deployment triggers. Identify what exists versus what is only documented.

### Stage 1 — Platform foundation
Identity, API gateway, permissions, audit, observability, shared UI system, error handling, and service contracts.

### Stage 2 — ChatGPT-class core experience
Conversation UX, streaming, history, attachments, file processing, memory controls, tool orchestration, search/citations, image workflows, voice interfaces, and data analysis. Each feature must be labelled according to actual availability and provider constraints.

### Stage 3 — Agent and durable task platform
Agent registry, task queue, workers, checkpoints, retries, cancellation, evaluation, and approval gates.

### Stage 4 — Search and knowledge
Multi-source retrieval, source provenance, entity resolution, saved knowledge, freshness checks, and privacy controls.

### Stage 5 — Software Factory and CodeForge
Repository workflows, code generation, sandbox tests, security checks, review, and release controls.

### Stage 6 — NCC, commerce and external services
Complete NCC device/account security, communication reliability, directory workflows, and approved provider integrations.

### Stage 7 — Cloud, N-Internet and ecosystem services
Only after cost review, security design, operational readiness, and explicit approval for any billable infrastructure.

### Stage 8 — Research, media, education, enterprise and robotics
Build and verify each domain independently with its own threat model and acceptance suite.

## 18. Definition of done

A capability is **working** only when:
1. Its UI and API are implemented.
2. Authentication and authorization are enforced server-side.
3. Unit, integration, and relevant end-to-end tests pass.
4. Failure, retry, timeout, and recovery behaviour is tested.
5. Security and privacy checks pass.
6. Cost behaviour is known and within approved limits.
7. Documentation accurately describes limitations.
8. A reproducible test or operational evidence is recorded.

A mock, placeholder, catalogue item, external link, or documentation entry must never be labelled as a live integration.

## 19. Delivery and release policy

Work is developed on feature branches and reviewed through pull requests. Do not merge to the default branch or deploy to production without explicit owner approval. Report exact commit, changed files, test runs, failures, and remaining limitations. The platform must evolve incrementally; a blueprint is not proof of implementation.

## 20. Native-first services and third-party replacement policy

### 20.1 Ownership rule

Nkwasibwe IRHCF should own the product experience, service contracts, data model, policy enforcement, user permissions, audit trail, and portability layer for its core capabilities. A third-party provider must not become a hidden mandatory dependency when a safe native implementation is feasible.

For every capability that is commonly sold as a separate service, the implementation plan must first evaluate a native IRHCF implementation. Use an external provider only when a documented technical, legal, safety, or operational constraint makes the native option infeasible or materially inferior. Record that reason, the data shared, the exit path, and any cost. A paid provider always requires explicit owner approval before activation or spend.

“Native” means code and service ownership within the IRHCF repository and its approved runtime. It does not mean that compute, bandwidth, storage, domains, electricity, or internet access have no underlying cost. Do not promise zero operating cost where resources are finite or externally metered.

### 20.2 Native service catalogue

Build these as independently testable modules with versioned internal APIs. This is a target catalogue; each item remains planned or experimental until its acceptance evidence exists.

| Native service | Owned capability target | External dependency boundary |
|---|---|---|
| N-Intelligence | Model gateway, prompt/context assembly, policy routing, local/open model runtime adapters, evaluations | A proprietary model is optional and must never be silently required |
| N-Agent Runtime | Agent registry, permissions, task planning, durable jobs, checkpoints, retries, review and cancellation | External agent frameworks are optional adapters, not the system of record |
| N-Search | Query orchestration, crawl/import pipeline for permitted sources, indexing, ranking, citations and freshness | Search APIs may be optional sources; obey robots, copyright, terms and access controls |
| N-Knowledge | User-owned documents, metadata, chunking, embeddings adapter, retrieval, provenance, export and deletion | External vector databases are replaceable adapters |
| N-Storage | File/object API, metadata, quotas, encryption, lifecycle, versioning and backup/restore | Local disk or self-hosted object storage; remote storage only by approval |
| N-Database | Relational schema, migrations, tenant isolation, connection layer, backup and restore procedures | Open-source database engines can be self-hosted; managed tiers require approval |
| N-Compute / N-Sandbox | Isolated jobs, resource quotas, artifact capture, cleanup and execution policies | Any hosted sandbox or compute service stays disabled until approved |
| N-Workflow | Visual/task workflows, triggers, schedules, event delivery, retries and audit | Third-party automation tools are optional integrations |
| N-CodeForge | Repository metadata, Git operations, code review, issues, CI orchestration and artifact registry | External Git hosts may be used as mirrors/adapters, not falsely presented as owned hosting |
| N-Communications / NCC | Identity directory, messaging, notifications, media transfer and WebRTC signalling | Carrier networks and push delivery may require platform/provider services |
| N-Analytics | First-party event schema, privacy controls, aggregation, dashboards and export | External analytics is optional and off by default |
| N-Security | Identity, device trust, policy engine, audit, rate limits, key management interfaces and incident records | Hardware-backed keys and specialist scanning may require platform support |
| N-Media Studio | Media job orchestration, transformations, metadata, queues and local tool adapters | Generation models/codecs may have hardware, licence or provider constraints |
| N-Mail / N-Calendar / N-Docs | Native notes, documents, tables, calendar events and notification workflows | Email delivery and calendar federation require standards-compatible servers or explicit providers |
| N-Payments Ledger | Internal orders, invoices, credits, usage metering, reconciliation and immutable ledger events | Real payment settlement requires regulated payment providers; never simulate it as live money movement |

### 20.3 Common service contract

Each module should expose:
- A versioned API and a stable internal capability identifier.
- A manifest declaring owner, status, data classes, permissions, resource needs and dependencies.
- A health/readiness check and a machine-readable capability status.
- Tenant-scoped authorization and audit events.
- Idempotency for writes and durable jobs.
- Timeouts, bounded retries, cancellation and graceful degradation.
- Export and deletion paths for user data.
- Unit, integration, security and relevant end-to-end tests.
- A cost classification: zero-marginal-cost local, existing approved resource, metered external, or unknown.

Unknown cost must fail closed for billable operations. A service cannot start a metered action until the user sees the price or credit amount and confirms it, and the owner has approved the provider/cost arrangement.

### 20.4 Provider adapter and portability rules

- Keep provider-specific code behind narrow interfaces; business logic must depend on IRHCF contracts, not provider SDK types.
- Maintain a native/default adapter where technically feasible and a separately labelled external adapter where approved.
- Store provider credentials only in approved secret management; never commit secrets or request PINs/OTPs in chat.
- Apply least-privilege scopes, tenant boundaries, data minimization, timeouts and provider-specific rate limits.
- Record which provider actually served a request; never label an external result as native.
- Provide migration/export and fallback plans before making a provider a critical dependency.
- Do not scrape, bypass access controls, clone proprietary source code, or violate licences/terms in an attempt to replace a provider.

### 20.5 Zero-cost execution profile

The default development profile must:
1. Use existing free tools and locally runnable open-source software where feasible.
2. Avoid new paid CI runners, hosted model endpoints, managed databases, object storage, sandboxes and monitoring tiers.
3. Keep optional provider integrations disabled unless their cost and permissions are approved.
4. Enforce a server-side cost/credit guard before any billable job, including retries and background work.
5. Stop safely when a free quota is exhausted rather than silently upgrading or switching to a paid tier.
6. Make local development possible with documented mock fixtures and optional self-hosted services.
7. Distinguish “no additional provider charge” from “no infrastructure or bandwidth cost.”

### 20.6 Implementation sequence and acceptance

Implement the shared service registry, service manifest schema, adapter interfaces, cost guard and audit events before adding many domain services. Then deliver one vertical slice at a time: native storage and file lifecycle; database and search; durable workflow/agent runtime; sandbox; CodeForge; NCC communications; media and analytics.

For each slice, publish an implementation record with:
- exact files and APIs changed;
- supported operations and known limits;
- dependency and cost inventory;
- tests actually run and their results;
- security/privacy review;
- recovery, export and deletion evidence;
- status: planned, prototype, tested, production-ready, or externally dependent.

No catalogue entry or mock is proof of a working service. Do not merge or deploy without explicit owner approval.

### 20.7 First N-Storage implementation slice

The first native file-storage engine is implemented as a backend module in `backend/core/native-file-storage.js`. It uses an explicitly configured local filesystem root and does not call a paid object-storage provider.

Implemented in this slice:
- user-scoped namespaces and strict identifier validation;
- private directory/file permissions where supported by the host OS;
- bounded per-file size, per-user byte quota and per-user file-count quota;
- random object IDs, sanitized display names and SHA-256 integrity verification on read;
- atomic temporary-file writes followed by rename;
- list, read/export, delete and usage operations;
- same-process per-user write serialization;
- automated tests for isolation, path traversal, quotas, tampering, deletion and concurrent same-process writes.

Configuration and operational boundaries:
- `IRHCF_NATIVE_STORAGE_DIR` must be an explicit absolute path; the module does not silently select an ephemeral system temp directory for production.
- Default limits are 10 MiB per file, 100 MiB per user and 1,000 files per user; deployments should set limits appropriate to available disk capacity.
- This first slice is a local filesystem engine, not replicated object storage. Quota serialization is process-local; multiple backend instances sharing the same root need a shared transactional quota/index before this can be treated as production-ready.
- Historical baseline only: this initial filesystem-only slice was superseded by the integrated PostgreSQL-authoritative, encrypted implementation in section 20.10. Its original exclusions are not a description of the current code.
- The integrated service remains opt-in and is not production-ready merely because the focused tests pass. See section 20.10 for current operational gaps and the controls that still require host-specific validation.
- A successful unit test does not prove filesystem durability, host capacity, or production readiness.

### 20.8 Encryption, authenticated API and PostgreSQL metadata foundation

The next N-Storage implementation slice adds:
- AES-256-GCM authenticated encryption with per-object random nonces and account/object-bound additional authenticated data;
- versioned key identifiers and a key-provider interface so old keys can remain available during controlled key rotation;
- an encrypted storage facade that refuses to serve legacy plaintext objects through the encrypted API;
- account-authenticated API route factory for upload, list, download, delete and usage, with per-route rate-limit hooks and account scoping derived only from the authenticated session;
- a PostgreSQL metadata schema/repository with account-scoped reads, soft deletion, transaction-scoped advisory locks and quota checks against stored ciphertext bytes.

Operational safety and status:
- Historical foundation only: the server integration, PostgreSQL-authoritative metadata, durable operation ledger, recovery worker, backup orchestration, retention, key escrow and key rotation were added in subsequent work described in section 20.10. Do not use the exclusions below as current status.
- The integrated route remains disabled unless explicitly enabled; no production environment variables, keys, database schema or persistent disk were changed by this feature-branch work.
- Keys must be random 32-byte values supplied by a protected key provider. Never paste keys into source code, issues or chat. Retain old key versions until all corresponding live objects and retained backup pairs have been re-encrypted, restored and verified, or intentionally retired under an approved policy.
- The current implementation has durable upload/delete operations and recovery, but it does not make the filesystem and PostgreSQL a single atomic transaction. Recovery, orphan reporting, immutable generations and lease fencing reduce risk; they do not eliminate every host/storage failure mode.
- The local filesystem engine is not multi-host replicated storage. Cross-process quota and metadata correctness rely on PostgreSQL, while disk capacity, durability, permissions and host-level failure handling still require deployment-specific validation.
- Remaining gaps and production-readiness requirements are listed in section 20.10.

### 20.9 Manual encrypted backup and restore prototype

A bounded manual backup/restore module now exists in `backend/core/native-storage-backup.js`:
- backup output is encrypted with the configured authenticated encryption adapter;
- backup destination must be a separate absolute directory outside the storage root;
- source snapshots reject symlinks, unexpected entries, incomplete blob/metadata pairs and plaintext objects;
- restore validates the encrypted manifest, each object's SHA-256, key identifier, account namespace and total byte count before writing;
- restore writes into a fresh staging directory and renames it into place only after the complete restore succeeds;
- backup archive size is bounded (64 MiB default) to avoid unbounded memory use.

This module is the encrypted file-archive component of the integrated full-backup flow in section 20.10. The full-backup orchestrator pairs it with an authenticated PostgreSQL metadata/operation snapshot under the shared snapshot lock, and an opt-in worker can schedule local backups and retention. Neither component uploads backups off-site or guarantees disaster recovery. A backup stored on the same host or disk is not a disaster-recovery copy. Offline key escrow is implemented separately in `native-storage-key-escrow.js`; it must be operated and tested independently.


### 20.10 PostgreSQL-authoritative native storage integration

The first integrated Native Storage vertical slice is implemented in `backend/core/native-storage-*` and `backend/routes/native-storage-routes.js`.

Implemented:
- PostgreSQL is the authoritative account-scoped object metadata and quota index. Each object has a logical UUID and an immutable physical generation key.
- File content is encrypted with authenticated AES-256-GCM before it is written to the explicitly configured local filesystem. User ID and logical object ID are authenticated as associated data.
- The API is mounted at `/api/native-storage` only when `IRHCF_NATIVE_STORAGE_ENABLED=true`. It uses the existing account JWT middleware, derives ownership only from the authenticated account, and applies the existing rate limiter.
- Endpoints: `GET /usage`, `GET /objects`, `POST /objects` (raw `application/octet-stream` upload), `GET /objects/:id`, and `DELETE /objects/:id`.
- Upload and delete intents are written to the durable operation ledger before filesystem/metadata changes. Lease ownership is renewed during long work, metadata publication and tombstoning are fenced by the live PostgreSQL lease, and physical blob generations are immutable.
- Recovery uses bounded `FOR UPDATE SKIP LOCKED` claims, lease expiry, bounded attempts and dead-letter state. It also recognizes legacy `active` operations created by earlier versions.
- Database backup format is version 4 and includes encrypted-storage metadata, operation leases, and durable key-rotation job progress. Version-2 and version-3 snapshots remain restorable; restored in-flight rotation jobs are re-queued without their old lease owner.
- Backup/restore pairs encrypted file content with an authenticated-encrypted PostgreSQL metadata/operation snapshot. Snapshot and storage mutations share a PostgreSQL advisory lock. Lock waiters release pool connections while retrying, avoiding pool starvation. A bounded `pruneBackups` operation retains the newest configured minimum and removes only complete backup pairs when they exceed the age or count policy; incomplete/unpaired files are left untouched. An opt-in scheduled worker can create a backup and then apply this retention policy; it uses an unreferenced timer, prevents overlapping runs, waits for in-flight work on shutdown, and is registered with the existing worker supervisor.
- The encryption environment adapter supports a keyring through `IRHCF_NATIVE_STORAGE_ENCRYPTION_KEYS` (JSON object mapping key IDs to 32-byte base64url keys) and `IRHCF_NATIVE_STORAGE_KEY_ID` for new writes. Retain previous key IDs until all objects and backups encrypted with them have been re-encrypted or retired. The legacy single-key variable `IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY` remains supported, but changing it without a keyring makes old data unreadable. The service now exposes a per-object `rotateEncryptionKey(userId, objectId, targetKeyId)` operation and a bounded `rotateEncryptionKeys(userId, sourceKeyId, targetKeyId, { limit, afterCreatedAt, afterId })` batch operation. It verifies the old object, writes a new immutable encrypted generation under the selected key, verifies the new ciphertext by decrypting it, compare-and-swap switches PostgreSQL metadata (including ciphertext digest) in a transaction, and only then attempts to remove the old generation. Batch pages are capped at 25 objects and return a stable cursor. A durable PostgreSQL job ledger (`native_storage_key_rotation_jobs`) now persists the cursor, counters, state, bounded attempt budget, and lease; a supervised worker resumes queued or expired jobs, pauses partial failures for operator review, and exposes account-scoped internal job status/list methods. The runtime enqueues jobs through `startKeyRotation({ userId, sourceKeyId, targetKeyId })` after initialization. The scheduler is opt-in through `IRHCF_NATIVE_STORAGE_KEY_ROTATION_INTERVAL_MS` (zero by default; enabled values must be at least 60 seconds) and `IRHCF_NATIVE_STORAGE_KEY_ROTATION_BATCH_SIZE` (1–25, default 10). No public HTTP endpoint exposes key rotation.
- The API validates file names and content types, sends `no-store` responses and `X-Content-Type-Options: nosniff`, and returns only generic server errors to clients.

Focused unit and route tests cover authenticated account isolation, upload/list/download/delete, quotas, immutable generations, AES-GCM tamper/context rejection, per-object key rotation (including compare-and-swap conflict and ambiguous-commit preservation), operation leases, stale workers, crash recovery, backup/restore, and lock contention. PostgreSQL integration tests exercise actual transaction and lease behaviour when the test database is available. CI now performs a full encrypted restore drill against an isolated PostgreSQL schema and temporary filesystem, verifying ciphertext, metadata, and the resumable key-rotation cursor. This automated test does not replace a restore drill on the eventual production host, disks, and operational procedures.

Operational configuration (not applied to production):
- `IRHCF_NATIVE_STORAGE_ENABLED=true`
- `IRHCF_NATIVE_STORAGE_DIR` — absolute persistent storage directory
- `IRHCF_NATIVE_STORAGE_ENCRYPTION_KEY` — 32-byte base64url key for legacy single-key mode; or `IRHCF_NATIVE_STORAGE_ENCRYPTION_KEYS` plus `IRHCF_NATIVE_STORAGE_KEY_ID` for keyring mode
- `IRHCF_NATIVE_STORAGE_BACKUP_DIR` — optional absolute backup directory separate from the storage directory

The server initializes the storage schemas before starting the recovery worker and mounts the API only when explicitly enabled. No production environment variable, key, persistent disk, database migration, paid service, merge or deployment has been changed.

Remaining production-readiness work:
- Configure persistent storage and backup locations only after explicit approval; verify disk capacity, permissions, ownership, backups and restore on the actual host.
- Run a documented full restore drill against a separate empty database and filesystem, including recovery from process/host interruption.
- If database restore reports an error during or after COMMIT, preserve the restored encrypted file tree until the database outcome is verified; do not automatically delete ciphertext on an ambiguous commit result.
- Backup key migration is implemented in `migrateBackupEncryptionKey(backupId, { targetKeyId })`. It validates and decrypts both `.nbackup` and `.nmeta` members before replacing either, validates the file manifest and database snapshot, re-encrypts both payloads under the target key, then decrypts and byte-compares each replacement before writing. Source files are opened with no-follow semantics and bounded by `maxMigrationBytes` (256 MiB default); replacement files are written with mode 0600, fsynced, atomically renamed one at a time, and the backup directory is fsynced after each rename. The pair is not a single filesystem transaction: interruption can leave one member under each key. The operation is idempotent and can be rerun while both old and target keys remain in the keyring; tests cover mixed-key resume, invalid/incomplete pairs, symlink rejection and missing target keys. Never retire the old key until all retained backup pairs have been migrated or intentionally retired and a restore drill with the target key succeeds.
- An offline key escrow primitive is available in `backend/core/native-storage-key-escrow.js`. It exports only explicitly selected key IDs into a versioned AES-256-GCM envelope, deriving a wrapping key from a user-supplied passphrase with scrypt. The returned encrypted bytes must be copied to a separately controlled offline location; do not commit them, place them beside the live backup directory, or log them. Imports reject envelopes larger than 64 KiB before JSON parsing or scrypt work. Use a unique high-entropy passphrase, store it separately from the envelope, and test an escrow restore in an isolated environment. CI covers key export/import, wrong-passphrase and tamper rejection, invalid key inputs, and oversized-envelope rejection. The passphrase and unwrapped keys exist in process memory during the operation; this module is not an HSM, KMS, threshold escrow, or protection against a compromised running host.
- Provide a documented backup-key migration and retention/retirement policy. The durable controller pauses a batch when any object fails and marks abandoned jobs failed after the bounded lease-attempt budget; an operator can re-enqueue the same source/target pair to resume from the saved cursor. If the metadata transaction result is ambiguous, both encrypted generations are deliberately preserved; an unreferenced generation may need later, separately fenced cleanup. The runtime also exposes `getEncryptionKeyUsage(userId)` to report live object counts and stored bytes per key ID; deleted tombstones are excluded. A key ID must not be removed from the keyring until this report shows zero live objects for it and all retained backup generations encrypted with it have been restored/re-encrypted or intentionally retired. The worker does not automatically create rotation jobs or choose which key IDs to retire.
- Perform a separate-target full restore drill, including process/host interruption and ambiguous database-commit scenarios. Add off-host backup replication, monitoring/alerting for dead-letter operations and missing blobs, audit/retention policy, malware scanning where required, and multi-host storage replication if multiple hosts are used. The scheduler is disabled unless a backup directory and an interval of at least 60 seconds are explicitly configured; local backups alone are not disaster recovery.
- The current recovery worker cannot reconstruct upload payloads if a process crashes before the encrypted blob is durably published. Such operations must be surfaced as content loss/dead-letter cases, never recreated with fabricated data.
- The global advisory lock serializes storage mutations and backup snapshots for correctness; load-test its throughput and PostgreSQL pool capacity before enabling at scale. The local filesystem is not a replicated object store.

**Status:** integrated, opt-in, test-covered native storage slice; not yet approved or verified for production use. All development changes remain zero-cost and no paid infrastructure is enabled.
