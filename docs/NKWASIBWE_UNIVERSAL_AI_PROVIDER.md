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

The initial supported tasks are general text, reasoning, coding/tool calling, vision, image generation, audio, video, and research, subject to each adapter's declared capabilities. Provider claims must be backed by actual adapter support and live tests. The text-generation facade is now mounted in the existing authenticated `/api/chat` execution path. It delegates to the existing `ExecutionEngine` and `AdapterRegistry`; it does not create a second registry or provider client. Richer modalities remain unavailable until matching execution adapters and end-to-end tests exist. No provider credentials, paid usage, deployment, or production settings are changed.

### Integration contract

For the live backend, use `createExecutionEngineUniversalAIProvider({ executionEngine, env })`. This facade delegates to the already-configured `ExecutionEngine`; the engine remains the single source of truth for adapter registration, authorization gates, zero-cost eligibility, cooldowns, timeouts and failover. The standalone `createNkwasibweUniversalAIProvider({ providers, env })` remains available for isolated adapter-contract tests, but must not be used to create a competing production registry. Cloud adapters with `free_quota` are eligible only when both `freeQuotaAvailable` and `termsVerified` are true. The production facade and `ExecutionEngine` apply a stricter `zeroCostOnly` gate: only a private/loopback local model or a cloud provider with explicitly verified free quota and terms can run. A separately configured paid budget does not override this mode. Local generation also stays inside the central adapter/engine path; chat does not retry around the engine.


### Device-independent and tool-independent operation

The Universal AI Provider is a backend service component. It must run in the Nkwasibwe IRHCF server process (or a separately managed server worker), not inside an Android/iOS application or a user's browser. A phone, SIM card, mobile SDK, local phone storage, Bluetooth device, or other end-user hardware is not part of its runtime contract. Phones and computers are simply clients that send authenticated HTTPS requests to the backend.

The provider core must not import browser globals such as `window`, `navigator`, or `document`, nor depend on mobile-only APIs. Its only provider-specific dependency is the adapter contract supplied by the backend. Adapters are optional and replaceable: removing one cloud provider must not prevent the router from starting or using another eligible provider.

There is an important availability boundary: a server-side AI model still needs compute. If no eligible cloud free quota exists, the service can use a separately hosted/private local model only when that model endpoint is configured and passes the zero-cost network policy. A user's phone is never treated as the local model host. If no model is available, the API must report a clear unavailable response rather than pretend full AI reasoning is working offline.

The deployment target is the existing backend/server infrastructure. Keep provider credentials server-side, apply request authentication/rate limits at the API boundary, and expose no provider keys to browser/mobile clients. Do not add a paid hosting plan, paid model, or paid API to achieve device independence. The text facade is integrated into the existing `/api/chat` model gateway. Device-independent adapter and budget-gate behavior is covered by backend CI using injected test adapters; this does not constitute a live provider API test or a complete authenticated HTTP end-to-end test.


### Existing backend integration and the next integration boundary

The application already has a server-side provider execution path: `server.js` registers the local, OpenAI, Gemini and Groq text adapters (plus optional OpenAI-compatible providers) in `AdapterRegistry`, and routes text generation through `ExecutionEngine`. Provider calls therefore belong to the backend, not to the end-user device. The existing `provider-adapters`, `provider-router`, `provider-quota-pool` and `cost-policy` modules remain the production integration points and source of truth for provider eligibility, capability selection, cooldowns and failover.

The new `nkwasibwe-universal-ai-provider.js` now exposes `createExecutionEngineUniversalAIProvider`, and `server.js` routes `/api/chat` text generation through this facade. The facade delegates to the existing backend engine, so quota policy, provider cooldowns, timeout cancellation, failover and provider attribution stay centralized. Its currently advertised live capability is text generation only; it rejects unsupported modality requests rather than overclaiming. The remaining validation boundary is an end-to-end authenticated `/api/chat` HTTP test against a controlled test server. Live provider verification must remain opt-in and may run only where an explicitly verified free quota exists; no real provider request is made by the current automated tests. Keep each cloud adapter optional and fail-closed unless its free quota and current terms have been explicitly verified. A configured API key alone is never evidence of free usage.
