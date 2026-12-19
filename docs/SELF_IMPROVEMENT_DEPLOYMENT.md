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

The PR contains both a backend client adapter (`backend/capabilities/sandbox-runner.js`) and an HTTP runner implementation (`sandbox-runner/server.js`) with a Dockerfile. However, the Render workspace audit found no deployed runner service. The Dockerfile installs a Docker CLI but does not provision or prove access to a Docker daemon; the runner therefore cannot be considered operational from its source code alone. The job image (`IRHCF_SANDBOX_IMAGE`) must also be built and available to the daemon. Before deployment, prove that the selected host provides a supported, isolated container runtime and that the runner can execute and forcibly clean up a real test job. Do not expose a privileged Docker socket to untrusted code or assume an ordinary Render web service provides Docker-in-Docker.

The runner must:
- run each job in a fresh, disposable container or microVM;
- disable network access from the job container;
- mount candidate files read-only;
- use an unprivileged UID, read-only root filesystem, dropped Linux capabilities, no-new-privileges, and strict CPU, memory, PID, file and time limits;
- never mount host paths, production source, database sockets, credentials, or Render service secrets into candidate jobs;
- authenticate backend-to-runner requests with a high-entropy token and HTTPS;
- kill the actual job container on timeout and clean temporary files;
- expose only the authenticated execution API and a minimal health endpoint.

A normal hosted web service does not automatically provide a Docker daemon or privileged container support. The runner server invokes `docker run`, `docker ps`, and `docker kill` on the host. Installing the Docker CLI is not equivalent to providing a daemon. The workspace currently has no deployed runner service, no verified Docker daemon, and no recorded job-image build. Verify all three before enabling candidate execution; do not weaken isolation to make deployment succeed.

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

**Status:** readiness runbook only. The backend adapter and runner HTTP source exist in the feature branch, but there is no deployed runner service, no verified Docker daemon/job image, and no configured local-model endpoint in the audited production workspace. No production activation or deployment is performed by this document.
