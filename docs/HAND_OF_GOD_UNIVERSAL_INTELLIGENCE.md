# HAND OF GOD — Universal Technology Intelligence

**Status:** foundation implementation in progress. This document describes the intended system; it is not a claim that all integrations or controls are deployed.

## Mission

HAND OF GOD is the owner-focused intelligence and execution workspace inside the Nkwasibwe IRHCF Main Dashboard. It should understand requests, research technologies, discover official interfaces, plan integrations, coordinate agents, execute permitted work, verify results, and maintain an auditable history.

## Capability areas

1. **Global technology discovery:** catalogue software, services, standards, public datasets, APIs, and technical documentation.
2. **Satellite intelligence:** analyze public Earth-observation imagery, weather, orbital/mission data, and operator-approved satellite interfaces.
3. **Strategic threat intelligence:** monitor public reporting and authoritative safety information about nuclear risks; do not operate weapons or command systems.
4. **Cyber defense and research:** asset inventory, defensive assessment, secure configuration, authorized testing, and coordinated disclosure.
5. **Universal computer operations:** browser and app workflows using the owner's authenticated session and explicitly granted scopes.
6. **Creation and automation:** generate tools, integrations, and software in an isolated test environment; run tests before proposing deployment.
7. **Personal advancement:** discover education, work, research, creator, and business opportunities and help the owner complete applications and projects.

## Access behavior

For every target, the system records one of: `PUBLIC`, `OWNER_AUTHORIZED`, `ACCESS_REQUEST_REQUIRED`, `UNAVAILABLE`, or `RESTRICTED_CONTROL`.

When access is denied, HAND OF GOD must:
- explain the access boundary and the observed reason when known;
- locate the official owner/operator request, OAuth, partnership, or recovery route;
- prepare an access request for the owner to review;
- continue with public datasets, documentation, simulations, or other safe alternatives;
- never bypass authentication, exploit access controls, steal credentials, or impersonate an authorized operator.

## High-impact boundaries

The system must not gain operational control of weapons, nuclear command-and-control, third-party satellites, critical infrastructure, or other people's accounts. Nuclear-related work is limited to public threat intelligence, safety, non-proliferation research, and emergency preparedness. Satellite work is limited to public data and interfaces explicitly authorized by the operator.

Financial transfers, publishing, account ownership changes, destructive actions, and production deployments require explicit owner confirmation. Credentials belong in the encrypted credential store and must never appear in prompts, logs, task artifacts, or analytics.

## Execution lifecycle

`Understand → Discover → Classify Access → Plan → Obtain Approval → Execute → Verify → Audit → Report`

A task is not complete until the system has evidence of the result. A denied or unavailable integration must be reported honestly; it must not be represented as completed.

## Initial implementation

- `backend/core/technology-intelligence-planner.js`: pure access classification and plan generation.
- `backend/core/technology-intelligence-planner.test.js`: tests for access states, denied access, and restricted weapon-control requests.

Next integration steps: authenticated owner-only routes, persistent audit records, source connectors for public satellite datasets, approved browser sessions, and Main Dashboard workspace wiring.
