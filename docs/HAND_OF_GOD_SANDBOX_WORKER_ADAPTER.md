# HAND OF GOD sandbox-backed worker adapter

The sandbox worker adapter connects the consent-checked parallel executor and
workforce adapter to the existing isolated sandbox client.

## Required composition

1. The parallel executor checks the current owner-consent grant for the exact
   plan and part.
2. The workforce adapter checks the registered specialist's department,
   capabilities and available assignment capacity.
3. This adapter requires the successful authorization object and asks trusted
   application code (`prepareSandboxJob`) to create a bounded job.
4. The existing sandbox client enforces `IRHCF_SANDBOX_EXECUTION_ENABLED`,
   runner URL/token configuration, command allowlisting, HTTPS outside local
   development, request limits and response validation.
5. Only a passing result with a recognized isolation mode and runner ID is
   returned as output/evidence. Failures are rejected and are not mergeable.

Example composition:

```js
const { createSandboxWorkerAdapter } = require("./hand-of-god-sandbox-worker-adapter");
const { createWorkforceWorkerAdapter } = require("./hand-of-god-workforce-worker-adapter");

const sandbox = createSandboxWorkerAdapter({ prepareSandboxJob });
const workforceWorker = createWorkforceWorkerAdapter({
  workforceRegistry,
  workerAdapter: sandbox
});
// Pass workforceWorker to createParallelWorkExecutor as workerAdapter.
```

`prepareSandboxJob` is a trusted, reviewed application component. It must
translate a work specification into a fixed allowlisted command and bounded
file set; it must never pass the user's natural-language instruction directly
as a shell command. The sandbox runner itself enforces no network, resource
limits, non-root execution, read-only container filesystem and disposable
workspace.

This is an integration adapter, not proof of a deployed runner. Production
execution remains disabled by the existing zero-spend policy until explicitly
configured and authorized. The runner's present concurrency cap is 2 by
default and 8 maximum; logical plan slots do not increase physical capacity.
