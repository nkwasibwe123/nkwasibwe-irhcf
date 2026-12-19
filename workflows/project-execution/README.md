# IRHCF Project Execution Workflow (prototype)

This is an isolated, local-first Render Workflows SDK 1.x prototype.

## Current scope

- Validates a project request and its numbered requirements.
- Produces the canonical IRHCF lifecycle plan: Understand → Plan → Execute → Test → Repair → Verify → Deliver.
- Explicitly identifies the existing Nkwasibwe IRHCF Task Engine as the execution owner.
- Does **not** execute code, change production data, deploy services, merge pull requests, or call paid AI providers.

The deliberate boundary matters: the repository already has a durable Task Engine. Until an authenticated, tested bridge exists, a second orchestrator must not pretend it executed the work or bypass the existing completion/evidence gates.

## Local checks

Python 3.10+:

```bash
python -m pip install -r requirements.txt
python -m unittest -v
python -m py_compile main.py test_workflow.py
```

For Render's local SDK task server, use Render CLI 2.12.0+:

```bash
render workflows dev -- python main.py
render workflows tasks list --local
```

The CLI local server is optional for the pure validation tests. No Render API key is required for those tests.

## Next integration gate

Before connecting this workflow to the existing Task Engine:

1. Define a private authenticated request contract and idempotency key.
2. Ensure task creation returns the durable IRHCF task ID immediately.
3. Poll/receive task lifecycle updates without duplicating execution.
4. Pass final requirement coverage and evidence through the existing fail-closed completion verifier.
5. Test retries, duplicate delivery, cancellation, timeout and worker restart.
6. Keep production deployment disabled until all tests pass and cost is reviewed.

Render Workflow deployment is intentionally not configured in this prototype.
