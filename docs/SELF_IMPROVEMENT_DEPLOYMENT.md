# Self-improvement deployment and activation runbook

This runbook is an operational checklist for PR #276. It does not claim that autonomous candidate building is active. Keep it disabled until every prerequisite below is verified.

## Current safe defaults

- `IRHCF_AUTONOMOUS_BUILD_ENABLED` is opt-in and defaults to disabled.
- Billable model use is separately gated by `IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_PROVIDER_USAGE`.
- A local model is preferred when configured.
- Candidate code is not merged, registered, enabled, published, or deployed by this worker.
- The build worker must fail closed when the isolated runner is missing or unhealthy.

## Required runtime configuration

Configure these on the IRHCF backend service only after the corresponding infrastructure exists:

| Variable | Purpose | Requirement |
|---|---|---|
| `IRHCF_LOCAL_LLM_BASE_URL` | OpenAI-compatible local model endpoint | Optional if billable provider use is explicitly approved |
| `IRHCF_LOCAL_LLM_MODEL` | Model identifier accepted by that endpoint | Required with local model URL |
| `IRHCF_LOCAL_LLM_API_KEY` | Optional local gateway token | Only if the gateway requires it |
| `IRHCF_SANDBOX_RUNNER_URL` | HTTPS URL of the separately hosted isolated runner | Required |
| `IRHCF_SANDBOX_RUNNER_TOKEN` | High-entropy bearer token shared with the runner | Required; store as a secret |
| `IRHCF_AUTONOMOUS_BUILD_ENABLED` | Enables proposal-to-candidate worker | Keep `false` until all gates pass |
| `IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_PROVIDER_USAGE` | Explicit approval for paid model calls when no local model is configured | Keep `false` for local-first operation |
| `IRHCF_AUTONOMOUS_BUILD_INTERVAL_MS` | Candidate queue polling interval | Optional; default is 60000 ms |

For free, self-hosted discovery, configure `SEARXNG_BASE_URL` and set `IRHCF_CAPABILITY_DISCOVERY_ENABLED=true`. Discovery is separate from candidate building and must not be represented as proof that a capability has been implemented.

## Isolated runner requirements

The deployed runner is a separate Render web service that acts only as a control-plane broker. Candidate code is sent to a fresh Render Sandbox microVM using the Render Sandboxes SDK. The runner requests `NetworkPolicy(type="deny-all")`, uploads only bounded candidate files, executes an exact allowlisted command, limits execution/output, and attempts termination in a `finally` path. The Render API key remains in the broker and is never forwarded to the guest.

Current deployment evidence (2026-12-22):
- The dedicated service `nkwasibwe-irhcf-sandbox-runner-agsz` exists on Render and its latest deployment is LIVE.
- Runner logs show repeated `GET /health` responses with HTTP 200 and successful HTTP 200 calls to the Render Sandboxes groups API.
- The backend service is LIVE and has the runner URL/token configuration set.
- PR #423 corrected shell execution from `/workspace`; its Sandbox runner safety checks workflow completed successfully and the fix was merged/deployed.
- A real `POST /v1/execute` against a newly created microVM has NOT yet been verified. Health checks prove API reachability, not guest execution or cleanup.
- A follow-up hardening change (PR #424) adds strict request-field rejection and correct timeout rounding. It must pass CI and be reviewed before deployment.
- A working local model endpoint has not yet been proven in production. Do not infer model readiness from configuration alone.

Before activation, verify:
- authenticated execution succeeds for a harmless passing test in a real microVM;
- a non-zero exit is reported as failure;
- timeout and output limits are enforced;
- sandbox termination is confirmed after success, failure, timeout and output overflow;
- no production credentials or secrets enter the guest;
- network egress is denied from the guest;
- the backend-to-runner health check succeeds from the backend runtime;
- Render Sandbox metering, quotas and a hard spend limit are understood and approved.

The Render runner web service being on a free plan does NOT make microVM execution free. Do not enable autonomous builds until real execution/cleanup tests, security review, recovery checks, local-model readiness and cost approval are complete.

## Activation sequence

1. Merge only after code review, all required CI checks, and dependency/security review pass.
2. Deploy the backend with autonomous candidate building still disabled.
3. Verify `GET /api/health`, authenticated `GET /api/self-improvement/status`, database schema initialization, and worker-supervisor state.
4. Deploy the runner in a separate failure and security boundary; verify its health identity and an adversarial test suite.
5. Configure the two runner secrets on the backend and verify the backend can reach the runner health endpoint.
6. Configure a local model endpoint and run a real generation test. Confirm that the selected model can follow bounded implementation instructions; configuration alone is not proof.
7. Keep autonomous building disabled while creating and evaluating a harmless test proposal. Confirm it reaches a sandbox-only candidate and cannot mutate production.
8. Only after explicit owner approval, enable `IRHCF_AUTONOMOUS_BUILD_ENABLED=true`. Keep billable provider usage disabled unless separately approved.
9. Observe one complete proposal lifecycle: research, implementation, tests, repair if needed, final evidence, and a blocked/unpublished candidate ready for human review.
10. Confirm no automatic merge, deployment, publication, credential changes, or production registry mutation occurred.

## Rollback and outage handling

- Disable candidate building by setting `IRHCF_AUTONOMOUS_BUILD_ENABLED=false` and redeploying.
- Revoke/rotate the runner token if the runner is exposed or compromised.
- Stop the runner and preserve sanitized logs and lifecycle records for investigation.
- Restore the last known-good backend deployment if a backend regression is detected.
- The in-process worker supervisor cannot recover a full host, database, network, or region outage. Keep independent monitoring and tested database backups.

## Acceptance evidence required before claiming autonomous candidate building is active

Record the deployed commit, deployment ID, environment, runner identity/health result, local model identity, proposal ID, lifecycle ID, sandbox execution result, test output, security/regression results, and timestamp. A green CI run or a configured environment variable alone is not sufficient evidence.

**Status (2026-12-22):** Runner broker deployment is LIVE and its health/API connectivity is verified; real microVM execution and cleanup remain unverified. PR #423 is merged and deployed. PR #424 is open pending CI/review. Local-model readiness is unverified. Autonomous candidate building remains disabled. This document does not authorize production activation.
