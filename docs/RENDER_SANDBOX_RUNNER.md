# IRHCF Render Sandbox Runner

This is a separate control-plane service. It does not execute candidate code on its own web-service host. Each candidate run is sent to a fresh Render Sandbox microVM with network egress disabled, then the microVM is terminated.

## Deployment

The root Render Blueprint adds `nkwasibwe-irhcf-sandbox-runner`. Before enabling autonomous candidate builds:

1. Confirm Render Sandboxes are enabled for the target workspace and review current sandbox pricing/limits.
2. Set the runner service's `RENDER_API_KEY` to a dedicated Render API key with the minimum workspace permissions required for sandbox operations.
3. Confirm `RENDER_WORKSPACE_ID` matches the workspace where Sandboxes are enabled.
4. Copy the runner service's generated `IRHCF_SANDBOX_RUNNER_TOKEN` into the backend service's secret environment variable with the same name.
5. Set the backend's `IRHCF_SANDBOX_RUNNER_URL` to the runner's HTTPS service URL.
6. Deploy both services and verify the runner's `/health` returns `ok: true`.
7. Keep `IRHCF_AUTONOMOUS_BUILD_ENABLED=false` and `IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_SANDBOX_USAGE=false` unless the owner has explicitly approved a sandbox spend budget after reviewing current pricing.
8. Billable model-provider use is a separate approval controlled by `IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_PROVIDER_USAGE`; approving one does not approve the other.

Do not put the Render API key in the backend's candidate source or pass it into a sandbox. The API key stays in this broker service; candidate microVMs receive no environment secrets and use `deny-all` network policy.

## Protocol

- `GET /health`: validates required configuration and calls the Render Sandboxes groups API. The response is ready only when the configured credential can reach that API.
- `POST /v1/execute`: bearer-authenticated protocol v1 endpoint compatible with `backend/capabilities/sandbox-runner.js`.
- Accepted commands are an exact allowlist. Candidate filenames are flat, bounded and validated; duplicate names, null bytes, oversized payloads and unknown commands are rejected.
- Each execution creates a fresh microVM, waits for readiness, uploads only the explicitly supplied candidate files, executes with a guest-side deadline, bounds output and terminates the microVM in a `finally` path.
- A missing exit event, non-zero exit, timeout, output overflow or unconfirmed cleanup is never reported as a successful test.
- Sandbox output is untrusted evidence. It cannot authorize deployment, promotion, secrets access or production changes.

## Cost and availability

Render Sandboxes are a separately metered execution resource. The runner web service being on a free plan does not make microVM execution free. Keep autonomous build execution disabled until the owner has reviewed the current price, workspace limits and a hard spend budget. Sandboxes are beta and workspace enablement must be verified; code deployment alone does not grant access.

## Recovery

If the broker loses its connection after a sandbox is created, the SDK operation may have completed remotely. Check the recorded sandbox ID and Render workspace before retrying. A caller timeout is not proof that remote execution stopped. Cleanup failures are logged with the sandbox ID and the request fails closed.


## Autonomous build budget guard

The backend worker enforces a rolling 24-hour proposal cap with `IRHCF_AUTONOMOUS_BUILD_MAX_PROPOSALS_PER_DAY` (default: `1`; set to `0` to disable candidate builds). It also requires the separate explicit `IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_SANDBOX_USAGE=true` gate before it can contact the runner or start any candidate lifecycle. Billable model-provider use has its own `IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_PROVIDER_USAGE=true` gate. These are authorization gates, not dollar-denominated spend caps: one proposal can still create several microVM runs for tests, regression and bounded repairs. Keep both billable gates false until a hard spend budget and current Render metering have been reviewed.
