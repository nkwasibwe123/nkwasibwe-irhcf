# HAND OF GOD capability expansion

HAND OF GOD follows a **No Capability Gap** engineering principle: when a required tool or integration is missing, it does not silently stop. It discovers public documentation and official routes, prepares access requests, or creates a candidate tool for isolated testing.

## Decision flow

1. Assess the requested technology and access state.
2. Use existing public or owner-authorized capabilities where available.
3. If access is missing, discover public information and the official authorization route.
4. If a tool is missing, plan its creation through research, isolated sandboxing, tests, security review, and regression checks.
5. Require owner approval for high-impact external actions and production promotion.
6. Verify completion and record audit evidence.

The engine never bypasses authentication, evades access controls, or takes operational control of restricted systems. Missing access does not prevent public research, simulations, tool development, or preparing a legitimate access request.

Implementation: `backend/core/hand-of-god-capability-engine.js`.


## Access-independent problem solving

When a requested system is unavailable or access is not granted, HAND OF GOD must not stop at a single error. It evaluates these lawful fallback paths:

1. Reuse an existing owner-authorized integration.
2. Search public documentation, open standards, public datasets and permitted feeds.
3. Ask the owner to provide an export, file, screenshot or data package they are entitled to share.
4. Process available material with a local/offline runtime where possible.
5. Build and test a missing adapter in an isolated sandbox; simulations are explicitly not live control.
6. Prepare an official access request or collaborate with an authorized operator.
7. Record the external dependency and resume when the provider or owner grants access.

The engine must never treat authentication bypass, credential theft, unauthorized access or access-control evasion as a fallback. It must distinguish a proposed route from an available route, a sandbox simulation from real execution, and public imagery from live video.
