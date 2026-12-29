# Workforce Worker Adapter: Assignment Identity

Each worker-adapter invocation reserves workforce capacity before delegating to the trusted worker runner and releases the reservation in a `finally` block.

Assignment IDs use cryptographically random UUIDs rather than an adapter-local counter. Multiple adapter instances may share a workforce registry; a local counter could generate the same assignment key in each instance and incorrectly reject or overwrite concurrent work.

The registry remains an in-process aggregate unless wrapped by the durable workforce/collaboration service. The worker adapter does not grant execution authority; the caller must still enforce owner consent, task-scoped authorization, independent verification, sandbox policy and audit.
