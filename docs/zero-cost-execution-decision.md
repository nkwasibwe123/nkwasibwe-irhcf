# Zero-cost isolated execution: provider decision

## Decision

Do not enable Render Sandboxes under the current 0-RWF monthly budget.

Render's published pricing lists Sandboxes as usage-billed. The default `1c-2g` plan incurs active CPU charges and provisioned-memory charges while the sandbox is not suspended. A Free Render web-service plan only covers the broker service; it does not make the microVM workload free. Therefore keep both `IRHCF_SANDBOX_EXECUTION_ENABLED=false` and `IRHCF_SANDBOX_ZERO_COST_CONFIRMED=false`.

Official references (checked 2026-12-28):
- https://render.com/docs/sandboxes-limits
- https://render.com/pricing

## Candidate zero-cost provider to evaluate

This repository is public. GitHub documents standard GitHub-hosted runners as free and unlimited for public repositories. Standard `ubuntu-24.04` jobs use a fresh 4-vCPU, 16-GB VM per job. This is a possible alternative execution provider that does not require provisioning a Render Sandbox.

Official references:
- https://docs.github.com/en/actions/concepts/billing-and-usage
- https://docs.github.com/en/actions/reference/workflows-and-actions/workflow-syntax

This is an eligibility fact, not proof that IRHCF has integrated the provider or that all future GitHub policy/availability is guaranteed. Confirm repository visibility and current billing terms before relying on it.

## Required architecture before enabling it

1. A trusted workflow definition must live on the protected default branch; never execute a workflow file supplied by the candidate branch.
2. Candidate source must be fetched as data from an immutable commit SHA, not executed by checkout hooks or build scripts on the host.
3. Run candidate commands only inside a disposable, unprivileged container on the fresh GitHub-hosted VM. Use a fixed command allowlist, no Docker socket mount, no host filesystem mounts except a read-only candidate tree, no secrets or tokens in the guest, no network access from the guest, resource/time/process limits, and bounded output.
4. The workflow job must have the minimum possible `GITHUB_TOKEN` permissions and must not receive Render, GitHub App, database, payment, or model-provider secrets.
5. Do not execute fork-controlled workflows with privileged triggers or expose secrets to candidate code. Treat candidate source, stdout, stderr, artifacts and test reports as untrusted input.
6. Bind every result to a unique request ID and immutable source SHA. Verify the workflow run identity, expected commit, conclusion, artifact digest and result schema before accepting evidence.
7. Persist evidence durably in HAND OF GOD before returning success. Reconcile timed-out or ambiguous runs; never retry an unknown execution as though it did not run.
8. Keep all candidates `NOT_APPROVED`. Human review and explicit promotion remain mandatory; the runner must never merge or deploy.
9. Enforce per-user concurrency, daily run limits, queue limits, maximum source bytes, maximum output bytes and an execution deadline. Keep artifact retention bounded.
10. Prove the complete path with adversarial tests: no secret visibility, no network from guest, no privilege escalation path exposed, replay rejection, mismatched SHA rejection, cancellation, timeout, artifact tampering, and durable evidence recovery.

## Integration status

Not implemented by this decision document:
- GitHub Actions workflow-dispatch integration from the backend.
- Secure result polling and artifact ingestion.
- A production provider adapter and durable idempotency ledger.
- End-to-end production execution proof.

Until those pieces are implemented and tested, Software Factory may perform static validation only; isolated Node/Python tests remain blocked. Do not set the zero-cost confirmation flag simply because GitHub Actions is free for public repositories.

## Release gate

The provider may be enabled only after all requirements above pass in CI and a real, non-secret-bearing canary run has produced verified durable evidence. If GitHub changes public-runner billing, policy, or availability, fail closed and disable dispatch until the cost assumption is revalidated.
