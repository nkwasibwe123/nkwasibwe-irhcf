"use strict";
const PLATFORMS = Object.freeze([
  { id: "github-copilot", name: "GitHub Copilot", strength: ["repository research and planning", "issue and pull-request workflow", "code review"] },
  { id: "vscode-agents", name: "VS Code Agents", strength: ["IDE and debugger context", "parallel sessions", "multi-provider harness"] },
  { id: "cursor", name: "Cursor", strength: ["codebase-aware editing", "multi-file changes", "terminal iteration"] },
  { id: "replit", name: "Replit Agent", strength: ["prompt-to-app", "runtime and database", "checks and deployment"] },
  { id: "lovable", name: "Lovable", strength: ["full-stack generation", "visual iteration", "Git sync and integrations"] },
  { id: "bolt", name: "Bolt.new", strength: ["browser-first app generation", "live preview", "iterative changes"] },
  { id: "vercel-v0", name: "Vercel v0", strength: ["UI generation", "visual editing", "deployment handoff"] },
  { id: "devin", name: "Devin", strength: ["delegated engineering", "autonomous task execution", "long-running handoff"] },
  { id: "claude-code", name: "Claude Code", strength: ["terminal-native repository work", "debugging and refactoring", "tool-driven implementation"] },
  { id: "openai-codex", name: "OpenAI Codex", strength: ["delegated coding tasks", "cloud execution", "repository changes and review"] }
]);
const CAPABILITIES = Object.freeze([
  ["requirements","Planning & requirements","Capture exact intent, constraints, acceptance criteria and non-goals.","contract"],
  ["research","Technical research","Compare approaches and record source-backed decisions.","integration"],
  ["architecture","Architecture design","Select stack, components, data model, interfaces and migrations.","integration"],
  ["project_templates","Project templates","Validated starters for web, API, full-stack, mobile, desktop, CLI and data apps.","integration"],
  ["code_generation","Code generation","Create and modify real multi-file source code in a versioned workspace.","integration"],
  ["repository_context","Repository understanding","Search files, symbols, dependencies, history and instructions.","integration"],
  ["visual_editor","Visual and code editor","Inspect and edit source with diffs, undo and safe save.","planned"],
  ["design_to_code","Design-to-code","Convert supplied designs into responsive UI.","planned"],
  ["agent_teams","Specialist agent teams","Delegate bounded work to planner, architect, frontend, backend, QA and security agents.","integration"],
  ["parallel_execution","Parallel work","Run independent agents concurrently with ownership and conflict handling.","infrastructure"],
  ["task_persistence","Persistent task lifecycle","Persist tasks, checkpoints, attempts, leases and progress across restarts.","partial"],
  ["terminal_runner","Isolated terminal","Run allowlisted commands inside an ephemeral isolated workspace.","infrastructure"],
  ["dependency_management","Dependency management","Resolve, install, audit and pin packages reproducibly.","integration"],
  ["build_system","Build pipeline","Run framework-specific builds and preserve logs and artifacts.","integration"],
  ["unit_tests","Unit testing","Run unit tests and report exact counts and failures.","integration"],
  ["integration_tests","Integration testing","Test APIs, databases, queues and service boundaries with isolated fixtures.","integration"],
  ["browser_e2e","Browser end-to-end tests","Test user journeys, forms, navigation and responsive layouts.","infrastructure"],
  ["accessibility","Accessibility QA","Check semantics, keyboard operation, contrast and accessible names.","integration"],
  ["security_scanning","Security scanning","Scan dependencies, secrets, injection risks, auth and unsafe paths.","integration"],
  ["repair_loop","Automated repair loop","Diagnose failed checks, apply bounded fixes and rerun tests.","integration"],
  ["quality_gates","Evidence-based quality gates","Block delivery when files, tests or criteria lack evidence.","contract"],
  ["live_preview","Live preview","Serve the actual running project in an isolated, account-scoped runtime.","infrastructure"],
  ["responsive_preview","Responsive preview","Preview phone, tablet and desktop layouts with viewport controls.","planned"],
  ["console_network","Console and network diagnostics","Expose runtime errors, failed requests and server logs safely.","planned"],
  ["database_design","Database and migrations","Design schemas, generate migrations and validate rollback strategy.","integration"],
  ["auth_rbac","Authentication and authorization","Implement secure login, sessions, roles, permissions and tenant isolation.","integration"],
  ["api_integrations","API and connector integrations","Generate typed clients, validate secrets and test integrations.","integration"],
  ["file_artifacts","Project files and artifacts","Save, browse, download and version source and build outputs.","partial"],
  ["git_workflow","Git and pull requests","Create branches, commits, diffs and reviewable pull requests.","partial"],
  ["collaboration","Team collaboration","Support members, comments, reviews and activity history.","planned"],
  ["deployment","Deployment pipeline","Deploy approved builds with health checks, rollback and history.","infrastructure"],
  ["observability","Runtime monitoring","Track uptime, errors, latency, logs and resource usage.","integration"],
  ["documentation","Documentation generation","Generate README, setup, API, architecture and operations guides.","integration"],
  ["mobile_apps","Mobile application builds","Support cross-platform builds and device/emulator validation.","planned"],
  ["desktop_apps","Desktop application builds","Package desktop apps and verify platform-specific outputs.","planned"],
  ["cli_libraries","CLI and library projects","Build, test, package and version command-line tools and libraries.","integration"],
  ["data_apps","Data applications","Build data import, validation, transformation, visualization and export.","integration"],
  ["cost_controls","Cost and quota controls","Estimate provider and compute costs, enforce budgets and require approval.","partial"],
  ["self_hosted_models","Local and self-hosted models","Route to local models when configured and expose honest limits.","infrastructure"],
  ["localization","Localization and accessibility","Support multilingual project content and accessible interactions.","planned"],
  ["backup_recovery","Backup and recovery","Checkpoint workspaces, preserve artifacts and restore known-good versions.","integration"],
  ["release_governance","Release governance","Require review, migration checks, approvals and verified rollback.","integration"]
].map(([id,category,description,baseline]) => Object.freeze({id,category,description,baseline})));
function evaluateCapability(capability, evidence = []) {
  const records = Array.isArray(evidence) ? evidence.filter(item => item && item.capabilityId === capability.id) : [];
  const required = Array.isArray(capability.requiredEvidence) ? capability.requiredEvidence : [];
  const passed = new Set(records.filter(item => item.status === "passed" && typeof item.evidence === "string" && item.evidence.trim() && typeof item.source === "string" && item.source.trim()).map(item => item.checkId));
  const failed = records.filter(item => item.status === "failed" || item.status === "blocked");
  const missing = required.filter(id => !passed.has(id));
  const verified = required.length > 0 && missing.length === 0 && failed.length === 0;
  return {id:capability.id,category:capability.category,description:capability.description,baseline:capability.baseline,status:verified?"verified":failed.length?"failing":capability.baseline,verified,evidenceCount:passed.size,missingEvidence:missing,failures:failed.map(item=>({checkId:item.checkId,status:item.status,reason:String(item.reason||"").slice(0,500)}))};
}
function buildCapabilityReport(evidence = []) {
  const capabilities = CAPABILITIES.map(item => evaluateCapability(item,evidence));
  const counts = capabilities.reduce((out,item)=>(out[item.status]=(out[item.status]||0)+1,out),{});
  return {schemaVersion:1,benchmarkPlatforms:PLATFORMS.map(item=>({...item,strength:[...item.strength]})),totalCapabilities:capabilities.length,verifiedCapabilities:capabilities.filter(item=>item.verified).length,counts,capabilities};
}
module.exports = {PLATFORMS,CAPABILITIES,evaluateCapability,buildCapabilityReport};
