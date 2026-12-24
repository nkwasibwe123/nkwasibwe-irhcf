# Free AI provider failover

IRHCF keeps `IRHCF_ZERO_COST_MODE=true` by default. Cloud providers are never eligible because an API key exists; each provider also requires an explicit free-quota and terms confirmation.

## Optional providers

| Provider | Required secrets | Model setting | Default API endpoint |
|---|---|---|---|
| OpenRouter | `OPENROUTER_API_KEY` | `OPENROUTER_MODEL` (defaults to `openrouter/free`) | `https://openrouter.ai/api/v1` |
| SambaNova | `SAMBANOVA_API_KEY` | `SAMBANOVA_MODEL` | `https://api.sambanova.ai/v1` |
| Cloudflare Workers AI | `CLOUDFLARE_API_TOKEN`, `CLOUDFLARE_ACCOUNT_ID` | `CLOUDFLARE_MODEL` | Account-scoped Workers AI OpenAI-compatible endpoint |

Each provider also requires all three environment values, using the provider name in uppercase:

- `IRHCF_<PROVIDER>_COST_CLASS=free_quota`
- `IRHCF_<PROVIDER>_FREE_QUOTA_AVAILABLE=true`
- `IRHCF_<PROVIDER>_TERMS_VERIFIED=true`

For example, OpenRouter uses `IRHCF_OPENROUTER_...`. Set the quota and terms flags only after confirming the account's current free-tier eligibility and remaining quota. Re-check provider dashboards and terms regularly; limits and model availability can change.

Cloudflare requires a valid 32-character account ID and a Workers AI model ID available to that account. Some Workers AI models or usage above the daily free allocation can require paid billing. Never set the eligibility flags for a model/plan that could incur a charge.

SambaNova's free tier has model-specific rate and token limits; models may be preview-only. Select a model listed as available to the account's current free tier.

OpenRouter free models are rate limited. The `openrouter/free` router chooses an eligible free model, but free availability is not guaranteed.

## Failover and billing safety

- Missing credentials, model IDs, quota confirmation, or terms confirmation leave a provider disabled.
- HTTP 429, timeout, and provider errors are surfaced to the execution engine so it can try the next eligible adapter.
- No provider is automatically upgraded, topped up, or switched to paid usage.
- Keep `IRHCF_ZERO_COST_MODE=true`; do not disable it to troubleshoot free-tier quota errors.
- OpenAI remains blocked in zero-cost mode unless a separate explicitly verified free quota exists (do not assume one).
