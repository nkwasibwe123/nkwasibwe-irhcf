# Nkwasibwe IRHCF — Zero-cost operating policy

**Owner budget: 0 RWF/month.** The platform must fail closed rather than create paid usage, upgrade a plan, or silently consume a paid provider quota.

## Enforced defaults

- `IRHCF_ZERO_COST_MODE=true` is the safe default.
- Unknown, paid, and unverified external AI providers are not eligible in zero-cost mode.
- OpenAI, Gemini, and Groq remain supported provider integrations; API-key presence alone never authorizes a paid request.
- Free cloud quota is eligible only when the provider is explicitly classified as `free_quota`, quota is marked available, and current terms are verified.
- Turning `IRHCF_ZERO_COST_MODE` off alone does not authorize paid requests. Paid calls require `IRHCF_PAID_AI_ENABLED=true`, a positive integer `IRHCF_AI_MONTHLY_BUDGET_RWF`, and `IRHCF_AI_SPEND_GUARD_READY=true`.
- `IRHCF_AI_SPEND_GUARD_READY` must remain unset/false until persistent usage metering, atomic budget reservation, reconciliation, and hard-stop tests are implemented and production-verified. This change deliberately does not enable paid calls.
- A local model is eligible only when both `IRHCF_LOCAL_LLM_BASE_URL` and `IRHCF_LOCAL_LLM_MODEL` are configured.
- A provider advertised as `free_quota` is eligible only when remaining quota and provider terms have been explicitly verified by the runtime.
- Sandbox execution and autonomous builds remain disabled; no Render microVM may be created.
- If a free replacement is not available, the feature reports BLOCKED/UNAVAILABLE instead of falling back to a paid service.

## Replacement strategy and present limitations

| Paid capability | IRHCF-owned/free-first replacement | Current limitation |
|---|---|---|
| Hosted LLM APIs | Local open-weight model through the OpenAI-compatible local adapter; later a device-side Android/browser runtime | A working general-purpose local model is not yet verified in production. |
| Paid code sandbox | Static analysis, repository tests, mock adapters, and local tests | Untrusted candidate code cannot safely execute on the backend host; autonomous building remains off until a genuinely free isolated runner exists. |
| Hosted image APIs | Existing self-hosted image service and open-source models | Free Render compute has CPU/RAM/sleep limits; generation quality and throughput need measured tests. |
| Paid speech transcription | Existing local whisper.cpp integration | Confirm model files and live endpoint readiness before claiming full coverage. |
| Paid text-to-speech/music | Open-source local TTS/audio tooling where compatible | Music generation at commercial quality is not guaranteed on free CPU resources. |
| Paid video processing | FFmpeg-based local processing | Processing time, memory, and storage are bounded by free host resources. |
| Paid web search API | Self-hosted SearXNG and public/open web sources | SearXNG must be deployed/configured; public sources have rate limits and terms. |
| Paid file storage/CDN | Local bounded storage and existing database/file handling | Free hosting storage is not unlimited or durable unless a supported persistent free tier is available. |
| Paid payment APIs | Internal ledger, credits, invoices, and simulated/test transactions | Real card/mobile-money settlement requires a regulated payment network and transaction fees; it cannot be recreated without banks/operators. |
| SMS/phone networks | In-app notifications and internet messaging | SMS, carrier calls, and phone numbers require telecom infrastructure and may incur charges. |

## Operating rules

1. Do not use a paid API, Render Sandbox, paid plan, or paid quota without explicit owner approval and an enforced spending limit.
2. Provider support/configuration is separate from permission to incur charges. Never infer payment consent from an API key, provider registration, or disabling zero-cost mode.
2. Do not treat a provider's advertised free tier as permanently free or unlimited. Verify current terms, quota, and billing behavior first.
3. Keep user-visible status honest: distinguish configured, available, tested, and production-verified capabilities.
4. When free capacity is exhausted, queue, degrade gracefully, or stop. Never silently fail over to paid infrastructure.
5. Preserve security boundaries: no candidate code execution on the production backend host as a substitute for a paid sandbox.
6. The 0 RWF budget applies to owner-paid platform infrastructure. It does not mean third-party data plans, electricity, user devices, payment network fees, or unlimited hosting resources are free.

## Acceptance criteria

- Automated tests prove unknown/paid providers are blocked by default.
- Backend and runner environment gates are set to false for Sandbox execution and autonomous builds.
- Production deployment is LIVE before the policy is called active.
- Each replacement has a test report and explicit resource/quota limits.
- No claim of fully self-building autonomy until local model generation, safe isolated execution, recovery, and candidate verification have all passed.


## Owner build budget versus end-user premium purchases

The 0 RWF owner budget applies throughout development unless the owner explicitly approves a specific charge. It is separate from the commercial product model after launch.

After launch, ordinary chat and everyday Q&A, writing, summarization, translation, and explanations remain free to end users. Users may pay only for a clearly described premium/heavy task they deliberately select, after seeing and confirming its exact price. A user payment does not automatically authorize the platform to incur an unapproved provider or infrastructure charge. Premium execution must remain separately cost-bounded and must not start until payment is verified.

Never put ordinary chat behind an upgrade wall because free model capacity is temporarily unavailable. When all verified free providers are rate-limited or exhausted, show a truthful temporary-unavailability message and allow retry; never silently route free chat to a paid provider. Free access is an entitlement, not a promise of unlimited third-party quota or uninterrupted availability.

See [Free Chat and Premium Tasks Policy](./FREE_CHAT_AND_PREMIUM_TASKS_POLICY.md) for the full consent, payment, and release acceptance rules.
