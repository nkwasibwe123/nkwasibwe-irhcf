# HAND OF GOD Department Runtime v1

This slice adds a deterministic department coordination kernel to NKWASIBWE IRHCF.

## What it does
- Defines 14 bounded departments and their declared capability vocabularies.
- Routes a multi-capability work proposal to a lead department and collaborating departments.
- Models proposal states and rejects invalid transitions.
- Requires explicit approval before a proposal can enter `in_progress`.
- Requires independent, attributable evidence before a proposal can be marked verified.
- Scores all departments on seven bounded quality dimensions and supports an annual evidence-backed ranking.

## What it deliberately does not do
- It does not execute generated code, run shell commands, access third-party systems, or grant permissions.
- `executionAllowed` remains false; a separate authenticated execution adapter must enforce owner approval, scoped external grants, current provider permissions, zero-cost policy, sandbox isolation, idempotency and audit logging at the point of action.
- A department election grants department leadership only. It cannot transfer platform-owner authority or override security policy.
- It does not claim the departments are autonomous production agents; it is the deterministic governance and coordination core they can later use.

## Local validation
Run:
`node --check backend/core/hand-of-god-department-runtime.js`
`node --test backend/core/hand-of-god-department-runtime.test.js`

No paid API, cloud sandbox, production secret, or external provider is required by this module.
