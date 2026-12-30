## Nkwasibwe Universal AI Provider (initial orchestration core)

The repository now contains an independently testable orchestration component:
`backend/core/nkwasibwe-universal-ai-provider.js`.

It is Nkwasibwe-owned routing and execution policy, not a newly trained foundation model and not a claim that the underlying OpenAI, Groq, or Gemini models have been recreated. Each provider is connected through an adapter supplied by the host application. The component:

- combines declared provider capabilities into one routing surface;
- filters providers using the existing zero-cost and explicit free-quota/terms gates;
- chooses an eligible provider by task capability and a routing strategy;
- supports sequential failover and records which provider produced the answer;
- rejects invalid input and empty/oversized outputs rather than fabricating success;
- keeps provider credentials outside the orchestration component.

The initial supported tasks are general text, reasoning, coding/tool calling, vision, image generation, audio, video, and research, subject to each adapter's declared capabilities. Provider claims must be backed by actual adapter support and live tests. This component is not mounted into production routes yet. No provider credentials, paid usage, deployment, or production settings are changed.

### Integration contract

Create adapters for the configured OpenAI, Groq, Gemini, and local model clients, then pass them to `createNkwasibweUniversalAIProvider({ providers, env })`. Each adapter exposes `name`, `capabilities`, `execute({ messages, options })`, and an explicit `costClass`. Cloud adapters with `free_quota` are eligible only when both `freeQuotaAvailable` and `termsVerified` are true. Paid adapters remain blocked unless the existing owner-approved spend controls permit them.
