# Research review agent bridge

## Current behavior

`backend/core/research-review-agent-bridge.js` turns the collector's
`review-queue.json` into deterministic, role-specific review jobs. It maps
review roles to the existing HAND OF GOD workforce role catalog, rejects
unknown roles and non-HTTPS source links, deduplicates task IDs, and caps the
input queue at 500 tasks.

The default is always a dry run. Jobs are analysis-only requests and explicitly
carry `executionAuthorized: false`, `implementationAuthorized: false`, and
`productionChangeAllowed: false`. Source text is untrusted data, not agent
instructions. Review agents must not execute downloaded code or use deployment,
payment, repository-write, or production tools.

## Trusted runtime adapter contract

The application may call `dispatchResearchReviewJobs(queue, options)` only
from an authenticated backend worker after the queue has been persisted and
validated. Dispatch requires all three gates:

- `dispatchEnabled: true` from server-side configuration;
- `trustedWorker: true` established by the authenticated worker identity;
- an injected `dispatchReviewJob(job)` function backed by a real agent runtime.

The injected runtime is responsible for durable idempotency, task leases,
timeouts, cancellation, retry limits, provider budgets, output persistence,
audit events, and tool allowlists. It must return evidence-backed review
results, not implementation patches. A dispatch result is not approval to
change code.

## Still required before live agent operation

1. Persist collector output in the IRHCF database with a unique source/task
   fingerprint and retention policy.
2. Add an authenticated queue-ingestion endpoint or worker that verifies
   workflow identity, repository, commit SHA, artifact digest, and size.
3. Connect the trusted dispatcher to an actual model-backed agent runtime with
   per-role prompts and strict read-only tools.
4. Persist each agent result, citations, token/cost usage, errors, and status.
5. Add independent security review and human approval before a separate
   Software Factory candidate is created.
6. Test retries, duplicate delivery, malicious source text, provider failure,
   cancellation, and worker restart before enabling dispatch.

This bridge alone does not create continuously running agents. The scheduled
GitHub collector produces periodic research signals; a durable IRHCF worker
and supported compute provider are still required for sustained parallel work.


## Durable queue and optional automatic ingestion

The backend now includes:

- `backend/core/research-review-postgres-queue.js`: PostgreSQL persistence,
  unique task IDs, idempotent ingestion, bounded JSON payloads, worker leases,
  `FOR UPDATE SKIP LOCKED` claims, lease-token-guarded completion, bounded
  retry scheduling, and queue counts.
- `backend/core/research-review-worker.js`: one-shot and supervised polling
  worker. It processes one task per poll, retries temporary failures up to
  three attempts, and stores specialist reports. It cannot edit code or deploy.
- `backend/routes/research-review.js`: owner-authenticated queue status and
  ingestion endpoints under `/api/research-review`. An optional service bearer
  token is compared in constant time.
- `backend/server.js`: the worker is included in the existing worker
  supervisor only when explicitly enabled and when a local LLM and self-hosted
  SearXNG are configured.

### Required configuration to enable scheduled ingestion and review

1. The workflow now requests a short-lived GitHub Actions OIDC token
   (no long-lived GitHub secret is required) and sends the queue to
   `https://nkwasibwe-irhcf.onrender.com/api/research-review/ingest`.
   The backend verifies the JWT signature against GitHub's public JWKS and
   checks the issuer, audience, exact repository, main branch, scheduled or
   manual event, and exact workflow file. Pull-request runs and other workflows
   are rejected.
2. If using a different backend domain, set the matching
   `IRHCF_RESEARCH_REVIEW_OIDC_AUDIENCE` in Render and update the workflow's
   OIDC audience and ingestion URL consistently.
3. In Render backend environment, configure a supported local-model endpoint
   with `IRHCF_LOCAL_LLM_BASE_URL` and `IRHCF_LOCAL_LLM_MODEL`.
4. Only after verifying the model endpoint is genuinely local/free, set
   `IRHCF_RESEARCH_REVIEW_AGENT_ENABLED=true`. The worker remains disabled
   otherwise. The collector already gathers public GitHub release notes and
   arXiv abstracts; the review worker analyzes those supplied signals using
   only the configured local model. It does not make extra paid search calls.

The GitHub workflow delivers on scheduled or manual runs on the main branch.
It does not send queue contents from pull-request builds. The schedule runs every five
minutes when GitHub Actions permits scheduled execution; GitHub may delay or
disable schedules under platform/repository conditions. This is periodic
research, not a guarantee of uninterrupted 24/7 compute.

### Current limitations

- The API and scheduled workflow now have a defined delivery path, but actual
  automatic delivery requires the two GitHub settings and the Render secret.
- Agent review requires a configured local LLM; no hosted model or paid search
  service is called by this worker.
- Specialist reports are persisted as review results. They are not converted
  into software changes. A separate evidence review, security review, tests,
  candidate build, and human approval remain mandatory.


## Owner-approved handoff to Software Factory

Completed research reviews can now be handed to the existing task engine through
`POST /api/research-review/:taskId/approve-implementation`. This endpoint
requires an authenticated platform-owner session (not a GitHub OIDC workflow
token), the exact approval phrase `APPROVE_IMPLEMENTATION`, and a bounded
owner-written implementation scope. It also requires a completed specialist
review set including an independent security report.

The approval service records the owner, scope, source review, and resulting task
in PostgreSQL. It uses a unique task metadata key to recover safely after a
process restart and prevent duplicate Software Factory tasks. It creates a
normal IRHCF task tagged `source=irhcf_software_factory_request` and
`workspace=build`, which routes into the existing Software Factory candidate
pipeline. The task prompt requires inspected base-file SHA-256 fingerprints,
a complete structured patch, tests, and documentation.

This handoff only creates a candidate build task. The existing candidate
service stages patches outside the production repository. Its validation
reports whether static checks ran, whether an isolated runner was available,
and whether attested tests passed. It does not merge or deploy. Human review
and a separate promotion gate remain required.


### Owner identity prerequisite

Implementation approval is deliberately fail-closed: the authenticated
`req.user.id` must exactly equal `HAND_OF_GOD_OWNER_USER_ID`. There is no
email-only fallback and a GitHub Actions OIDC token cannot approve a build.
The authenticated database user ID is also used as the owner of the new task.
If the configured long numeric owner ID is an external platform ID rather than
the ID actually emitted by IRHCF authentication, an explicit, verified
external-ID-to-database-user mapping is required before this endpoint can
approve builds. Do not weaken the check or substitute an email match.


Example owner approval request (after a completed review and only from the
authenticated owner session):

```http
POST /api/research-review/<64-character-task-id>/approve-implementation
Authorization: Bearer <owner-session-token>
Content-Type: application/json

{
  "approvalPhrase": "APPROVE_IMPLEMENTATION",
  "scope": "Implement the reviewed feature, add regression tests, and keep all changes in an isolated candidate workspace."
}
```

The task is created under the authenticated database account. When an owner
email is configured for account attribution, the email lookup must resolve to
the same database account as the authenticated session; otherwise approval is
rejected. The owner ID remains the authorization check and there is no
email-only authorization fallback.
