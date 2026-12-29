"use strict";
(() => {
  const API = "/api/n-rendering-power";
  const token = (() => { try { return localStorage.getItem("nkwasibwe_auth_token") || ""; } catch (_) { return ""; } })();
  const $ = id => document.getElementById(id);
  let inventory = null;
  let connected = false;
  let pendingApiKey = "";
  let actionInProgress = false;

  async function api(path, options = {}) {
    const response = await fetch(API + path, {
      ...options,
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(options.headers || {})
      }
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || "Request failed (" + response.status + ").");
    return body;
  }
  function badge(state, label) {
    const el = $("connectionBadge");
    el.dataset.state = state;
    el.textContent = label;
    $("footerStatus").textContent = label;
  }
  function showError(error) {
    $("connectionMessage").textContent = error.message || "Could not complete the request.";
    badge("error", "Connection issue");
  }
  function setRows(targetId, groups) {
    const target = $(targetId);
    const entries = Object.entries(groups || {});
    if (!entries.length) { target.innerHTML = '<p class="nr-empty">No resources available.</p>'; return; }
    target.replaceChildren();
    for (const [name, item] of entries) {
      const row = document.createElement("div");
      row.className = "nr-resource-row";
      const label = document.createElement("span");
      label.textContent = name.replace(/[A-Z]/g, m => " " + m).replace(/^./, m => m.toUpperCase());
      const count = document.createElement("strong");
      count.textContent = item.available ? String(item.items.length) + " found" : "Unavailable";
      row.append(label, count);
      target.append(row);
    }
  }
  function updateInventory(data) {
    inventory = data;
    const r = data.resources || {};
    const serviceKeys = ["services"];
    const computeTotal = serviceKeys.reduce((n, key) => n + (r[key]?.items?.length || 0), 0);
    const dataTotal = (r.postgres?.items?.length || 0) + (r.keyValue?.items?.length || 0) + (r.disks?.items?.length || 0);
    const automationTotal = (r.workflows?.items?.length || 0) + (r.maintenance?.items?.length || 0);
    $("totalResources").textContent = String(data.totalResources ?? "—");
    $("serviceCount").textContent = String(computeTotal);
    $("dataCount").textContent = String(dataTotal);
    $("automationCount").textContent = String(automationTotal);
    $("inventoryTime").textContent = "Updated " + new Date(data.fetchedAt).toLocaleString();
    $("inventorySummary").replaceChildren();
    for (const [name, item] of Object.entries(r)) {
      const row = document.createElement("div");
      row.className = "nr-resource-row";
      const label = document.createElement("span");
      label.textContent = name.replace(/[A-Z]/g, m => " " + m).replace(/^./, m => m.toUpperCase());
      const count = document.createElement("strong");
      count.textContent = item.available ? item.items.length + " resources" : "Unavailable";
      row.append(label, count);
      $("inventorySummary").append(row);
    }
    setRows("computeInventory", { services: r.services || { available: true, items: [] } });
    setRows("dataInventory", { postgres: r.postgres || { available: false, items: [] }, keyValue: r.keyValue || { available: false, items: [] }, disks: r.disks || { available: false, items: [] }, envGroups: r.envGroups || { available: false, items: [] } });
    setRows("automationInventory", { workflows: r.workflows || { available: false, items: [] } });
    setRows("operationsInventory", { maintenance: r.maintenance || { available: false, items: [] }, projects: r.projects || { available: false, items: [] } });
    const select = $("resourceSelect");
    select.replaceChildren();
    const choices = [];
    for (const [key, label] of [["services", "Service"], ["postgres", "Postgres"], ["keyValue", "Key Value"]]) {
      for (const item of (r[key]?.items || [])) {
        if (item && item.id) choices.push({ id: item.id, label: (item.name || item.id) + " · " + label });
      }
    }
    for (const choice of choices) {
      const option = document.createElement("option");
      option.value = choice.id;
      option.textContent = choice.label;
      select.append(option);
    }
    select.disabled = choices.length === 0;
    $("loadObservabilityButton").disabled = choices.length === 0;
    $("loadDeploysButton").disabled = !choices.some(choice => choice.id.startsWith("srv-"));
    updateServiceActionButtons();
    if (choices.length) select.value = choices[0].id;
    $("analyzeMigrationButton").disabled = false;
    $("exportMigrationButton").disabled = false;
    $("migrationMessage").textContent = "Inventory is ready. The manifest contains metadata only; it excludes secrets and does not move live data.";
    const ready = $("readinessList").querySelectorAll("div");
    ready[0].lastElementChild.textContent = "Connected";
    ready[1].lastElementChild.textContent = "Encrypted storage required";
    ready[2].lastElementChild.textContent = "Manifest preparation available";
    ready[3].lastElementChild.textContent = "Read-only inventory";
  }
  function updateServiceActionButtons() {
    const selected = $("resourceSelect")?.value || "";
    const isService = selected.startsWith("srv-");
    if ($("restartServiceButton")) $("restartServiceButton").disabled = !isService || actionInProgress;
    if ($("deployServiceButton")) $("deployServiceButton").disabled = !isService || actionInProgress;
  }
  async function runServiceAction(action) {
    const serviceId = $("resourceSelect").value;
    if (!serviceId.startsWith("srv-") || actionInProgress) return;
    const phrase = action.toUpperCase() + " " + serviceId;
    const entered = window.prompt(
      (action === "deploy" ? "Deploy the latest commit for this existing free service?" : "Restart this existing free service?") +
      " This can briefly interrupt the service. Type exactly: " + phrase
    );
    if (entered !== phrase) {
      $("operationsOutput").textContent = "Action cancelled. No Render change was requested.";
      return;
    }
    actionInProgress = true;
    updateServiceActionButtons();
    $("operationsOutput").textContent = "Verifying workspace, free plan and owner confirmation…";
    try {
      const result = await api("/service/" + encodeURIComponent(serviceId) + "/actions", {
        method: "POST",
        body: JSON.stringify({ action, confirmation: entered })
      });
      $("operationsOutput").textContent = JSON.stringify(result, null, 2);
      if (action === "deploy") {
        const deploys = await api("/service/" + encodeURIComponent(serviceId) + "/deploys");
        $("operationsOutput").textContent += "\n\nLatest deploy history:\n" + JSON.stringify(deploys.deploys || [], null, 2);
      }
    } catch (error) {
      $("operationsOutput").textContent = error.message;
    } finally {
      actionInProgress = false;
      updateServiceActionButtons();
    }
  }

  async function refreshInventory() {
    if (!token) throw new Error("Injira muri konti ya Nkwasibwe IRHCF mbere yo guhuza Render.");
    const data = await api("/inventory");
    updateInventory(data);
    badge("connected", "Connected · " + (data.workspace?.name || "Render"));
  }
  async function refreshStatus() {
    if (!token) {
      badge("error", "Sign in required");
      $("connectionMessage").textContent = "Injira muri konti ya Nkwasibwe IRHCF kugira ngo ukoreshe iyi cloud workspace.";
      return;
    }
    const status = await api("/status");
    connected = status.connected;
    if (status.workspace) {
      $("workspaceInfo").hidden = false;
      $("workspaceInfo").textContent = "Connected workspace: " + status.workspace.name + " (" + status.workspace.id + ")";
    }
    $("connectForm").hidden = connected;
    $("disconnectButton").hidden = !connected;
    badge(connected ? "connected" : "unknown", connected ? "Connected · " + status.workspace.name : "Not connected");
    if (!status.credentialEncryptionReady) $("connectionMessage").textContent = "Server-side IRHCF_CREDENTIALS_KEY ntirashyizweho. Render API key ntishobora kubikwa neza kugeza secret encryption ibonetse.";
    else if (!connected) $("connectionMessage").textContent = "API key ibikwa encrypted kuri server. Nta key igaragara muri dashboard nyuma yo kuyibika.";
    if (connected) await refreshInventory();
  }

  document.querySelectorAll("[data-tab]").forEach(button => button.addEventListener("click", () => {
    document.querySelectorAll("[data-tab]").forEach(item => item.classList.toggle("active", item === button));
    document.querySelectorAll("[data-panel]").forEach(panel => { panel.hidden = panel.dataset.panel !== button.dataset.tab; });
  }));
  $("connectForm").addEventListener("submit", async event => {
    event.preventDefault();
    if (!token) return showError(new Error("Sign in to Nkwasibwe IRHCF first."));
    const input = $("renderApiKey");
    const button = $("verifyRenderButton");
    button.disabled = true;
    try {
      if (!pendingApiKey) {
        const apiKey = input.value.trim();
        if (!apiKey) return;
        button.textContent = "Checking workspaces…";
        const result = await api("/workspaces", { method: "POST", body: JSON.stringify({ apiKey }) });
        pendingApiKey = apiKey;
        input.value = "";
        const select = $("renderWorkspaceSelect");
        select.replaceChildren();
        for (const workspace of result.workspaces || []) {
          const option = document.createElement("option");
          option.value = workspace.id;
          option.textContent = workspace.name + " · " + workspace.id;
          select.append(option);
        }
        if (!select.options.length) throw new Error("No accessible Render workspace was returned.");
        $("workspacePicker").hidden = false;
        input.hidden = true;
        button.textContent = "Connect selected workspace";
        $("connectionMessage").textContent = "API key verified. Choose the exact workspace to connect; the key remains only in temporary page memory until you connect.";
        return;
      }
      button.textContent = "Connecting…";
      const result = await api("/connect", { method: "POST", body: JSON.stringify({ apiKey: pendingApiKey, workspaceId: $("renderWorkspaceSelect").value }) });
      pendingApiKey = "";
      $("workspacePicker").hidden = true;
      $("workspaceInfo").hidden = false;
      $("workspaceInfo").textContent = "Connected workspace: " + result.workspace.name + " (" + result.workspace.id + ")";
      $("connectForm").hidden = true;
      $("disconnectButton").hidden = false;
      $("connectionMessage").textContent = "Render API key verified and stored encrypted. Key is not returned to this browser.";
      await refreshInventory();
    } catch (error) { showError(error); }
    finally { button.disabled = false; button.textContent = pendingApiKey ? "Connect selected workspace" : "Verify API key"; }
  });
  $("refreshButton").addEventListener("click", async () => {
    try { await refreshStatus(); } catch (error) { showError(error); }
  });
  $("loadDeploysButton").addEventListener("click", async () => {
    const id = $("resourceSelect").value;
    if (!id || !id.startsWith("srv-")) return;
    $("operationsOutput").textContent = "Loading deploy history…";
    try {
      const data = await api("/service/" + encodeURIComponent(id) + "/deploys");
      $("operationsOutput").textContent = JSON.stringify(data.deploys || [], null, 2);
    } catch (error) { $("operationsOutput").textContent = error.message; }
  });
  $("resourceSelect").addEventListener("change", updateServiceActionButtons);
  $("restartServiceButton").addEventListener("click", () => runServiceAction("restart"));
  $("deployServiceButton").addEventListener("click", () => runServiceAction("deploy"));
  $("loadObservabilityButton").addEventListener("click", async () => {
    const id = $("resourceSelect").value;
    if (!id) return;
    $("operationsOutput").textContent = "Loading metrics and logs…";
    try {
      const data = await api("/observability?resourceId=" + encodeURIComponent(id));
      $("operationsOutput").textContent = JSON.stringify(data, null, 2);
    } catch (error) { $("operationsOutput").textContent = error.message; }
  });
  $("disconnectButton").addEventListener("click", async () => {
    if (!window.confirm("Disconnect Render from N rendering power? This removes the encrypted API key from IRHCF; it does not delete Render resources.")) return;
    try {
      await api("/connect", { method: "DELETE" });
      connected = false;
      pendingApiKey = "";
      inventory = null;
      $("workspaceInfo").hidden = true;
      $("connectForm").hidden = false;
      $("disconnectButton").hidden = true;
      $("totalResources").textContent = "—";
      $("serviceCount").textContent = "—";
      $("dataCount").textContent = "—";
      $("automationCount").textContent = "—";
      badge("unknown", "Disconnected");
      $("connectionMessage").textContent = "Render connection removed. Render resources were not changed.";
    } catch (error) { showError(error); }
  });
  $("analyzeMigrationButton").addEventListener("click", () => {
    if (!inventory || !window.NRenderingPowerMigration) return;
    const resources = inventory.resources || {};
    const targetByType = {
      web_service: "IRHCF native web/container runtime",
      static_site: "IRHCF static hosting + CDN",
      private_service: "IRHCF private service network",
      background_worker: "IRHCF worker + queue runtime",
      cron_job: "IRHCF scheduler",
      postgres: "IRHCF PostgreSQL adapter",
      key_value: "IRHCF Redis-compatible storage",
      workflow: "IRHCF durable workflow engine",
      disk: "IRHCF persistent storage adapter",
      envGroup: "IRHCF encrypted configuration vault",
      envGroups: "IRHCF encrypted configuration vault",
      keyValue: "IRHCF Redis-compatible storage",
      workflows: "IRHCF durable workflow engine",
      projects: "IRHCF project and environment manager",
      maintenance: "IRHCF maintenance scheduler",
      blueprint: "IRHCF infrastructure-as-code compiler",
      blueprints: "IRHCF infrastructure-as-code compiler",
      buildSource: "IRHCF shared build and source pipeline",
      buildSources: "IRHCF shared build and source pipeline",
      webhook: "IRHCF event delivery and webhook gateway",
      webhooks: "IRHCF event delivery and webhook gateway",
      registryCredential: "IRHCF secret vault and registry credential broker",
      registryCredentials: "IRHCF secret vault and registry credential broker",
      notificationOverride: "IRHCF service notification policy",
      notificationOverrides: "IRHCF service notification policy",
      sandbox: "IRHCF isolated sandbox runner (not yet provisioned)",
      sandboxes: "IRHCF isolated sandbox runner (not yet provisioned)",
      sandboxGroup: "IRHCF isolated sandbox pool (not yet provisioned)",
      sandboxGroups: "IRHCF isolated sandbox pool (not yet provisioned)"
    };
    const rows = [];
    const blockers = new Set();
    for (const [kind, group] of Object.entries(resources)) {
      if (group?.available !== true) blockers.add("inventory_group_unavailable:" + kind);
      if (group?.truncated === true) blockers.add("inventory_group_truncated:" + kind);
      for (const item of (group?.items || [])) {
        const type = String(item.type || item.serviceType || kind).toLowerCase();
        const target = targetByType[type] || targetByType[kind] || "Manual architecture review required";
        const dependencies = [];
        for (const key of ["serviceId", "postgresId", "keyValueId", "diskId", "envGroupId", "environmentId", "projectId", "blueprintId", "buildSourceId"]) {
          if (item[key]) dependencies.push({ type:key, id:String(item[key]) });
        }
        for (const id of Array.isArray(item.envGroupIds) ? item.envGroupIds : []) {
          dependencies.push({ type:"envGroupId", id:String(id) });
        }
        for (const link of Array.isArray(item.serviceLinks) ? item.serviceLinks : []) {
          if (link?.id) dependencies.push({ type:"serviceId", id:String(link.id) });
        }
        const diskId = item.serviceDetails?.disk?.id || item.disk?.id;
        if (diskId) dependencies.push({ type:"diskId", id:String(diskId) });
        const blockersForResource = [
          "native_target_not_provisioned",
          "zero_cost_capacity_not_verified",
          "functional_parity_not_tested"
        ];
        if (["postgres", "disk", "keyValue"].includes(kind) || ["postgres", "disk", "key_value"].includes(type)) {
          blockersForResource.push("data_export_import_and_integrity_test_not_completed");
        }
        if (item.envVars || item.secretFiles || item.envGroupIds || kind === "registryCredentials") {
          blockersForResource.push("secret_rotation_and_configuration_rebinding_required");
        }
        rows.push({
          sourceType:kind,
          sourceId:item.id || null,
          sourceName:item.name || item.id || "Unnamed resource",
          sourcePlan:item.plan || item.serviceDetails?.plan || null,
          sourceRegion:item.region || item.serviceDetails?.region || null,
          sourceStatus:item.status || item.suspended || null,
          target,
          dependencies,
          status:"assessment_only",
          blockers:blockersForResource
        });
        for (const blocker of blockersForResource) blockers.add(blocker);
      }
    }
    const dependencyAnalysis = window.NRenderingPowerMigration.analyzeDependencies(rows);
    const { dependencyOrder, dependencyCycles, unresolvedDependencies, dependencyOrderComplete } = dependencyAnalysis;
    if (dependencyCycles.length) blockers.add("dependency_graph_has_cycles");
    if (unresolvedDependencies.length) blockers.add("unresolved_dependencies_require_review");
    const plan = {
      format:"irhcf-migration-plan",
      version:1,
      generatedAt:new Date().toISOString(),
      source:inventory.workspace,
      status:"assessment_only_not_migrated",
      resourcesAnalyzed:rows.length,
      blockers:Array.from(blockers),
      dependencyOrder,
      dependencyCycles,
      unresolvedDependencies,
      dependencyOrderComplete,
      resources:rows,
      safety:{secretsIncluded:false,liveDataMoved:false,sourceResourcesChanged:false,cutoverAllowed:false,ownerApprovalRequired:true}
    };
    $("migrationPlanOutput").textContent = JSON.stringify(plan,null,2);
    $("migrationMessage").textContent = "Dependency analysis completed. This is an assessment only; no resource, secret or live data has been moved.";
  });
  $("exportMigrationButton").addEventListener("click", () => {
    if (!inventory) return;
    const manifest = {
      format: "irhcf-cloud-migration-manifest",
      version: 1,
      generatedAt: new Date().toISOString(),
      sourceProvider: "render",
      sourceWorkspace: inventory.workspace,
      migrationMode: "assessment-only",
      safety: { secretsIncluded: false, liveDataMoved: false, resourcesChanged: false, ownerApprovalRequiredForCutover: true },
      resources: inventory.resources,
      mapping: {
        web_service: "IRHCF native web runtime / container service",
        static_site: "IRHCF static hosting and CDN layer",
        private_service: "IRHCF private service network",
        background_worker: "IRHCF worker supervisor and queue runtime",
        cron_job: "IRHCF scheduler",
        postgres: "IRHCF-managed PostgreSQL or compatible database",
        key_value: "IRHCF-managed Redis-compatible store",
        workflow: "IRHCF durable workflow engine",
        disk: "IRHCF persistent block/object storage"
      },
      requiredNextSteps: ["dependency-analysis", "source-and-data-export", "target-capacity-and-cost-check", "secret-rotation", "restore-and-integrity-tests", "security-and-load-tests", "owner-approved-cutover", "rollback-validation"]
    };
    const blob = new Blob([JSON.stringify(manifest, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = "n-rendering-power-migration-manifest.json";
    anchor.click();
    URL.revokeObjectURL(url);
    $("migrationMessage").textContent = "Manifest prepared. It contains sanitized resource metadata only; no credentials, database exports or live workload data.";
  });

  refreshStatus().catch(showError);
})();