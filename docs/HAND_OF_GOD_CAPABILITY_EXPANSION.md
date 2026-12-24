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
