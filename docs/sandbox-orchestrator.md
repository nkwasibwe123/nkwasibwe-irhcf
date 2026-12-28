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

## Resource and evidence controls

- At most 100 candidate files, 500 KB per file and 5 MB total, enforced by the existing sandbox input validator.
- At most 4 active jobs and 20 queued jobs; defaults are one active and four queued.
- Per-profile time limits are bounded; isolated commands are fixed by profile.
- Isolated success requires a verified HMAC attestation, an accepted isolation type, a runner ID, exit code zero and no timeout.
- Ambiguous transport failures are reported as unknown after request, not falsely described as “not executed”.
- Every outcome remains NOT_APPROVED. Human review is required before promotion, merge or deployment.

## Important deployment gap

The Python Render broker uses Render Sandbox microVMs with deny-all network policy, but those microVMs may incur charges. The separate Node runner expects a Docker daemon and a prebuilt hardened image; it is not equivalent to a free Render web service and must not be assumed available on the current host. The current production configuration therefore stays execution-disabled.

## Local test

Run:

\`node --test backend/capabilities/sandbox-orchestrator.test.js\`

The orchestrator tests use injected runner adapters to verify routing and policy. They do not prove that a production microVM or Docker execution host is deployed or available.
