# Autonomous Build Worker

## Default operating state

The Autonomous Build Worker monitor is **enabled by default**. The backend uses `IRHCF_AUTONOMOUS_BUILD_ENABLED=true` when the variable is unset. It is registered with the worker supervisor and starts with the backend's background workers. Set the variable to `false` only for an intentional operator shutdown.

The monitor polls every 60 seconds by default and reports its runtime state through the protected operational status surface. It does not imply that build execution is authorized.

## Fail-closed execution requirements

Candidate generation starts only when all of the following are true:

- The worker is enabled and the daily proposal budget is greater than zero.
- A provider is configured. A private-network endpoint alone does not prove that inference is free: local model execution additionally requires `IRHCF_LOCAL_LLM_ZERO_COST_CONFIRMED=true`, based on independent verification of the model host and its compute, electricity, storage and network costs. Public provider endpoints cannot be classified as local. Billable provider use requires a separate explicit approval flag.
- An isolated sandbox runner is configured and its readiness check passes.
- The owner has explicitly confirmed that sandbox execution is genuinely zero-cost, or has separately approved billable sandbox use.
- The lifecycle runtime is available.

The following remain false/unset by default:

- `IRHCF_LOCAL_LLM_ZERO_COST_CONFIRMED`
- `IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_PROVIDER_USAGE`
- `IRHCF_AUTONOMOUS_BUILD_ALLOW_BILLABLE_SANDBOX_USAGE`
- `IRHCF_SANDBOX_ZERO_COST_CONFIRMED`

Do not set either zero-cost confirmation merely to make the worker run. It is a policy declaration that must be supported by independent verification of the host, compute, storage, network, API and other charges. A free web-service tier does not establish that an execution sandbox is free.

## Candidate and release boundaries

The worker may create an unpublished candidate and run bounded tests only through the configured isolated runner. It must not modify production code, register or enable a capability, change credentials, publish, merge or deploy. Candidate release readiness is assessed separately and recorded as durable evidence. Release readiness does not authorize promotion or deployment; human approval remains required for promotion.

## Current verified state on PR #669

- Monitor default: enabled.
- Worker supervisor registration: present.
- CI on the PR head: passed.
- Self-hosted Compose configuration validation: passed.
- Actual local model availability: not established by CI.
- Actual zero-cost local model host/runtime: not established by CI.
- Actual zero-cost sandbox host and runtime: not established by CI.
- End-to-end autonomous candidate build: not yet demonstrated.
- Production deployment: not performed.

The worker is therefore active as a monitor, while candidate generation correctly remains gated until the local provider and genuinely zero-cost isolated runner are configured and verified. Do not describe this as autonomous building already operating end-to-end.
