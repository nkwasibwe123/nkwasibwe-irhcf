# HAND OF GOD Agent Workforce Registry v1

This module adds the first bounded specialist workforce catalog for the 14 HAND OF GOD departments.

## Included
- 26 specialist role templates distributed across all 14 departments.
- Logical agent registration from reviewed role templates.
- Capability- and department-checked task assignment.
- Per-agent capacity limits and duplicate assignment protection.
- Pause, release and retirement lifecycle controls.
- Explicit `executionEnabled: false` on logical agent and assignment records.

## Execution boundary
This is a registry and assignment planner only. It does not run tools, execute generated code, access connected accounts, spawn uncontrolled processes, or grant permissions. A separate authenticated worker adapter must enforce owner approval, task-scoped grants, provider permissions, zero-cost policy, sandbox isolation, cancellation and append-only audit before execution.

## Validation
`node --check backend/core/hand-of-god-agent-workforce.js`
`node --test backend/core/hand-of-god-agent-workforce.test.js`
