# HAND OF GOD Parallel Work Runtime

## Purpose
Decompose one approved task into a dependency graph of isolated logical workspaces, claim independent parts concurrently, collect outputs, independently verify each part, and merge accepted outputs into one result.

## Capacity and scheduling
- Supports up to 256 parts per plan and a configurable concurrency ceiling up to 256.
- Default concurrency is 32; a plan may request up to the configured ceiling.
- The coordinator only claims ready work up to available slots. Dependencies become ready only after every prerequisite is independently accepted.
- "Workspace/page" means a logical worker slot or isolated execution context. This module does not open browser tabs or create server processes.
- Production host must size concurrency to CPU, memory, provider quotas, network limits and cost policy. Keep the AI/API budget at zero unless the owner explicitly changes it; this module itself makes no provider calls.

## Result integrity
- Only the assigned worker can submit its part.
- Every result requires an evidence reference and an independent reviewer; self-review is rejected.
- Merge is blocked until all parts are accepted. Duplicate output keys cause a conflict instead of silent overwrites.
- A merged result retains per-part outputs, evidence references and verifier identities.

## Security boundary
This module is a deterministic coordinator, not an executor. It does not run code, access shell/network, open pages, invoke AI providers, or bypass access controls. Host integrations must authenticate identities, enforce owner consent immediately before operations, isolate each worker, enforce resource limits, cancellation, durable audit, safe retries and zero-cost provider policy. State and audit are in-memory; persist transactionally before production use.
