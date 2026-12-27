# HAND OF GOD workforce-gated worker adapter

This adapter bridges the specialist registry to the parallel executor without
turning the registry into an execution engine.

## Dispatch contract

- Every parallel work part must declare an exact `departmentId` and at least
  one `requiredCapabilities` entry.
- The worker identifier must resolve to a registered specialist.
- The specialist's department and capabilities must satisfy the work part.
- Workforce capacity is reserved immediately before the injected trusted
  worker adapter is called, then released in a `finally` block on success or
  failure.
- Unregistered, cross-department, underqualified, paused, retired or
  capacity-exhausted agents fail closed through registry validation.

## Host integration

Compose `createWorkforceWorkerAdapter({ workforceRegistry, workerAdapter })`
as the `workerAdapter` supplied to `createParallelWorkExecutor`. The outer
executor still performs owner-consent checks and independent verification.

The injected `workerAdapter.runPart` must be connected by the host to an
authenticated, isolated runner. This adapter does not spawn processes, access
the network, execute arbitrary code, grant consent, authenticate owners, or
persist audit records. Existing sandbox capacity and zero-cost limits remain
authoritative. Logical plan concurrency is not proof of physical worker capacity.
