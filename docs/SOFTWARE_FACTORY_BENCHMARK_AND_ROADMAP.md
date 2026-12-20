# Nkwasibwe IRHCF Software Factory — benchmark and capability plan

## Goal
Build a repository-owned software factory that combines strong workflow patterns from ten products. This is a capability benchmark, not an independently measured ranking or a claim of parity.

## Benchmark set
| Platform | Workflow patterns to learn |
|---|---|
| GitHub Copilot | Repository research, planning, issue/PR flow, code review |
| VS Code Agents | IDE/debugger context, multiple sessions, provider flexibility |
| Cursor | Codebase-aware multi-file editing and terminal iteration |
| Replit Agent | Prompt-to-app, runtime, development database, checks and publishing |
| Lovable | Full-stack prompt building, visual iteration, Git sync and integrations |
| Bolt.new | Browser-first app generation and immediate preview |
| Vercel v0 | UI generation, visual edits and deployment handoff |
| Devin | Delegated, longer-running engineering assignments |
| Claude Code | Terminal-native repository work, debugging and refactoring |
| OpenAI Codex | Delegated coding tasks, cloud execution and repository handoff |

## Non-negotiable requirements
1. Preserve the original request, constraints and acceptance criteria.
2. Separate planning from execution; optional improvements never silently expand scope.
3. Give each agent a bounded role, workspace, tools, budget and output contract.
4. Run writes and commands only in isolated workspaces with path, command, resource and time limits.
5. Preview the actual running project, never a screenshot or placeholder.
6. Tie machine-readable test evidence to an exact commit and workspace snapshot.
7. Diagnose failures, repair within retry limits, and preserve logs.
8. Test dependencies, secrets, auth/tenant boundaries, input validation and migrations.
9. Make Git changes reviewable; require explicit approval for production deployment.
10. Show estimates and quotas; paid providers, compute and deployment require user approval.
11. Preserve project history, artifacts, logs and checkpoints across restarts.
12. Every feature has an honest state: planned, partial, infrastructure-required, failing or verified.

## Delivery layers
### Product contract
Project manifests, supported project kinds, safe paths, acceptance criteria, evidence-gated verification and readiness reporting.
### Execution platform
Ephemeral per-task workspaces; isolated allowlisted runner; resource/time/network limits; deterministic build/test adapters; persistent logs and artifacts.
### Builder experience
Project workspace, source tree, editor, diffs, terminal/log panel, real preview, phone-first layout, downloads and Git export.
### Quality and release
Unit, integration, browser E2E, accessibility, security and dependency checks; independent review; staging, health verification, rollback and monitoring.

## Current state
- Project contract and unit tests exist on the feature branch.
- Task Engine validates an optional structured project manifest before queueing.
- Latest integration CI has not yet been confirmed in this session.
- The capability catalogue describes 40 lifecycle capabilities; it is a roadmap/readiness ledger, not proof they are live.
- Isolated runner, real preview, visual editor, browser E2E and production deployment remain integration/infrastructure work.
- PR #280 is draft and depends on PR #276. Do not merge or deploy automatically.

## Completion gate
A feature is complete only when the user-facing workflow and backend/API exist, ownership is tested, positive/negative/failure tests pass, evidence is attached to the exact revision, and documentation states operational limits. A project is complete only when all required acceptance criteria pass. Deployment requires live health and smoke checks on the deployed revision.
