# NKWASIBWE IRHCF Autonomous Operations

## Operating model

Autonomous operations are split into guarded layers. Monitoring and evidence collection may run automatically; production-changing actions remain gated.

1. **Health monitoring** — the GitHub Actions watchdog checks the public health endpoint on a 30-minute schedule and can also be started manually.
2. **Failure analysis** — the backend self-improvement worker groups recent failed tasks and records evidence-backed proposals. It does not edit production code.
3. **Candidate construction** — the candidate build worker can run a bounded capability lifecycle only when the local model and isolated sandbox are configured and the explicit zero-cost sandbox confirmation is present.
4. **Validation and review** — candidate output must pass the required checks and remain unpublished for human review.
5. **Promotion** — production changes, migrations, credentials, merges and deployments are separate operations. Candidate approval is not deployment approval.

## Zero-cost controls

The default configuration is fail-closed:

- `IRHCF_AUTONOMOUS_BUILD_ENABLED` must be explicitly set to `true`.
- A configured local model is required for the no-billable-provider path. The worker does not silently fall back to a paid provider.
- The isolated sandbox runner must be configured and pass its health check.
- `IRHCF_SANDBOX_ZERO_COST_CONFIRMED=true` is required to authorize the zero-cost sandbox path. Do not set it unless the operator has verified that the configured runner has no billable usage.
- Billable provider or sandbox flags must remain unset/false unless the owner has separately approved the exact charges.
- The candidate build budget defaults to one proposal per rolling 24-hour window. Use `IRHCF_AUTONOMOUS_BUILD_MAX_PROPOSALS_PER_DAY=0` to disable candidate builds.
- No secrets, API keys, or tokens belong in this document or workflow logs.

GitHub Actions minutes and hosting plans are subject to the account/provider's own quota and billing terms. This workflow provisions no additional service, but operators must confirm their existing quota is free before relying on scheduled execution.

## Watchdog behavior

The watchdog performs read-only HTTP health checks. It:

- retries a small number of transient failures;
- treats HTTP 429 as rate limiting rather than an outage;
- reports repeated failures or endpoint configuration errors through a deduplicated GitHub issue;
- closes the incident after a later successful health check.

It deliberately does **not** restart Render, change environment variables, run database migrations, merge pull requests, or deploy production. Those actions can cause downtime or costs and require a separate authorized decision.

## Operator response

When a watchdog issue opens:

1. Check the workflow run and health endpoint response.
2. Check the existing Render service's health and logs using the provider dashboard; do not create a new paid service.
3. Distinguish a genuine service outage from a 429, authentication/configuration error, or unavailable health route.
4. Review recent commits and CI results before proposing a code change.
5. Reproduce the issue in tests or the isolated sandbox.
6. Open a reviewed PR with the regression test and evidence.
7. Merge or deploy only after the required checks pass and the authorized owner explicitly approves the production action.

## Verification status

A configured workflow is not proof of a healthy deployment. Record separately whether:

- the workflow YAML passed CI;
- the watchdog actually ran;
- the health endpoint responded successfully;
- a candidate passed sandbox/security/regression checks;
- a PR was reviewed and merged;
- production deployment was verified.

Never report a later stage as complete based only on an earlier stage.
