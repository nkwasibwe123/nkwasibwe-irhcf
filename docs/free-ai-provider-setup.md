# Free AI provider failover

IRHCF keeps `IRHCF_ZERO_COST_MODE=true` by default. Cloud providers are never eligible because an API key exists; each provider also requires an explicit free-quota and terms confirmation.

## Automatic provider order

For general text generation, eligible adapters are tried in this order:

1. OpenRouter using only `openrouter/free`
2. SambaNova
3. Cloudflare Workers AI
4. Cohere trial
5. NVIDIA API Catalog
6. Gemini
7. Groq
8. Local model

The execution engine tries the next eligible adapter after a provider error, timeout, rate limit, or quota failure. Providers that are not configured or have not passed the zero-cost eligibility gate are skipped. A successful provider ends the chain.

## Optional providers

| Provider | Required secrets | Model setting | Default API endpoint |
|---|---|---|---|
| OpenRouter | `OPENROUTER_API_KEY` | `OPENROUTER_MODEL` (defaults to `openrouter/free`) | `https://openrouter.ai/api/v1` |
| SambaNova | `SAMBANOVA_API_KEY` | `SAMBANOVA_MODEL` | `https://api.sambanova.ai/v1` |
| Cloudflare Workers AI | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | `CLOUDFLARE_MODEL` | Account-scoped Workers AI OpenAI-compatible endpoint |
| Cohere trial | `COHERE_API_KEY` | `COHERE_MODEL` | `https://api.cohere.ai/compatibility/v1` |
| NVIDIA API Catalog | `NVIDIA_API_KEY` | `NVIDIA_MODEL` | `https://integrate.api.nvidia.com/v1` (prototype only) |

Each provider also requires all three environment values, using the provider name in uppercase:

- `IRHCF_<PROVIDER>_COST_CLASS=free_quota`
- `IRHCF_<PROVIDER>_FREE_QUOTA_AVAILABLE=true`
- `IRHCF_<PROVIDER>_TERMS_VERIFIED=true`

For example, OpenRouter uses `IRHCF_OPENROUTER_...`. Set the quota and terms flags only after confirming the account's current free-tier eligibility and remaining quota. Re-check provider dashboards and terms regularly; limits and model availability can change.

Cloudflare requires a valid 32-character account ID and a Workers AI model ID available to that account. Some Workers AI models or usage above the daily free allocation can require paid billing. Never set the eligibility flags for a model/plan that could incur a charge.

SambaNova's free tier has model-specific rate and token limits; models may be preview-only. Select a model listed as available to the account's current free tier.

OpenRouter's free router chooses an eligible free model. Never add paid models to a fallback array and never replace `openrouter/free` with a paid model. Free endpoints are rate-limited and may be unavailable.

## Failover and billing safety

- Missing credentials, model IDs, quota confirmation, or terms confirmation leave a provider disabled.
- HTTP 429, timeout, and provider errors are surfaced to the execution engine so it can try the next eligible adapter.
- No provider is automatically upgraded, topped up, or switched to paid usage.
- Keep `IRHCF_ZERO_COST_MODE=true`; do not disable it to troubleshoot free-tier quota errors.
- OpenAI remains blocked in zero-cost mode unless a separate explicitly verified free quota exists (do not assume one).

## Additional providers and exclusions

Cohere trial keys are free but restricted (the Chat endpoint is limited to 20 requests/minute and trial keys have a 1,000-call monthly limit). They are for evaluation/prototyping, not a guaranteed production allocation. Enable only after checking the account dashboard and confirming that the intended use is permitted.

NVIDIA API Catalog access through the Developer Program is for prototyping, research, development, and testing. It is not an enterprise production service or an SLA-backed public-facing production entitlement. Keep it disabled for public production traffic unless NVIDIA's current terms for the specific account and model explicitly permit that use.

Do not configure Mistral API under its Free mode: current Mistral documentation says Free mode includes Vibe/Studio allowance but no API usage; API calls require a plan with API allowance or prepaid usage. Cerebras currently describes its $5 credit as a one-time, 30-day promotional credit that requires a verified payment method, not a recurring always-free tier. Neither is eligible for IRHCF's permanent zero-cost pool.

OpenAI API remains blocked by default. ChatGPT Free access does not include API usage. Only an active, explicitly granted API credit benefit visible in the user's API organization may be considered; never infer it from a ChatGPT subscription or from the presence of an API key. Paid usage and auto-recharge must remain disabled.
