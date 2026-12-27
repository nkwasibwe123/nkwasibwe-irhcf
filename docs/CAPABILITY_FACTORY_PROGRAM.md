# Nkwasibwe IRHCF — Capability Factory Program

**Program name:** Nkwasibwe as Right Hand of God  
**Status:** active discovery and architecture program; this document is a plan, not a claim that all capabilities exist.  
**Baseline inspected:** main at a1a409c3918e479bd5f3166a3b0d8c8671440138 (2026-12-19).

## Mission

Build an original, modular, mobile-first capability platform that combines personal AI, research, software creation, media production, learning and self-development, social communication, browser/download utilities, commerce, and cloud/factory operations. Learn from public product behavior; do not copy proprietary source, branding, private APIs, or bypass platform controls.

A feature is not complete because a menu item or mock UI exists. It is complete only when its authenticated user journey works end-to-end, persists correctly, handles failures, passes tests, and has deployment evidence.

## Product families and capability inventory

### 1. AI assistant and model gateway
- Multi-provider adapters and model routing; text, reasoning, structured output, tool calling, streaming and conversation continuation.
- Web search, deep research, source inspection, citations, freshness and conflicting-source handling.
- File/image/audio/video understanding; document extraction, summarization, comparison and Q&A.
- Image generation/editing; speech input/output; transcription; live voice; video and music generation when a provider/runtime is actually available.
- Data analysis, charts, code execution in an isolated sandbox, artifact generation, export and downloads.
- Projects/workspaces, durable chat history, user-controlled memory, custom assistants/skills, reusable instructions and scheduled tasks.
- Usage, quota, cost transparency, model/provider selection, local/offline fallback where technically feasible.
- Tool permissions, prompt-injection defenses, output validation, confirmation for sensitive actions.

### 2. Research and knowledge
- Search planning, browser retrieval, multi-source research, source quality/date/credibility checks, citations and report export.
- Personal and team knowledge libraries, folders, metadata, OCR/extraction, semantic search, document comparison, versioning and access control.
- Research projects, evidence tables, reproducible notes and scheduled monitoring.

### 3. Software Factory / Nkwasibwe as Right Hand of God
- Requirements discovery, architecture, stack selection, project scaffolding and file editing.
- Web apps, websites, APIs, mobile/desktop apps, scripts, database systems, integrations and documentation.
- Specialist agents for product, research, architecture, coding, UI, QA, security, accessibility, performance and release.
- Dependency-aware orchestration, persistent jobs, progress events, pause/resume/cancel, bounded retries and recovery.
- Sandboxed execution, tests, builds, lint/type checks, security/dependency scans, browser tests and artifact inspection.
- Failure diagnosis → minimal patch → regression tests → full verification → preview → user-approved release.
- GitHub integration, branch/PR workflows, Render deployment, environment/secrets management, logs, metrics, rollback and post-deploy smoke tests.
- Self-improvement discovers missing capability from user requests, errors, failed tasks, provider gaps and research; proposes a capability spec; researches alternatives; builds in an isolated branch/sandbox; runs benchmark/security/regression tests; asks approval before merge/deploy. Never allow model output to rewrite production or grant itself privileges.

### 4. Media Studio (CapCut / YouCut-inspired capability map)
- Timeline editing with multiple video/audio/image/text tracks; trim, split, merge, reorder, crop, rotate, speed curves, reverse and transitions.
- Filters, color correction, keyframes, masks, chroma key/green screen, background removal/replacement, stabilization and enhancement.
- Auto captions, transcript-based editing, translation/dubbing, text-to-speech, voice-over, noise reduction, voice effects and audio mixing.
- Templates, stickers, titles, motion graphics, overlays, beat sync, sound effects and licensed/owned asset libraries.
- Photo slideshows, image editing, resize/aspect-ratio presets, thumbnails and social-format exports.
- AI script/storyboard, text/image-to-video, scene selection, smart reframing and creator workflows when a real model is configured.
- Export profiles, codec/resolution/bitrate/frame-rate controls, preview, render queue, resumable jobs and validated output.
- Asset provenance, copyright/licensing metadata and provider/compute cost controls.

### 5. Browser and download manager (Phoenix-inspired)
- Multi-tab browser shell, bookmarks, history, search-engine selection, private browsing, safe browsing and data-saving controls.
- Download detection only for content the user is authorized to access and the source permits downloading; queue, pause/resume where supported, retry, progress, file manager, previews and media playback.
- Status saver only for media the user is authorized to view/save and where platform rules allow it.
- Do not bypass DRM, paywalls, login restrictions, signed URL protections, or YouTube/platform download policies.

### 6. Chat with Friends / social platform
- Account/profile, profile completeness checklist, discovery, friends/followers, requests, blocking, reporting and privacy.
- Private and group chats, durable message history, delivery/read state, typing/presence, search, replies, reactions, forwards, pinned messages, polls, channels, bots and attachments.
- Voice notes and audio/video calls only after realtime infrastructure and mobile permissions are deployed and tested.
- Feed, stories/status, posts, comments, reactions, shares, bookmarks, hashtags, mentions, threads and communities.
- Short-video vertical feed, creator profiles, upload/transcoding, captions, recommendations with controls, watch history and playlists.
- Long-form video channels, subscriptions, playlists, search, watch-later, analytics and copyright/report workflows.
- Professional profiles, skills, experience, company pages, job listings, applications and networking.
- Telegram/WhatsApp/Instagram/Facebook/X/LinkedIn/YouTube account linking only through official APIs, granted OAuth scopes, provider approvals and explicit user consent. A native IRHCF feature is not the same as access to another platform's private network.

### 7. Account, profile, identity and security
- Registration and login, Google/Facebook/Instagram/X/LinkedIn/phone/email providers only where official OAuth/verification access is available; secure account linking and collision prevention.
- Forgot-password flows with verified email/phone recovery codes, one-time expiry, rate limits, anti-enumeration and session revocation.
- Profile completeness may remain below 100%; show missing items, why they matter and a direct path to complete them. Do not block ordinary use unless a specific regulated/high-risk feature requires verification.
- Professional documents vault: CV, diplomas, certificates, insurance, Mutuelle, permits, identity/property records and other user-selected documents; encrypted storage, explicit visibility, retention, export/delete and access logs.
- Preferences, interests, dislikes, goals and accessibility/language settings are optional, editable and consent-based.
- Security center: passkeys/WebAuthn, device-bound biometrics via OS authenticator, PIN/password, recovery codes, trusted devices, sessions, login alerts and risk-based step-up verification.
- **Biometric safety constraint:** browser/server must not collect or store raw face images, fingerprint scans, or voiceprints as authentication templates. Use Android BiometricPrompt / platform passkeys so biometric matching stays in the device's secure hardware/OS. A website cannot enroll ten fingerprints or guarantee device-wide biometric enrollment; the OS/device owner manages enrolled biometrics. Voice is not a safe sole authentication factor; if voice verification is offered, it needs liveness/anti-replay, explicit consent, fallback and specialist security review.
- Security scope selector: IRHCF account only, selected connected integrations, or device-level protection only where a supported native OS API and user permission exist. IRHCF cannot silently control security for every phone app.

### 8. Nkwasibwe Market and payments
- Buyer/seller/admin roles, listings, categories, search, filters, recommendations, cart, checkout, orders, fulfillment, returns, refunds, reviews, disputes and support.
- Seller onboarding and identity checks, inventory, storefront, messaging, analytics, commission, payout requests and reconciliation.
- Separate marketplace ledger from account/profile; provider-hosted payments, signed webhooks, idempotency, currency/minor-unit handling and audit logs.
- Never store raw card data. Do not claim live payment support until provider eligibility, sandbox/live transactions, refunds and settlement are verified.

### 9. Google ecosystem and cloud
- Google sign-in and consent-based connectors for Workspace: Gmail, Drive, Docs, Sheets, Slides, Calendar, Meet and Chat; scope minimization and revocation.
- YouTube Data/API features only within official API quotas and policy; Maps/Places/Geocoding only with authorized keys, billing and terms.
- Google Cloud integration roadmap: Cloud Run, Storage, Pub/Sub, SQL, Secret Manager, IAM, monitoring/logging, Vertex AI/Gemini and agent tooling, with least privilege and budget alerts.
- Render integration: deploys, services, cron/workers, Postgres, Key Value, logs, metrics, environment groups, domains and rollback. Secrets stay server-side.
- "All Google" is not one permission: each API/product has separate scopes, quotas, billing, terms and verification. Build an integration registry with readiness status and setup guidance.

### 10. Self Development and personal intelligence
- Growth assessment, life areas, values, strengths, learning needs and user-owned goals.
- AI life coach, daily/weekly/monthly plans, milestones, habit routines, journaling and reflection.
- Skills academy, lessons, exercises, quizzes, projects, progress evidence and earned certificates.
- Leadership, communication, critical thinking, emotional intelligence, career, entrepreneurship, financial literacy and productivity.
- Performance analytics based on completed actions and evidence, not arbitrary scores; explain uncertainty and let users correct/delete personal data.
- Wellbeing guardrails: coaching is not medical, legal or financial professional advice; crisis or high-risk cases route to appropriate support.

## Capability discovery and self-improvement loop

1. Capture the user's requested outcome and acceptance criteria.
2. Check capability registry, code, tests, provider configuration and deployment evidence.
3. If missing or failing, explain the exact gap and evidence; do not pretend it exists.
4. Research at least five relevant current products/docs for the capability; record strengths, limits, privacy, cost, accessibility and APIs.
5. Create a capability spec, dependencies, threat model, data model, API contract and test plan.
6. Implement in a feature branch and isolated sandbox with least-privilege tools.
7. Run unit, integration, regression, security, accessibility, performance and mobile tests.
8. Compare candidate to baseline benchmarks; reject regressions and unsafe behavior.
9. Request human approval for merge, credentials, payments, publishing, data deletion and production deployment.
10. Deploy only after approval; run live smoke tests and inspect the real result.
11. Update the capability registry with evidence, provider dependencies, costs, known limits and rollback plan.

## Cross-cutting quality gates

- Mobile-first Android UX, desktop responsive, accessibility and localization (Kinyarwanda and English first).
- Strong authentication, account/tenant isolation, authorization on every endpoint, CSRF/CORS/rate limits, secure uploads, audit trail and secrets management.
- Privacy by design, consent, data minimization, export/delete, retention policy and encryption in transit/at rest.
- Durable database migrations, backups, restore drills and no reliance on ephemeral hosting disk for permanent user files.
- Observability: structured logs, request IDs, metrics, traces, queues, alerts and truthful task progress.
- Reliability: idempotency, timeouts, bounded retries, cancellation, recovery and graceful provider outage handling.
- Cost controls: local/free baseline where practical, quotas, budget alerts and user disclosure before paid provider operations.
- Every module has a real API, persisted data, ownership checks, tests, docs, status and end-to-end evidence.

## Baseline audit — confirmed from repository source (not production proof)

- Existing foundations include task orchestration, specialist-agent execution, search/research, capability lifecycle/sandbox components, self-improvement proposals, local transcription setup, media routes, Google OAuth helper, social routes/UI, profile-document storage, marketplace routes and payment ledger-related components.
- Self-improvement currently scans failed tasks and stores evidence-backed proposals. Its status explicitly reports automatic production code changes and deployments as false; it does not yet implement autonomous capability discovery → sandbox implementation → benchmark → reviewed promotion.
- Google OAuth helper exists, but that alone does not prove Gmail/Drive/Calendar/Docs/Sheets/Meet/YouTube/Maps/Cloud features are connected or verified.
- Social and marketplace research/roadmaps exist, and code foundations are present; do not infer full parity with WhatsApp, Facebook, Instagram, TikTok, Telegram, X, LinkedIn, Phoenix or production-grade marketplace from those foundations.
- Media editing code exists, but advanced timeline/editor parity and AI generation depend on implementation, FFmpeg/runtime, storage, models, provider access and device performance.
- Repository tests and source inspection do not prove Render production deployment, credentials, billing, OAuth verification, live provider calls or mobile end-to-end behavior.

## Delivery sequence

P0: current-main/deployment/health baseline, full route/schema/UI inventory, security and test baseline.  
P1: capability registry + gap detector + evidence-backed self-improvement workflow; no blind production writes.  
P2: account/profile/security and document vault hardening.  
P3: self-development complete vertical slice (assessment → goals → habits → coach → progress).  
P4: assistant/model gateway, research, files and durable memory/projects.  
P5: media editor pipeline and local-first capabilities.  
P6: social graph, messaging, feed, media, creator/video, integrations and download manager.  
P7: marketplace buyer/seller/payment journeys and reconciliation.  
P8: Google/Cloud/Render integration registry and operations console.  
P9: full cross-workspace integration, accessibility, load/security testing, staged deployment and restore drills.

Each phase must be split into small PRs with measurable acceptance criteria. Maintain a public-facing capability matrix distinguishing **implemented**, **tested**, **provider-configured**, and **production-verified**. No claim of "everything" until every row has evidence.


## Implementation update — Software Factory and account access

The HAND OF GOD / Software Factory workspace routes its requests into the persistent task engine with a dedicated software-engineering execution contract. The task is expected to inspect the project, define acceptance criteria, create complete source files and required configuration/tests, preserve existing work, and report real verification evidence. Specialist analysis is delegated through the configured task-team path; unavailable adapters must be reported rather than simulated.

### Software project artifacts
- Web projects request the standard HTML/CSS/JavaScript/README bundle.
- General Node.js projects request README, package manifest, entry point and test file.
- Python projects request README, requirements file, main module and test module.
- API/backend projects request README, package manifest, server entry point and test file.
- Additional explicitly named files are included in the expected artifact set.
- JavaScript, JSON, HTML and CSS receive bounded static checks; project bundles are checked for required files and package-manifest JSON validity.
- Static checks are not runtime tests. The production sandbox runner remains separately gated and unverified; generated code must not be described as executed or production-ready until an approved isolated runner actually executes it and its tests pass.

### AI and spending policy
The Software Factory uses the AI and specialist-task adapters already configured by IRHCF; this change does not embed or reproduce OpenAI's proprietary ChatGPT model. Quality and coding depth depend on the currently available local model or genuinely free, verified provider quota. The spending cap remains 0 RWF. No paid model, paid sandbox or billable compute may be invoked.

### Account access and recovery
- The public entry screen exposes Sign in and Sign up; account creation uses the existing registration endpoint and password hashing.
- Forgot password creates a cryptographically random, single-use token, stores only its SHA-256 hash, expires the token after 30 minutes by default, and limits each account to three requests per hour.
- Recovery responses do not reveal whether an email address has an account.
- Successful password reset increments the account token version and invalidates previously issued sessions.
- Email delivery is intentionally fail-closed. It requires a Resend API key, a verified sender address, and an explicit operator confirmation that the selected mail plan is free: `RESEND_API_KEY`, `RESEND_FROM_EMAIL`, and `RESEND_FREE_TIER_CONFIRMED=true`. Without those settings, the recovery endpoint returns a clear unavailable status; it does not pretend an email was sent.
- No production secrets, mail-provider account, database, or deployment settings are changed by this code change.
