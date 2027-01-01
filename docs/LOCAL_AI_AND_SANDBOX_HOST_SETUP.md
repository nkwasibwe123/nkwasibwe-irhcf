# Local AI and Isolated Sandbox Host Setup

This guide describes the remaining infrastructure needed before the Autonomous Build Worker can generate and test candidates. It does not enable execution, approve spending, merge the PR or deploy production.

## 1. Local AI host

The backend's Local LLM adapter expects an OpenAI-compatible chat-completions endpoint.

Requirements:
- A Linux host you own or are explicitly authorized to administer.
- A locally installed inference server and model that expose the OpenAI-compatible `/v1/chat/completions` API.
- A stable private-network address reachable from the IRHCF backend.
- Host firewall rules that allow only the backend (or a private VPN) to connect.
- No public provider URL, API billing fallback or unapproved remote inference.
- Capacity appropriate to the model, context length and concurrent requests. Do not assume a mobile phone can host the build model.

Backend configuration (keep the zero-cost declaration false until independently checked):

```env
IRHCF_LOCAL_LLM_BASE_URL=http://192.168.1.20:11434/v1
IRHCF_LOCAL_LLM_MODEL=<installed-model-name>
IRHCF_LOCAL_LLM_API_KEY=
IRHCF_LOCAL_LLM_ZERO_COST_CONFIRMED=false
```

Replace the example private IP and model name with the real host values. The address above is illustrative, not a discovered host. Do not put secrets in Git.

Before declaring zero-cost, document who owns the host and verify electricity, internet/network, storage, model/runtime, API, and any metered infrastructure costs. A private IP or open-source model does not prove that operation has no cost.

## 2. Isolated sandbox host

Use a separate, dedicated Linux host or VM that you own and can administer. Do not run untrusted generated code directly on the backend host or on a personal phone.

1. Review `sandbox-runner/README.md` and `sandbox-runner/compose.self-hosted.yaml`.
2. Install Docker Engine and Compose from trusted distribution packages.
3. Create a private `.env` from `sandbox-runner/.env.example`; generate distinct long random runner and HMAC secrets.
4. Keep `IRHCF_SANDBOX_EXECUTION_ENABLED=false` and `IRHCF_SANDBOX_ZERO_COST_CONFIRMED=false` while checking host isolation and all operating costs.
5. Do not expose the runner to the public internet. If the backend is on another host, use a private VPN or an appropriately restricted private network and TLS; never publish the Docker socket.
6. Review the Docker socket's root-equivalent authority and the runner's isolation boundary before allowing any untrusted code.
7. Verify image build, health, isolation, resource limits, timeouts, cleanup after success/failure, and that no execution can occur with either safety flag false.

The current Compose file binds the runner to loopback on its host. That is intentionally not a remotely reachable endpoint; do not widen the bind to a public interface as a shortcut.

## 3. Evidence required before enabling autonomous candidate builds

Record and independently review:
- Local model host identity, model/runtime version, private endpoint, resource limits and evidence that no metered provider is used.
- Actual recurring and per-run costs for compute, electricity, storage and network.
- Sandbox host identity, Docker/runtime versions, isolation mechanism, resource quotas and cleanup evidence.
- A successful signed runner attestation from a real test run, plus health/readiness evidence.
- Confirmation that the backend can reach both services only over the intended private network.
- A tested emergency stop and proof that the worker does not run when any required gate is false.

Only after this review may an authorized operator deliberately set `IRHCF_LOCAL_LLM_ZERO_COST_CONFIRMED=true` and `IRHCF_SANDBOX_ZERO_COST_CONFIRMED=true`. These are explicit policy declarations, not automatic proof. Do not set them just to make the worker start.

## 4. Current project boundary

The worker monitor remains enabled by default and may report that execution is blocked. Candidate generation remains fail-closed until both services are real, reachable, tested and their costs are verified. The release gate can assess candidate evidence; it does not merge, publish or deploy. Production promotion still requires human authorization.
