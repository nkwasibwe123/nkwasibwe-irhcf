# IRHCF isolated sandbox runner

IRHCF supports two runner adapters:

1. **Render Sandbox broker (main.py):** a Python FastAPI service that creates a fresh Render Sandbox microVM for each candidate, applies a deny-all network policy, copies only bounded source files, captures bounded output and terminates the microVM.
2. **Self-hosted Docker runner (server.js):** an alternative for a dedicated Linux VM with Docker Engine. It uses a fresh hardened container for each candidate.

The Render broker's web service can be on a free plan while the Render Sandboxes API may still incur usage charges. **A free broker plan is not proof that microVM execution is free.** The current platform budget is 0 RWF, so execution remains disabled unless an owner has verified and explicitly declared a genuinely zero-cost runner.

## Zero-spend execution gates

Both adapters require both environment variables:

- IRHCF_SANDBOX_EXECUTION_ENABLED=true
- IRHCF_SANDBOX_ZERO_COST_CONFIRMED=true

Both default to false. The second flag is a cost-policy declaration, not an automatic check of provider billing. Never set it if the sandbox provider could charge for microVM time, API calls, compute, storage or egress. A billable runner must remain disabled under the current 0 RWF budget.

The backend independently checks the same two flags before it will call the runner. The runner checks them again before creating any execution environment.

## Render Sandbox broker

The current Render service uses main.py and the render Python SDK; it does not use the Node Docker runner. Its runtime needs:

- IRHCF_SANDBOX_RUNNER_TOKEN: bearer token shared with the backend.
- IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET: a separate high-entropy secret of at least 32 characters, shared with the backend.
- RENDER_API_KEY: stored only in the Render service's secret environment.
- RENDER_WORKSPACE_ID: the intended Render workspace ID.
- Both zero-spend execution flags above, left false until a genuinely free quota is confirmed.

The broker's /health endpoint is a liveness endpoint for Render. It can return HTTP 200 while reporting ready:false and executionEnabled:false; that is intentional while execution is disabled. API credentials and a successful list-groups probe establish only control-plane reachability. The broker reports execution readiness only after a disposable microVM has completed with a traceable run ID and cleanup has been confirmed; this process-local marker resets on restart.

The broker accepts only a fixed command allowlist, at most 100 files, bounded per-file/total source size, bounded execution time and output, and safe relative paths. The current execution profiles are deliberately limited to dependency-free `node --test` and `python -m unittest`. Package-install/build commands are not enabled because guest egress is deny-all and candidate-supplied package installation would require a separately reviewed, pinned offline dependency image or snapshot. It creates a fresh microVM with NetworkPolicy(type="deny-all"), never forwards the Render API key into the guest, and terminates the microVM even when execution fails. Successful and nonzero-exit results are HMAC-SHA256 attested. The backend verifies the exact bounded result before recording test evidence.

Both brokers use request-bound protocol v2: each dispatch carries a fresh UUID included in the HMAC-SHA256 signature. The backend rejects mismatched response IDs; the Python and Docker brokers each keep a bounded 10,000-ID in-process replay cache. These caches are not durable across restarts or multiple replicas. HMAC authenticates the broker's result; it is not hardware-backed independent remote attestation.

## Self-hosted Docker alternative

Build from the repository root using sandbox-runner/worker.Dockerfile for the worker image and sandbox-runner/Dockerfile for the API image.

Run the API on a dedicated, patched Linux VM with Docker Engine access. Generate a random bearer token and a separate HMAC attestation secret; store them in a secret manager and configure them on both the runner and backend. Keep port 8080 private or behind TLS. The runner uses network isolation, CPU/memory/PID limits, a read-only root filesystem, dropped capabilities, no-new-privileges, a non-root UID and a unique disposable source workspace. Admission reserves a bounded concurrency slot before any Docker readiness probes, preventing concurrent callers from multiplying daemon checks beyond the configured run limit. On timeout it kills the labeled container and waits for the Docker daemon to confirm termination before deleting the workspace; if cleanup cannot be confirmed, it retains the workspace for operator cleanup and marks execution readiness false.

This alternative has access to the Docker daemon and must not share a host with unrelated workloads or production secrets. Container isolation is not equivalent to a microVM.

## Verification and deployment boundary

- Candidate test commands are chosen by the host from a fixed allowlist; model-generated shell commands are never executed directly.
- Missing tests, missing runner configuration, missing attestation, failed cleanup, failed tests or unknown isolation all fail closed and cannot be reported as a passing candidate.
- A successful test result is not a security review, human approval, merge, release or deployment.
- The Render sandbox service currently has auto-deploy disabled. Changes to this repository do not update that service automatically. Do not deploy or enable execution until the current service, secrets, actual provider cost and sandbox readiness have been explicitly reviewed.
