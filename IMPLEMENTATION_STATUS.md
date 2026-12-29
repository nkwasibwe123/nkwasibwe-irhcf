# Nkwasibwe IRHCF — verified implementation status

Last reviewed: 2026-12-29

This file separates repository/CI evidence from production verification. A passing test suite does not prove that Render secrets, provider billing, database migrations, or deployed UI are healthy.

## Confirmed from source and automated checks

- The frontend API base is configured in `app.js` as `https://nkwasibwe-irhcf.onrender.com`.
- The root `package.json` test script runs syntax checks and Node.js tests under Node.js >=20.
- PR #72 added honest task progress display based on persisted backend messages, elapsed time, and a rough estimate derived from observed progress.
- PR #75 fixed the stale `chk_agent_runs_status` constraint migration so existing databases refresh the supported lifecycle statuses, including `executing`. Its Node 20/22 CI and architecture validation passed before merge.
- PR #76 added separate image, video, audio, file, and link-research routes/teams and increased the specialist-selection hard cap to eight. Its Node 20/22 CI and architecture validation passed before merge.
- PR #77 changed stale-task recovery to requeue expired `RUNNING` and `VERIFYING` tasks and close orphaned task-run, agent-step, and agent-run records. Its Node 20/22 CI and architecture validation passed before merge.
- PR #78 connected adaptive specialist budgeting to the persistent project executor. Team size now determines a bounded target of 5–8 specialist calls; the actual team size naturally limits how many can be selected. Its Node 20/22 CI and architecture validation passed before merge.
- PR #79 added explicit Kinyarwanda/English website-creation phrases so requests such as `Nkorera website yuzuye` enter the software-build route while a general question such as `What is a website?` remains normal chat. Its Node 20/22 CI and architecture validation passed before merge.
- `backend/core/task-orchestrator.js` plans and classifies work; the persistent executor in `backend/server.js` performs the long-running project execution and invokes the specialist team.


- PR #536 fixed a Task Engine polling race: only one polling tick can run at a time, and polling does not claim new work after shutdown begins. Backend Node Tests, IRHCF CI, Architecture Validation, and Continuous Research Watch all passed on the merged commit `712a7623ebf234ed67804c197cb22812e21ab091`.

## Verified changes merged on 2026-12-29

- PR #539 and PR #540 enforce owner-approved consent scopes in PostgreSQL authorization and in parallel-plan grant selection. The grant must match the requester, resource, action, approved scope, and exact target.
- PR #541 adds an authenticated owner consent console for reviewing grants and audit events and issuing grants only after exact owner confirmation. The backend independently enforces owner authorization and the confirmation phrase.
- PR #542 adds a bounded sandbox-runner health probe during HAND OF GOD startup. The probe reports readiness diagnostics only; it does not submit work or enable execution. The executionEnabled flag remains false.
- PR #543 adds a read-only dependency-aware cloud migration assessment. It reports dependency order, cycles, ambiguous or missing dependencies, and blockers without moving resources or data.
- PR #544 bounds consent audit reads to at most 100 events per request; the owner dashboard requests eight recent events per grant.
- PR #545 expands the fixed, read-only Render inventory catalogue to blueprints, build sources, webhooks, registry credentials, notification overrides, sandboxes, and sandbox groups. Secret-shaped fields remain sanitized.
- Backend Node Tests, IRHCF CI, and Architecture Validation passed for these changes before their respective merges. The focused General Chat validation also passed for PRs #541–#544.
- PR #506 was closed as superseded after confirming all 66 changed paths exist on main, with newer versions of the overlapping implementation. No stale branch code was merged.
- PR #519 remains open and unmerged. Its branch is substantially diverged and must be reviewed and ported in smaller verified changes; it is not evidence that the full cloud control plane is complete.

## Important limitations still requiring live verification

- The live Render `/api/health` endpoint could not be reached from the current execution environment, so production health and deployment status are **not verified** here.
- A merge into GitHub `main` does not prove that Render deployed the commit or that its database migration ran successfully.
- Image, video, music, speech, and transcription require configured provider credentials, account access, quota/billing, and real successful requests. Repository code alone cannot confirm those prerequisites.
- The eight-agent cap is a bounded upper limit, not a promise that eight agents are always available or always necessary.
- The frontend progress panel and task records should still be checked against a real deployed task from submission through verified completion and downloadable artifact delivery.

## Next engineering sequence

1. Confirm Render deploys the current `main` commit and check `GET /api/health`.
2. Submit a real authenticated long-running task and verify the database status migration, persisted progress, retry/recovery behavior, and final verified output.
3. Verify a real downloadable website artifact, then test image, audio, music, transcription, and video providers independently.
4. Test the chat/task dashboard on mobile, including attachments, progress messages, errors, and completed artifact downloads.
5. Configure only the missing providers/secrets in the hosting environment; never commit credentials.

## Reporting rule

Mark a feature production-complete only after the deployed service has been tested end-to-end and the actual output has been inspected. If a check is blocked by unavailable deployment access, network reachability, credentials, or provider quota, report that blocker explicitly.
