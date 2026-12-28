# IRHCF Sandbox Orchestrator

## Purpose

The orchestrator selects a bounded capability profile for each candidate task. It is a policy and routing layer, not an execution-isolation boundary by itself. It is wired into Software Factory candidate validation for both static checks and the Node.js/Python isolated test profiles.

## Profiles

- \`static_validation\`: validates paths and input limits, stages a disposable temporary workspace, and runs JavaScript syntax checks only. It does not execute candidate programs or test suites.
- \`node_tests\`: requests \`node --test\` from the configured remote isolated runner.
- \`python_tests\`: requests \`python -m unittest\` from the configured remote isolated runner.

Profiles are deliberately explicit. A request cannot supply an arbitrary shell command.

## Zero-spend behavior

Remote execution requires both \`IRHCF_SANDBOX_EXECUTION_ENABLED=true\` and \`IRHCF_SANDBOX_ZERO_COST_CONFIRMED=true\`. Both remain false in the current Render Blueprint. A free web-service plan does not establish that Render microVMs are free. Do not set the confirmation flag until the actual execution provider has been independently verified to cost zero.

When execution is disabled, remote test profiles return BLOCKED without making a network request. Static validation remains available.

For a live connection, configure the following on both the backend and runner service:
- `IRHCF_SANDBOX_RUNNER_URL` (backend only): the HTTPS runner endpoint.
- `IRHCF_SANDBOX_RUNNER_TOKEN`: the same high-entropy bearer token on both services.
- `IRHCF_SANDBOX_RUNNER_ATTESTATION_SECRET`: the same separate high-entropy HMAC secret (at least 32 characters) on both services.
- `IRHCF_SANDBOX_EXECUTION_ENABLED=false` and `IRHCF_SANDBOX_ZERO_COST_CONFIRMED=false` until the provider is independently verified to have no charges.

Do not generate unrelated HMAC secrets on the two services; signatures will not verify. Do not enable execution merely because the broker health endpoint returns HTTP 200.

## Resource and evidence controls

- At most 100 candidate files, 500 KB per file and 5 MB total, enforced by the existing sandbox input validator.
- At most 4 active jobs and 20 queued jobs; defaults are one active and four queued.
- Per-profile time limits are bounded; isolated commands are fixed by profile. The backend request deadline includes bounded VM provisioning, guest execution and cleanup headroom.
- The public runner authenticates the bearer token before buffering or parsing an execution request body. The microVM receives an explicit empty environment (`env={}`), deny-all egress, no inherited broker credentials, and `/dev/null` stdin. The guest command has a hard `SIGKILL` timeout.
- HAND OF GOD refuses to dispatch unless a durable execution-evidence repository is available, and only accepts the result after its evidence reference is confirmed.
- Isolated success requires a verified HMAC attestation, an accepted isolation type, a runner ID, exit code zero and no timeout.
- Ambiguous transport failures are reported as unknown after request, not falsely described as “not executed”.
- Every outcome remains NOT_APPROVED. Human review is required before promotion, merge or deployment.

## What IRHCF adds around the provider

This is intentionally more than a raw sandbox create/execute API. The IRHCF control plane adds:

- Explicit static, Node.js-test and Python-test profiles rather than accepting caller-selected shell commands.
- A FIFO admission queue with bounded active and waiting jobs, plus cancellation while queued.
- Strict path/file/total-request limits, execution deadlines and bounded captured output.
- Request-bound HMAC-SHA256 result verification and duplicate request-ID rejection in both broker implementations.
- Explicit distinction between liveness, provider control-plane reachability and a completed execution with confirmed cleanup.
- Durable execution-evidence recording in HAND OF GOD, owner-consent checks, independent review and a NOT_APPROVED promotion gate.
- Fail-closed zero-spend policy so static validation works without invoking a billable runner.

These are orchestration, safety and governance capabilities layered around the provider. They do not make Render's underlying microVM hypervisor stronger than Render's own implementation, and they do not make its usage free. The optional Docker adapter has different isolation controls but requires an independently secured dedicated Docker host.

## Important deployment gap

The Python Render broker uses Render Sandbox microVMs with deny-all network policy, but those microVMs may incur charges. The separate Node runner expects a Docker daemon and a prebuilt hardened image; it is not equivalent to a free Render web service and must not be assumed available on the current host. The current production configuration therefore stays execution-disabled.


## Runner control plane inside IRHCF

The backend exposes an authenticated read-only status endpoint:

`GET /api/capabilities/lifecycle/runner/status`

It separates broker/control-plane reachability from proven guest execution. A healthy Render API token or an available Docker daemon is not enough to claim execution readiness: the runner reports ready only after a disposable microVM/container has actually completed and cleanup has been confirmed. The verification marker is process-local and resets after a runner restart, so the first subsequent job must establish it again. It never returns the runner URL, bearer token or attestation secret. When the zero-spend gate is closed, the status check does not contact the runner. The Software Factory candidate service uses the same backend runner adapter for its Node.js and Python test profiles.

The repository also contains the isolated runner service under `sandbox-runner/`. The Render broker (`main.py`) creates a fresh deny-all microVM per job; the Docker alternative (`server.js`) requires a dedicated Docker host and hardened image. These are runner backends owned by the IRHCF codebase, not a claim that a live execution host is currently provisioned.

The runner service remains separate from the main web process because untrusted code must never execute inside the production API process. Its deployment is intentionally not auto-triggered and its execution flags remain false until the provider and all execution costs are independently verified as zero.


The microVM lifetime and client request deadline include bounded provisioning, guest execution and cleanup headroom. This prevents the backend from abandoning a request at the guest command timeout while the broker is still provisioning or terminating a VM. The runner always applies a guest-side hard timeout and attempts termination in a `finally` path.

## Request-bound attestation protocol v2

Both Python microVM broker and the optional Docker-host runner use protocol version 2. Every backend dispatch generates a fresh UUID request ID. The runner includes that ID in the HMAC-SHA256 attestation payload, and the backend requires an exact match with the request it sent. A valid old signed result therefore cannot be replayed as the response to a new job. Unknown JSON fields are rejected; source files and total request bytes are bounded. The backend also rejects an otherwise correctly signed response when the request ID differs. The HMAC proves that the configured runner broker signed the bounded result and that it is bound to this request; it is not hardware-backed remote attestation and does not independently prove the hypervisor or host isolation implementation. The isolation label is a broker assertion backed by the selected provider adapter and must not be described as a third-party attestation.

Both the Python and Docker brokers reject duplicate request IDs within the running process using bounded 10,000-entry replay caches. These are not durable idempotency ledgers across runner restarts or multiple replicas. Clients must not automatically retry an ambiguous execution request as if it had never run. Such outcomes remain unknown and require reconciliation before another attempt.

## Local test

Run:

\`node --test backend/capabilities/sandbox-orchestrator.test.js\`

The orchestrator tests use injected runner adapters to verify routing and policy. They do not prove that a production microVM or Docker execution host is deployed or available.


## Zero-cost provider decision

See [`docs/zero-cost-execution-decision.md`](./zero-cost-execution-decision.md) for the Render Sandbox billing decision and the security/release requirements for evaluating GitHub-hosted ephemeral runners. GitHub Actions being free for public repositories does not mean the IRHCF provider adapter is already integrated or execution-ready.
