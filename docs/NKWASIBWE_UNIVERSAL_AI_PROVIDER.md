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


### Device-independent and tool-independent operation

The Universal AI Provider is a backend service component. It must run in the Nkwasibwe IRHCF server process (or a separately managed server worker), not inside an Android/iOS application or a user's browser. A phone, SIM card, mobile SDK, local phone storage, Bluetooth device, or other end-user hardware is not part of its runtime contract. Phones and computers are simply clients that send authenticated HTTPS requests to the backend.

The provider core must not import browser globals such as `window`, `navigator`, or `document`, nor depend on mobile-only APIs. Its only provider-specific dependency is the adapter contract supplied by the backend. Adapters are optional and replaceable: removing one cloud provider must not prevent the router from starting or using another eligible provider.

There is an important availability boundary: a server-side AI model still needs compute. If no eligible cloud free quota exists, the service can use a separately hosted/private local model only when that model endpoint is configured and passes the zero-cost network policy. A user's phone is never treated as the local model host. If no model is available, the API must report a clear unavailable response rather than pretend full AI reasoning is working offline.

The deployment target is the existing backend/server infrastructure. Keep provider credentials server-side, apply request authentication/rate limits at the API boundary, and expose no provider keys to browser/mobile clients. Do not add a paid hosting plan, paid model, or paid API to achieve device independence. The current implementation remains an orchestration foundation until adapters are wired into the live chat path and end-to-end tested.


### Existing backend integration and the next integration boundary

The application already has a server-side provider execution path: `server.js` registers the local, OpenAI, Gemini and Groq text adapters (plus optional OpenAI-compatible providers) in `AdapterRegistry`, and routes text generation through `ExecutionEngine`. Provider calls therefore belong to the backend, not to the end-user device. The existing `provider-adapters`, `provider-router`, `provider-quota-pool` and `cost-policy` modules remain the production integration points and source of truth for provider eligibility, capability selection, cooldowns and failover.

The new `nkwasibwe-universal-ai-provider.js` module is an isolated, testable orchestration foundation; it is not yet mounted as a replacement for the existing chat execution path. Avoid creating a second competing provider registry. The next safe integration step is to consolidate shared routing/health behavior around the existing backend execution engine, then test the full authenticated chat request path. Keep each cloud adapter optional and fail-closed unless its free quota and current terms have been explicitly verified. A configured API key alone is never evidence of free usage.
