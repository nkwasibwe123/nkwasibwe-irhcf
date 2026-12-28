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
