# Android phone-polling local AI bridge

Status: implementation is present on PR #456; production rollout is not approved or completed.

## Architecture

The Android Termux worker makes outbound HTTPS requests to the IRHCF backend. The backend does not connect to the phone, and no public tunnel is required. The worker sends eligible text tasks to the local llama.cpp server bound to 127.0.0.1:8080.

## Implemented components

- `backend/core/local-worker-auth.js`: creates a separate random worker credential, stores a SHA-256 verifier, and verifies bearer credentials.
- `backend/routes/local-worker-routes.js`: authenticated registration/status/enqueue routes and worker-authenticated heartbeat, claim, progress, complete, fail, and revoke routes.
- `backend/core/phone-worker-text-bridge.js`: queues bounded text-generation requests for an authenticated account owner and polls for the task result.
- `backend/scripts/android-local-worker.mjs`: claims tasks, calls only local llama.cpp chat completions, renews the lease while inference runs, and retries API/network failures with backoff.
- `backend/scripts/android-local-worker-boot.sh`: supervises the model server and worker and restarts missing processes.
- `backend/scripts/install-android-local-worker.sh`: installs the worker and Termux:Boot launcher. On this PR branch, script downloads intentionally target the PR branch; before public release/branch deletion, change this URL to the merged release branch.
- `backend/server.js` and `app.js` / `index.html`: mount the routes and expose the account settings controls.

## Security and execution boundaries

- Worker credentials are distinct from user JWTs and the local llama.cpp API key. The one-time worker token is stored on the phone with owner-only file permissions; the backend stores a SHA-256 verifier.
- Task claim and mutation are scoped to the worker's account and worker identity. PostgreSQL claim uses a transaction and `FOR UPDATE SKIP LOCKED`.
- Only tasks explicitly marked `executionTarget=android-local-worker` are eligible.
- The phone worker calls the local chat-completions endpoint only. It does not execute model-generated shell commands, scripts, deployments, or arbitrary tools.
- Request and result sizes are bounded. Revocation invalidates the worker credential.
- A 120-second lease is renewed by progress updates from the worker's 30-second heartbeat loop during inference. If the phone loses network connectivity, lease renewal can fail; expired work is eligible for retry.
- The implementation does not yet provide cryptographically separate per-task lease tokens. It checks worker identity, task owner, task ID, and RUNNING status on mutations.
- Worker completion currently stores the model response as a task result. It is not evidence that a generated app, code change, deployment, or external action passed independent verification.

## Current automated test coverage

The PR includes Node tests for worker credential handling, route registration/enqueue/claim/progress/completion, missing credentials, phone text-bridge owner scoping, payload limits, and bounded polling timeout. The route tests use a fake pool. They do not prove real PostgreSQL concurrency, Render deployment, phone reboot recovery, or end-to-end operation against the production backend.

## Remaining rollout gates

1. Confirm CI runs and passes for the latest PR head.
2. Review PostgreSQL schema compatibility and real concurrent claim/lease behavior in a non-production test environment.
3. Add or run a true two-worker account-isolation/concurrency test against PostgreSQL.
4. Validate Termux:Boot, Android battery restrictions, model restart, worker restart, network loss/recovery, and task retry on a real phone.
5. Verify account settings and task lifecycle through a deployed staging environment.
6. Review the installer source URL before merge/release so it targets the maintained branch.
7. Obtain explicit approval before merging, changing production environment variables, applying production schema changes, or deploying.

No always-on guarantee is possible on Android: the OS or battery policy can suspend or terminate Termux. The backend must expose last-seen/offline status and preserve recoverable queued work.
