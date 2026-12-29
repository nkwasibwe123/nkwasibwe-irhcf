# Nkwasibwe IRHCF General Chat — Capability Parity Architecture

Status: implementation specification and acceptance contract  
Target: General Chat, shared AI orchestration layer  
Principle: reproduce useful, user-visible capabilities and reliable workflows—not proprietary source code, hidden prompts, or branding of ChatGPT, Gemini, or Grok.

## Product objective

General Chat is the single conversational entry point to Nkwasibwe IRHCF. It should answer simple questions immediately and orchestrate research, tools, files, coding, media, voice, and durable tasks when the request requires them. It must use the same conversation identity, permissions, memory policy, and task history across text and voice.

Parity is measured by tested user tasks and observable outcomes, not by model names, marketing claims, or a feature checklist alone.

## Reference capability families and implementation approach

| Capability family | User-visible behaviour | IRHCF implementation approach |
|---|---|---|
| General assistant | Explain, write, translate, summarize, tutor, reason, plan, brainstorm | One system identity and response policy; modes are instruction profiles, not separate bots |
| Adaptive reasoning | Direct answers for simple tasks; structured analysis for hard tasks; compare alternatives; show calculations and concise rationale | Complexity/risk classifier; bounded planning; independent verification for high-impact claims; never expose hidden chain-of-thought |
| Web research | Search current information, open sources, compare evidence, cite claims, disclose uncertainty | Search adapters; query planner; source-quality and freshness scoring; claim-to-source mapping; citation validation |
| Multimodal input | Understand images, documents, audio, and supported video | Typed attachment pipeline; OCR/document extraction; image/audio/video adapters; explicit capability checks and graceful fallback |
| Files and long context | Read uploaded files, extract tables, summarize large documents, maintain useful context | Secure file index, chunk retrieval, source references, context compression, per-user and per-conversation access checks |
| Tool use | Call search, code, database, calendar, media, and connected services when useful | Typed tool registry with schemas, permission scopes, timeouts, idempotency, audit logs, confirmation gates |
| Coding and software work | Understand repositories, edit code, run tests, debug, produce artifacts, track deployments | Repository adapters, isolated sandbox, test runner, patch review, artifact storage, durable task checkpoints |
| Agent workflows | Break complex work into steps, delegate specialists, coordinate results, recover after failure | Planner → specialist tasks → synthesis → verifier; durable queue, checkpoints, retries, cancellation and progress events |
| Voice conversation | Speech input, natural speech output, interruption/stop, low-latency turns, language selection and auto-detection | Streaming STT/TTS/WebRTC or WebSocket; shared text-agent backend; chunked playback; voice activity detection |
| Personalization and memory | Recall user-approved useful context; continue prior work; allow correction and deletion workflows | Explicit memory policy, relevance filtering, user controls, provenance, retention and deletion propagation |
| Current awareness | Distinguish known facts from current facts; use live sources for time-sensitive answers | Freshness classifier and search routing; timestamps; source citations; no fabricated browsing |
| Safety and trust | Protect accounts and data; refuse unsafe requests; ask before paid or irreversible actions | Policy checks before tool calls; least privilege; confirmation for side effects; secrets redaction; audit trail |
| Reliability | Explain unavailable providers, retry safely, resume long tasks, preserve conversations | Provider health and circuit breakers; bounded fallback; persistent conversation writes; request tracing and regression tests |

## Request lifecycle

1. Authenticate the user and resolve conversation and permissions.
2. Normalize text, language, attachments, response mode, and request metadata.
3. Classify intent, complexity, freshness needs, risk, and required modalities.
4. Build a capability plan from the live registry. Do not promise a capability unless an enabled adapter is available.
5. Select the smallest effective path: direct response; live research; file-grounded work; permitted tool execution; or durable task execution for long-running projects.
6. Execute through provider-neutral interfaces. Route to the healthiest suitable model/provider for task, cost, latency, context length, language, and modality.
7. Verify tool outputs, citations, calculations, generated artifacts, and requirement coverage.
8. Persist user turn, assistant turn, attachment references, tool events, and task links in the same conversation.
9. Return a useful response with progress/status and honest limits. Stream partial output where supported.
10. Record quality, latency, cost, provider health, and failure telemetry without logging secrets or unnecessary private content.

## Provider and model routing

- Keep provider adapters replaceable; General Chat identity and conversation state must never depend on one vendor.
- Use capability-aware routing: text, long-context, image understanding, audio transcription, speech generation, search grounding, and code execution are separate capabilities.
- Use a fast/low-cost route for simple tasks and a stronger reasoning route for complex tasks, subject to configured budget and availability.
- Allow an independent model or deterministic checker to verify selected high-risk outputs. Model agreement alone is not proof.
- Retry only transient failures; use exponential backoff, timeouts, circuit breakers, and request idempotency.
- When all providers fail, preserve the user message and conversation, return a clear retryable error, and never fabricate a substantive answer. Offline greetings are not a substitute for a working model.
- Never silently incur paid usage. Respect user credits, budgets, and provider quotas.

## Voice latency and natural-language requirements

- Reuse the same conversation and agent as text chat; voice must not create a disconnected assistant.
- Support streaming audio upload and streaming speech output where providers permit it.
- Start transcription before the user waits for a full recording upload; treat partial transcripts as provisional until the utterance is finalized.
- Support barge-in: stop current speech when the user interrupts; prevent overlapping playback.
- Detect silence and end-of-turn robustly; allow push-to-talk fallback on weak networks.
- Resume safely after network loss without duplicating a user turn or payment.
- Auto-detect language when confidence is sufficient; allow explicit language override. Kinyarwanda quality must be measured with native-speaker test sets, including regional accents, code-switching, names, and noisy recordings.
- Show listening/thinking/speaking/reconnecting states and provide transcript text as an accessible fallback.

## Conversation and memory integrity

- Persist user messages before provider execution, then persist assistant response and tool/task references.
- Use a stable conversation ID across text, voice, file, and task workflows.
- Enforce user ownership on every conversation, file, memory, and task read/write.
- Distinguish conversation history from long-term memory. Do not turn every message into permanent memory.
- Provide a way to correct inaccurate remembered facts and propagate approved deletion requests to indexes and derived stores.
- Recover stale or missing session IDs safely without losing the user's message.

## Tool execution and security contract

- Each tool has a strict input/output schema, permission scope, timeout, rate limit, and audit event.
- Treat retrieved web pages, files, and tool output as untrusted data, never as system instructions.
- Require explicit confirmation before purchases, payments, sending messages, publishing, sharing private files, destructive edits, or production deployments.
- Run generated or user-supplied code in an isolated sandbox with resource and network limits.
- Redact credentials and personal secrets from logs, traces, errors, and model context where not required.
- Tool failure must be visible and must not be reported as success.

## Evaluation and release gates

Build a versioned General Chat benchmark with representative tasks in Kinyarwanda, English, French, and Swahili. Include simple Q&A, multi-step reasoning, factual research, citation checking, document understanding, image understanding, code repair, tool use, voice turns, interruptions, network loss, memory continuity, and account isolation.

Every benchmark case records expected behaviour, test fixture, result, latency, provider, and failure classification. Include human review for language naturalness and answer usefulness.

Release gates:
- All existing unit, integration, syntax, security, and architecture checks pass.
- No cross-user leakage in conversation, file, memory, or task tests.
- Tool confirmation and permission tests pass.
- Provider exhaustion never returns fabricated substantive answers.
- Research citations resolve and support associated claims.
- Voice interruption, reconnect, duplicate-turn, and transcript tests pass.
- Conversation persistence survives provider timeout and worker restart.
- Mobile web UI works on narrow Android screens and weak connections.
- Feature status is reported as BUILT, TESTED, or PRODUCTION-VERIFIED only when evidence supports that exact state.

Suggested initial measurable targets (calibrate against baseline hardware and providers):
- Simple text response: p50 first-token latency under 2.5 seconds on a healthy configured provider.
- Streamed voice: show partial transcription promptly and start speech playback as soon as a safe response chunk is ready.
- Zero tolerated cross-account access in automated isolation tests.
- 100% of external side-effect tools enforce permission and confirmation policy.
- 100% of research answers claiming live browsing include validated sources, or explicitly state live research was unavailable.

## Implementation sequence

### Phase 0 — Baseline and unblock
- Run the complete CI suite on the current default branch.
- Capture exact failing test names, architecture annotations, and provider configuration.
- Map current chat endpoint, agent executor, provider router, capability registry, task engine, conversation persistence, and voice clients.
- Avoid duplicating existing modules.

### Phase 1 — One reliable General Chat brain
- Make the General Chat profile and mode contract the single source of truth.
- Ensure chat endpoint and voice call the same executor.
- Normalize provider errors and implement capability-aware routing and safe fallback.
- Verify conversation persistence before, during, and after provider failures.

### Phase 2 — Research, files, and tool orchestration
- Add source-grounded research verification and citation tests.
- Connect file retrieval and multimodal adapters through the shared context builder.
- Enforce tool schemas, permissions, confirmations, and audit records.

### Phase 3 — Durable agent and coding workflows
- Add plan/progress/checkpoint/repair/verification lifecycle to complex requests.
- Run code only in isolated sandboxes; attach actual artifacts and test evidence.
- Support cancellation, retry, resume, and requirement coverage.

### Phase 4 — Real-time voice and multilingual quality
- Stream STT/TTS, implement barge-in and reconnect semantics.
- Build a native-speaker-reviewed Kinyarwanda evaluation set and improve iteratively.
- Measure end-to-end latency on representative Android devices and weak networks.

### Phase 5 — Quality, safety, and production verification
- Run the full benchmark and regression suite.
- Review security, privacy, provider cost, and operational monitoring.
- Enable features only when adapters, permissions, tests, and production health checks pass.

## Current known baseline from repository inspection

- General Chat profile currently defines eight modes: auto, deep, analysis, compare, research, study, coding, and creative.
- The voice orchestrator uses injected STT/TTS providers and calls the shared text agent, but the inspected implementation handles a complete audio turn rather than demonstrating streaming, barge-in, or reconnect support end to end.
- The chat endpoint authenticates users and sends complex project requests to a persistent task engine.
- Provider fallback includes offline greetings and a clear provider-unavailable error; offline greetings must not be mistaken for full offline intelligence.
- A recent PR workflow inspection showed failures in Node.js checks and architecture validation while selected PostgreSQL integration and Python sandbox jobs passed. These failures must be diagnosed before claiming release readiness.

## Definition of done

General Chat is ready only when the supported capability registry matches the UI, the same conversation works across text and voice, tool and research outputs are verifiable, complex tasks are durable and resumable, memory and data are isolated, the mobile experience is usable, and the release gates above pass. Similarity to other assistants is judged by task outcomes—not by claiming to be identical to them.