"use strict";
(() => {
  const API = "/api/n-rendering-power";
  const NATIVE_API = "/api/n-rendering-power/native";
  const token = (() => { try { return localStorage.getItem("nkwasibwe_auth_token") || ""; } catch (_) { return ""; } })();
  const $ = id => document.getElementById(id);
  let inventory = null;
  let connected = false;
  let billableDomainChangesEnabled = false;
  let paidOperationsEnabled = false;
  let connectedWorkspaceId = "";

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
    setRows("blueprintInventory", { blueprints: r.blueprints || { available: false, items: [] } });
    setRows("operationsInventory", { maintenance: r.maintenance || { available: false, items: [] }, projects: r.projects || { available: false, items: [] } });
    setRows("sandboxInventory", { sandboxes: r.sandboxes || { available: false, items: [] }, sandboxGroups: r.sandboxGroups || { available: false, items: [] } });
    const sandboxGroupSelect = $("sandboxGroupSelect");
    sandboxGroupSelect.replaceChildren();
    for (const item of (r.sandboxGroups?.items || [])) {
      if (!item?.id) continue;
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = (item.name || item.id) + " · " + (item.region || "region unknown");
      sandboxGroupSelect.append(option);
    }
    sandboxGroupSelect.disabled = sandboxGroupSelect.options.length === 0;
    $("loadSandboxResourcesButton").disabled = sandboxGroupSelect.options.length === 0;
    setRows("platformIntegrationsInventory", { buildSources: r.buildSources || { available: false, items: [] }, dedicatedIPs: r.dedicatedIPs || { available: false, items: [] }, webhooks: r.webhooks || { available: false, items: [] }, registryCredentials: r.registryCredentials || { available: false, items: [] }, notificationSettings: r.notificationSettings || { available: false, items: [] }, notificationOverrides: r.notificationOverrides || { available: false, items: [] } });
    const workspaceNotifications = (r.notificationSettings?.items || [])[0];
    if (workspaceNotifications) {
      if (typeof workspaceNotifications.emailEnabled === "boolean") $("workspaceEmailEnabled").value = String(workspaceNotifications.emailEnabled);
      if (typeof workspaceNotifications.previewNotificationsEnabled === "boolean") $("workspacePreviewEnabled").value = String(workspaceNotifications.previewNotificationsEnabled);
      if (["none", "failure", "all"].includes(workspaceNotifications.notificationsToSend)) $("workspaceNotificationsToSend").value = workspaceNotifications.notificationsToSend;
    }
    const notificationServiceSelect = $("notificationServiceSelect");
    notificationServiceSelect.replaceChildren();
    for (const item of (r.services?.items || [])) {
      if (!item?.id) continue;
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = (item.name || item.id) + " · " + item.id;
      notificationServiceSelect.append(option);
    }
    notificationServiceSelect.disabled = notificationServiceSelect.options.length === 0;
    syncServiceNotificationInputs();
    const webhookSelect = $("webhookSelect");
    webhookSelect.replaceChildren();
    for (const item of (r.webhooks?.items || [])) {
      if (!item?.id) continue;
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = (item.name || item.id) + " · " + item.id;
      webhookSelect.append(option);
    }
    webhookSelect.disabled = webhookSelect.options.length === 0;
    $("loadWebhookEventsButton").disabled = webhookSelect.options.length === 0;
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
    const runtimeSelect = $("runtimeServiceSelect");
    runtimeSelect.replaceChildren();
    for (const item of (r.services?.items || [])) {
      if (!item?.id) continue;
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = (item.name || item.id) + " · " + item.id;
      runtimeSelect.append(option);
    }
    runtimeSelect.disabled = runtimeSelect.options.length === 0;
    $("loadRuntimeDetailsButton").disabled = runtimeSelect.options.length === 0;
    $("loadObservabilityStreamsButton").disabled = runtimeSelect.options.length === 0;
    const buildSelect = $("buildSourceSelect");
    buildSelect.replaceChildren();
    for (const item of (r.buildSources?.items || [])) {
      if (!item?.id) continue;
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = (item.name || item.id) + " · " + item.id;
      buildSelect.append(option);
    }
    buildSelect.disabled = buildSelect.options.length === 0;
    $("loadBuildHistoryButton").disabled = buildSelect.options.length === 0;
    $("loadBuildConfigButton").disabled = buildSelect.options.length === 0;
    const serviceChoices = (r.services?.items || []).filter(item => item && /^srv-[a-z0-9]{10,40}$/i.test(item.id || ""));
    const routingSelect = $("routingServiceSelect");
    routingSelect.replaceChildren();
    for (const item of serviceChoices) {
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = (item.name || item.id) + " · " + item.id;
      routingSelect.append(option);
    }
    routingSelect.disabled = routingSelect.options.length === 0;
    ["headerRulePath", "headerRuleName", "headerRuleValue", "headerRuleConfirmation", "routeRuleSource", "routeRuleDestination", "routeRuleConfirmation"].forEach(id => { $(id).disabled = routingSelect.options.length === 0; });
    $("routeRuleType").disabled = routingSelect.options.length === 0;
    updateRoutingConfirmation();
    const actionSelect = $("actionServiceSelect");
    actionSelect.replaceChildren();
    for (const item of serviceChoices) {
      const option = document.createElement("option");
      option.value = item.id;
      option.dataset.plan = String(item.plan || item.serviceDetails?.plan || "").toLowerCase();
      option.textContent = (item.name || item.id) + " · " + item.id + " · " + (option.dataset.plan || "plan unknown");
      actionSelect.append(option);
    }
    actionSelect.disabled = serviceChoices.length === 0;
    $("serviceActionSelect").disabled = serviceChoices.length === 0;
    $("actionConfirmation").disabled = serviceChoices.length === 0;
    $("executeServiceActionButton").disabled = serviceChoices.length === 0;
    $("loadActionAuditButton").disabled = false;
    $("loadRenderAuditButton").disabled = false;
    $("loadAutomationRunsButton").disabled = false;
    $("validateBlueprintButton").disabled = false;
    if (serviceChoices.length) { updateActionConfirmation(); updateDomainConfirmation(); }
    else $("actionConfirmationHint").textContent = "No Render services available for actions.";
    const envGroupSelect = $("envGroupSelect");
    envGroupSelect.replaceChildren();
    for (const item of (r.envGroups?.items || [])) {
      if (!item?.id) continue;
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = (item.name || item.id) + " · " + item.id;
      envGroupSelect.append(option);
    }
    envGroupSelect.disabled = envGroupSelect.options.length === 0;
    $("loadEnvGroupConfigButton").disabled = envGroupSelect.options.length === 0;
    $("envGroupVarKey").disabled = envGroupSelect.options.length === 0;
    $("envGroupVarValue").disabled = envGroupSelect.options.length === 0;
    $("envGroupConfirmation").disabled = envGroupSelect.options.length === 0;
    $("updateEnvGroupVarButton").disabled = envGroupSelect.options.length === 0;
    const postgresSelect = $("postgresSelect");
    postgresSelect.replaceChildren();
    for (const item of (r.postgres?.items || [])) {
      if (!item?.id) continue;
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = (item.name || item.id) + " · " + item.id;
      postgresSelect.append(option);
    }
    postgresSelect.disabled = postgresSelect.options.length === 0;
    $("loadPostgresBackupsButton").disabled = postgresSelect.options.length === 0;
    $("loadPostgresDiagnosticsButton").disabled = postgresSelect.options.length === 0;
    const diskSelect = $("diskSelect");
    diskSelect.replaceChildren();
    for (const item of (r.disks?.items || [])) {
      if (!item?.id) continue;
      const option = document.createElement("option");
      option.value = item.id;
      option.textContent = (item.name || item.id) + " · " + item.id;
      diskSelect.append(option);
    }
    diskSelect.disabled = diskSelect.options.length === 0;
    $("loadDiskSnapshotsButton").disabled = diskSelect.options.length === 0;
    select.disabled = choices.length === 0;
    $("loadObservabilityButton").disabled = choices.length === 0;
    $("loadDeploysButton").disabled = serviceChoices.length === 0;
    const hasService = serviceChoices.length > 0;
    $("loadEventsButton").disabled = !hasService;
    $("loadConfigurationButton").disabled = !hasService;
    $("loadRoutingConfigButton").disabled = !hasService;
    $("envVarKey").disabled = !hasService;
    $("envVarValue").disabled = !hasService;
    $("envConfirmation").disabled = !hasService;
    $("updateEnvVarButton").disabled = !hasService;
    $("loadDomainsButton").disabled = !hasService;
    $("verifyDomainRef").disabled = !hasService;
    $("verifyDomainConfirmation").disabled = !hasService;
    $("customDomainName").disabled = !hasService;
    $("domainConfirmation").disabled = !hasService;
    $("addCustomDomainButton").disabled = !hasService;
    if (choices.length) select.value = choices[0].id;
    $("exportMigrationButton").disabled = false;
    $("analyzeMigrationButton").disabled = false;
    $("migrationMessage").textContent = "Inventory is ready. The manifest contains metadata only; it excludes secrets and does not move live data.";
    const ready = $("readinessList").querySelectorAll("div");
    ready[0].lastElementChild.textContent = "Connected";
    ready[1].lastElementChild.textContent = "Encrypted storage required";
    ready[2].lastElementChild.textContent = "Manifest preparation available";
    ready[3].lastElementChild.textContent = "Read-only inventory";
  }
  function updateEnvConfirmation() {
    const serviceId = $("actionServiceSelect").value;
    const key = $("envVarKey").value.trim();
    const phrase = serviceId && key ? "CONFIRM UPDATE ENV " + serviceId + " " + key : "";
    $("envConfirmationHint").textContent = phrase
      ? "To proceed, type exactly: " + phrase + ". Updating may trigger a new deploy or restart."
      : "Choose a service and enter the variable key.";
    $("envConfirmation").value = "";
    $("updateEnvVarButton").disabled = !serviceId || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key);
  }
  function updateDomainConfirmation() {
    const serviceId = $("actionServiceSelect").value;
    const domain = $("customDomainName").value.trim().toLowerCase().replace(/\.$/, "");
    const phrase = serviceId && domain ? "CONFIRM ADD DOMAIN " + serviceId + " " + domain : "";
    $("domainConfirmationHint").textContent = phrase
      ? "To proceed, type exactly: " + phrase + ". DNS must be configured at your domain registrar."
      : "Choose a service and enter a domain name.";
    $("domainConfirmation").value = "";
    $("addCustomDomainButton").disabled = !billableDomainChangesEnabled || !serviceId || !domain;
    if (!billableDomainChangesEnabled) $("domainConfirmationHint").textContent = "Custom-domain creation is disabled under the current zero-budget policy.";
  }
  function syncServiceNotificationInputs() {
    const serviceId = $("notificationServiceSelect").value;
    const override = (inventory?.notificationOverrides?.items || []).find(item => String(item.serviceId || "") === serviceId);
    $("servicePreviewNotifications").value = override?.previewNotificationsEnabled || "default";
    $("serviceNotificationsToSend").value = override?.notificationsToSend || "default";
    updateNotificationHints();
  }
  function updateRoutingConfirmation() {
    const serviceId = $("routingServiceSelect").value;
    const path = $("headerRulePath").value.trim();
    const name = $("headerRuleName").value.trim();
    const value = $("headerRuleValue").value;
    const safeRulePath = value => {
      if (!value.startsWith("/") || value.startsWith("//") || value.length > 1024 || /[?#\r\n\\]/.test(value)) return false;
      try {
        const decoded = decodeURIComponent(value);
        return !decoded.startsWith("//") && !decoded.includes("\\") && !/[\u0000-\u001f]/.test(decoded) && !decoded.split("/").includes("..");
      } catch (_) { return false; }
    };
    const safeHeaderPath = safeRulePath(path);
    const safeHeaderName = /^[A-Za-z0-9!#$%&'*+.^_`|~-]{1,128}$/.test(name);
    const safeHeaderValue = value.length > 0 && value.length <= 4096 && !/[\r\n]/.test(value);
    const headerPhrase = serviceId && safeHeaderPath && safeHeaderName && safeHeaderValue
      ? "CONFIRM ADD HEADER " + serviceId + " " + path + " " + name : "";
    $("headerRuleHint").textContent = headerPhrase ? "Type exactly: " + headerPhrase : "Choose a service and enter a valid single-line header rule.";
    $("addHeaderRuleButton").disabled = !headerPhrase || $("headerRuleConfirmation").value.trim() !== headerPhrase;
    const type = $("routeRuleType").value;
    const source = $("routeRuleSource").value.trim();
    const destination = $("routeRuleDestination").value.trim();
    const safeRoutePath = safeRulePath;
    const routePhrase = serviceId && ["redirect", "rewrite"].includes(type) && safeRoutePath(source) && safeRoutePath(destination)
      ? "CONFIRM ADD ROUTE " + serviceId + " " + type + " " + source + " " + destination : "";
    $("routeRuleHint").textContent = routePhrase ? "Type exactly: " + routePhrase : "Choose a service and enter safe local source/destination paths.";
    $("addRouteRuleButton").disabled = !routePhrase || $("routeRuleConfirmation").value.trim() !== routePhrase;
  }
  function updateNotificationHints() {
    const workspacePhrase = connectedWorkspaceId ? "CONFIRM WORKSPACE NOTIFICATIONS " + connectedWorkspaceId : "";
    $("workspaceNotificationHint").textContent = workspacePhrase
      ? "Type exactly: " + workspacePhrase
      : "Connect a Render workspace first.";
    const serviceId = $("notificationServiceSelect").value;
    const servicePhrase = serviceId ? "CONFIRM SERVICE NOTIFICATIONS " + serviceId : "";
    $("serviceNotificationHint").textContent = servicePhrase
      ? "Type exactly: " + servicePhrase
      : "Choose a service.";
    $("updateWorkspaceNotificationsButton").disabled = !connectedWorkspaceId || $("workspaceNotificationConfirmation").value.trim() !== workspacePhrase;
    $("updateServiceNotificationsButton").disabled = !serviceId || $("serviceNotificationConfirmation").value.trim() !== servicePhrase;
  }
  function updateActionConfirmation() {
    const serviceId = $("actionServiceSelect").value;
    const action = $("serviceActionSelect").value;
    const deployId = $("rollbackDeploySelect").value;
    const selectedPlan = $("actionServiceSelect").selectedOptions[0]?.dataset.plan || "";
    const paidActionBlocked = ["deploy", "resume", "rollback"].includes(action) && selectedPlan !== "free" && !paidOperationsEnabled;
    const phrase = serviceId && (action !== "rollback" || deployId)
      ? "CONFIRM " + action.toUpperCase() + " " + serviceId + (action === "rollback" ? " " + deployId : "")
      : "";
    $("actionConfirmationHint").textContent = paidActionBlocked
      ? "Blocked by the zero-budget policy: this service has a paid or unverified plan. Only free-plan deploy/resume/rollback is enabled unless the owner separately approves paid operations."
      : phrase
        ? "To proceed, type exactly: " + phrase + (action === "suspend" ? " · This will take the service offline." : action === "rollback" ? " · This changes the running version; automatic deploys remain enabled." : "")
        : action === "rollback" ? "Load deploy history and choose the previous deploy first." : "Choose a service and action.";
    $("actionConfirmation").value = "";
    $("executeServiceActionButton").disabled = !serviceId || (action === "rollback" && !deployId) || paidActionBlocked;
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
    connectedWorkspaceId = status.workspace?.id || "";
    billableDomainChangesEnabled = status.billableDomainChangesEnabled === true;
    paidOperationsEnabled = status.paidOperationsEnabled === true;
    if (status.workspace) {
      $("workspaceInfo").hidden = false;
      $("workspaceInfo").textContent = "Connected workspace: " + status.workspace.name + " (" + status.workspace.id + ")";
    }
    $("connectForm").hidden = connected;
    $("disconnectButton").hidden = !connected;
    badge(connected ? "connected" : "unknown", connected ? "Connected · " + status.workspace.name : "Not connected");
    if (!status.credentialEncryptionReady) $("connectionMessage").textContent = "Server-side IRHCF_CREDENTIALS_KEY ntirashyizweho. Render API key ntishobora kubikwa neza kugeza secret encryption ibonetse.";
    else if (!connected) $("connectionMessage").textContent = "API key ibikwa encrypted kuri server. Nta key igaragara muri dashboard nyuma yo kuyibika.";
    updateNotificationHints();
    if (connected) await refreshInventory();
  }

  let nativeProjects = [];
  let nativeEnvironments = [];
  let nativeServices = [];
  let nativeCapabilities = [];

  async function nativeApi(path, options = {}) {
    const response = await fetch(NATIVE_API + path, {
      ...options,
      cache: "no-store",
      headers: {
        ...(options.body ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(options.headers || {})
      }
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error || "Native request failed (" + response.status + ").");
    return body;
  }

  function nativeMessage(message, isError = false) {
    const node = $("nativeStatusMessage");
    node.textContent = message;
    node.dataset.state = isError ? "error" : "ok";
  }

  function fillNativeSelect(select, items, getValue, getLabel, emptyText) {
    select.replaceChildren();
    if (!items.length) {
      const option = document.createElement("option");
      option.value = "";
      option.textContent = emptyText;
      select.append(option);
      select.disabled = true;
      return;
    }
    for (const item of items) {
      const option = document.createElement("option");
      option.value = getValue(item);
      option.textContent = getLabel(item);
      select.append(option);
    }
    select.disabled = false;
  }

  function renderNativeCapabilities() {
    const filter = $("nativeCapabilityFilter").value;
    const items = nativeCapabilities.filter(item => filter === "all" || item.state === filter);
    const target = $("nativeCapabilitiesList");
    target.replaceChildren();
    if (!items.length) {
      const empty = document.createElement("p");
      empty.className = "nr-empty";
      empty.textContent = "No capabilities match this filter.";
      target.append(empty);
      return;
    }
    for (const item of items) {
      const row = document.createElement("article");
      row.className = "nr-native-capability";
      const copy = document.createElement("div");
      const name = document.createElement("strong");
      name.textContent = item.name;
      const note = document.createElement("p");
      note.textContent = item.note || item.category;
      const category = document.createElement("small");
      category.textContent = item.category;
      copy.append(name, note, category);
      const state = document.createElement("span");
      state.className = "nr-native-state";
      state.dataset.state = item.state;
      state.textContent = item.state.replaceAll("_", " ");
      row.append(copy, state);
      target.append(row);
    }
  }

  function renderNativeProjects() {
    const select = $("nativeEnvironmentProject");
    const previous = select.value;
    fillNativeSelect(select, nativeProjects, item => item.id, item => item.name + " · " + item.slug, "Create a project first");
    if (nativeProjects.some(item => item.id === previous)) select.value = previous;
    $("nativeProjectCount").textContent = String(nativeProjects.length);
    $("nativeEnvironmentForm").querySelector("button").disabled = nativeProjects.length === 0;
    const target = $("nativeProjectsList");
    target.replaceChildren();
    if (!nativeProjects.length) {
      const empty = document.createElement("p");
      empty.className = "nr-empty";
      empty.textContent = "Nta native project iraboneka. Kora project ya mbere.";
      target.append(empty);
    } else {
      for (const project of nativeProjects) {
        const row = document.createElement("div");
        row.className = "nr-native-resource";
        const label = document.createElement("div");
        const title = document.createElement("strong");
        title.textContent = project.name;
        const meta = document.createElement("small");
        meta.textContent = project.slug + " · " + project.id;
        label.append(title, meta);
        const choose = document.createElement("button");
        choose.type = "button";
        choose.className = "nr-button nr-secondary";
        choose.textContent = "Select";
        choose.addEventListener("click", () => {
          select.value = project.id;
          select.dispatchEvent(new Event("change"));
        });
        row.append(label, choose);
        target.append(row);
      }
    }
  }

  async function loadNativeEnvironments(projectId) {
    nativeEnvironments = [];
    nativeServices = [];
    fillNativeSelect($("nativeServiceEnvironment"), [], x => x.id, x => x.name, "Create an environment first");
    $("nativeServiceForm").querySelector("button").disabled = true;
    $("nativeServicesList").replaceChildren();
    if (!projectId) return;
    const data = await nativeApi("/projects/" + encodeURIComponent(projectId) + "/environments");
    nativeEnvironments = data.environments || [];
    fillNativeSelect($("nativeServiceEnvironment"), nativeEnvironments, item => item.id, item => item.name, "Create an environment first");
    $("nativeServiceForm").querySelector("button").disabled = nativeEnvironments.length === 0;
    if (nativeEnvironments.length) await loadNativeServices(nativeEnvironments[0].id);
    else {
      const empty = document.createElement("p");
      empty.className = "nr-empty";
      empty.textContent = "Create production, staging or development environment first.";
      $("nativeServicesList").append(empty);
    }
  }

  async function loadNativeServices(environmentId) {
    const data = await nativeApi("/environments/" + encodeURIComponent(environmentId) + "/services");
    nativeServices = data.services || [];
    const target = $("nativeServicesList");
    target.replaceChildren();
    if (!nativeServices.length) {
      const empty = document.createElement("p");
      empty.className = "nr-empty";
      empty.textContent = "No services in this environment yet.";
      target.append(empty);
      return;
    }
    for (const service of nativeServices) {
      const row = document.createElement("div");
      row.className = "nr-native-resource";
      const copy = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = service.name;
      const meta = document.createElement("small");
      meta.textContent = service.service_type + " · " + service.runtime + " · " + service.lifecycle_state + " · spec v" + service.spec_version;
      copy.append(title, meta);
      const actions = document.createElement("div");
      actions.className = "nr-native-actions";
      const historyButton = document.createElement("button");
      historyButton.type = "button";
      historyButton.className = "nr-button nr-secondary";
      historyButton.dataset.nativeDeploymentsService = service.id;
      historyButton.textContent = "Deployments";
      const action = document.createElement("button");
      action.type = "button";
      action.className = "nr-button nr-secondary";
      action.dataset.nativeDeployService = service.id;
      action.textContent = "Queue deployment";
      actions.append(historyButton, action);
      const history = document.createElement("div");
      history.className = "nr-native-deployment-history";
      history.hidden = true;
      history.dataset.nativeHistoryFor = service.id;
      row.append(copy, actions);
      target.append(row, history);
    }
  }

  async function refreshNative() {
    if (!token) throw new Error("Banza winjire muri Nkwasibwe IRHCF kugira ngo ukoreshe native control plane.");
    nativeMessage("Loading native control plane…");
    const results = await Promise.all([
      nativeApi("/capabilities"),
      nativeApi("/providers/readiness"),
      nativeApi("/builds/monitor"),
      nativeApi("/releases/monitor"),
      nativeApi("/service-types"),
      nativeApi("/projects"),
      nativeApi("/quota")
    ]);
    const capabilities = results[0];
    const readiness = results[1];
    const monitor = results[2];
    const releaseMonitor = results[3];
    const serviceTypes = results[4];
    const projects = results[5];
    const quota = results[6];
    nativeCapabilities = capabilities.capabilities || [];
    nativeProjects = projects.projects || [];
    $("nativeImplementedCount").textContent = String(capabilities.counts?.implemented || 0);
    $("nativePlannedCount").textContent = String(capabilities.counts?.planned || 0);
    $("nativeQueueCount").textContent = String(monitor.monitor?.lastResult?.queueCount ?? "—");
    $("nativeReleaseQueueCount").textContent = String(releaseMonitor.queue?.count ?? "—");
    const quotaTarget = $("nativeQuotaList");
    quotaTarget.replaceChildren();
    const quotaUsage = quota.usage || {};
    const quotaLimits = quota.quotas || {};
    const quotaRemaining = quota.remaining || {};
    const formatMiB = value => Number(value) >= 1024 ? (Number(value) / 1024).toFixed(1) + " GiB" : String(value) + " MiB";
    const quotaItems = [
      ["Services", quotaUsage.services, quotaLimits.maxServices, quotaRemaining.services],
      ["Instances", quotaUsage.instances, quotaLimits.maxInstances, quotaRemaining.instances],
      ["CPU cores", quotaUsage.cpuCores, quotaLimits.maxCpuCores, quotaRemaining.cpuCores],
      ["Memory", formatMiB(quotaUsage.memoryMiB ?? 0), formatMiB(quotaLimits.maxMemoryMiB ?? 0), formatMiB(quotaRemaining.memoryMiB ?? 0)],
      ["Persistent disk", formatMiB(quotaUsage.diskMiB ?? 0), formatMiB(quotaLimits.maxDiskMiB ?? 0), formatMiB(quotaRemaining.diskMiB ?? 0)]
    ];
    for (const [label, used, limit, remaining] of quotaItems) {
      const row = document.createElement("div");
      row.className = "nr-native-quota-row";
      const name = document.createElement("span");
      name.textContent = label;
      const values = document.createElement("strong");
      values.textContent = String(used ?? 0) + " / " + String(limit ?? "—") + " · " + String(remaining ?? "—") + " remaining";
      row.append(name, values);
      quotaTarget.append(row);
    }
    $("nativeExecutionBadge").textContent = readiness.readiness?.executionEnabled === true ? "ENABLED" : "DISABLED";
    $("nativeExecutionBadge").dataset.state = readiness.readiness?.executionEnabled === true ? "enabled" : "disabled";
    const readinessTarget = $("nativeReadinessList");
    readinessTarget.replaceChildren();
    const readinessItems = [
      ["Builder provider", readiness.readiness?.buildReady],
      ["Builder isolation verifier", readiness.readiness?.builderIsolationVerifierConfigured],
      ["Runtime provider", readiness.readiness?.runtimeReady],
      ["Database provider", readiness.readiness?.databaseReady],
      ["Storage provider", readiness.readiness?.storageReady],
      ["Ingress provider", readiness.readiness?.ingressReady],
      ["Observability provider", readiness.readiness?.observabilityReady],
      ["Build provenance key", monitor.provenanceVerifierConfigured],
      ["Build execution", readiness.readiness?.executionEnabled],
      ["Release execution", releaseMonitor.executionEnabled === true]
    ];
    for (const [label, value] of readinessItems) {
      const row = document.createElement("div");
      const name = document.createElement("span");
      name.textContent = label;
      const state = document.createElement("b");
      state.textContent = /execution/i.test(label) ? (value === true ? "Enabled" : "Disabled by safety gate") : (value === true ? "Ready" : "Not configured");
      row.append(name, state);
      readinessTarget.append(row);
    }
    $("nativeWorkerSummary").textContent = "Monitor: " + (monitor.monitor?.active ? "active" : "inactive") + " · Worker: " + (monitor.worker?.active ? "active" : "inactive") + " · Execution: disabled";
    const workerTarget = $("nativeWorkerDetails");
    workerTarget.replaceChildren();
    const workerValues = [
      ["Queue depth", monitor.monitor?.lastResult?.queueCount ?? "Not observed"],
      ["Build provider ready", monitor.monitor?.lastResult?.buildProviderReady === true ? "Yes" : "No"],
      ["Last poll", monitor.monitor?.lastPollAt || "Not yet polled"],
      ["Last worker error", monitor.worker?.lastError || "None"],
      ["Release queue monitor", releaseMonitor.monitor?.active === true ? "Active" : "Inactive"],
      ["Release queue error", releaseMonitor.monitor?.lastError || "None"]
    ];
    for (const [label, value] of workerValues) {
      const row = document.createElement("div");
      row.className = "nr-resource-row";
      const name = document.createElement("span");
      name.textContent = label;
      const state = document.createElement("strong");
      state.textContent = String(value);
      row.append(name, state);
      workerTarget.append(row);
    }
    fillNativeSelect($("nativeServiceType"), serviceTypes.serviceTypes || [], x => x, x => x, "No service types");
    fillNativeSelect($("nativeServiceRuntime"), serviceTypes.runtimes || [], x => x, x => x, "No runtimes");
    if ((serviceTypes.runtimes || []).includes("node")) $("nativeServiceRuntime").value = "node";
    renderNativeProjects();
    renderNativeCapabilities();
    const selectedProject = $("nativeEnvironmentProject").value;
    if (selectedProject) await loadNativeEnvironments(selectedProject);
    nativeMessage("Native control plane refreshed. " + nativeCapabilities.length + " capabilities loaded; execution remains disabled.");
  }

  document.querySelectorAll("[data-tab]").forEach(button => button.addEventListener("click", () => {
    document.querySelectorAll("[data-tab]").forEach(item => item.classList.toggle("active", item === button));
    document.querySelectorAll("[data-panel]").forEach(panel => { panel.hidden = panel.dataset.panel !== button.dataset.tab; });
    if (button.dataset.tab === "native") refreshNative().catch(error => nativeMessage(error.message, true));
  }));
  $("nativeRefreshButton").addEventListener("click", () => refreshNative().catch(error => nativeMessage(error.message, true)));
  $("nativeCapabilityFilter").addEventListener("change", renderNativeCapabilities);
  $("nativeServiceType").addEventListener("change", () => {
    const runtime = $("nativeServiceRuntime");
    if ($("nativeServiceType").value === "static") runtime.value = "static";
    else if (runtime.value === "static" && Array.from(runtime.options).some(option => option.value === "node")) runtime.value = "node";
  });
  $("nativeProjectName").addEventListener("input", () => {
    const slug = $("nativeProjectSlug");
    if (!slug.dataset.edited) slug.value = $("nativeProjectName").value.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 63);
  });
  $("nativeProjectSlug").addEventListener("input", () => { $("nativeProjectSlug").dataset.edited = "true"; });
  $("nativeEnvironmentProject").addEventListener("change", event => loadNativeEnvironments(event.target.value).catch(error => nativeMessage(error.message, true)));
  $("nativeServiceEnvironment").addEventListener("change", event => loadNativeServices(event.target.value).catch(error => nativeMessage(error.message, true)));
  $("nativeProjectForm").addEventListener("submit", async event => {
    event.preventDefault();
    const button = event.currentTarget.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      await nativeApi("/projects", { method: "POST", body: JSON.stringify({ name: $("nativeProjectName").value.trim(), slug: $("nativeProjectSlug").value.trim() }) });
      event.currentTarget.reset();
      $("nativeProjectSlug").dataset.edited = "";
      await refreshNative();
      nativeMessage("Native project created. No compute or paid resource was provisioned.");
    } catch (error) { nativeMessage(error.message, true); }
    finally { button.disabled = false; }
  });
  $("nativeEnvironmentForm").addEventListener("submit", async event => {
    event.preventDefault();
    const projectId = $("nativeEnvironmentProject").value;
    if (!projectId) return;
    const button = event.currentTarget.querySelector("button[type=submit]");
    button.disabled = true;
    try {
      await nativeApi("/projects/" + encodeURIComponent(projectId) + "/environments", {
        method: "POST", body: JSON.stringify({ name: $("nativeEnvironmentName").value })
      });
      await loadNativeEnvironments(projectId);
      nativeMessage("Environment created. This is metadata only; no infrastructure was provisioned.");
    } catch (error) { nativeMessage(error.message, true); }
    finally { button.disabled = nativeProjects.length === 0; }
  });
  $("nativeServiceForm").addEventListener("submit", async event => {
    event.preventDefault();
    const environmentId = $("nativeServiceEnvironment").value;
    if (!environmentId) return;
    const button = event.currentTarget.querySelector("button[type=submit]");
    button.disabled = true;
    const spec = {
      name: $("nativeServiceName").value.trim(),
      type: $("nativeServiceType").value,
      runtime: $("nativeServiceRuntime").value
    };
    for (const [field, id] of [["repo", "nativeServiceRepo"], ["branch", "nativeServiceBranch"], ["schedule", "nativeServiceSchedule"], ["healthCheckPath", "nativeServiceHealthCheck"], ["publishDir", "nativeServicePublishDir"], ["buildCommand", "nativeServiceBuildCommand"], ["startCommand", "nativeServiceStartCommand"]]) {
      const value = $(id).value.trim();
      if (value) spec[field] = value;
    }
    try {
      const result = await nativeApi("/environments/" + encodeURIComponent(environmentId) + "/services", {
        method: "POST", body: JSON.stringify({ spec })
      });
      event.currentTarget.reset();
      if (Array.from($("nativeServiceRuntime").options).some(option => option.value === "node")) $("nativeServiceRuntime").value = "node";
      await loadNativeServices(environmentId);
      nativeMessage("Service specification saved (v" + result.service.spec_version + "). No source checkout or runtime was started.");
    } catch (error) { nativeMessage(error.message, true); }
    finally { button.disabled = !nativeEnvironments.length; }
  });
  $("nativeServicesList").addEventListener("click", async event => {
    const historyButton = event.target.closest("[data-native-deployments-service]");
    if (historyButton) {
      const serviceId = historyButton.dataset.nativeDeploymentsService;
      const history = $("nativeServicesList").querySelector('[data-native-history-for="' + serviceId + '"]');
      if (!history) return;
      history.hidden = !history.hidden;
      if (!history.hidden) {
        history.textContent = "Loading deployment history…";
        try {
          const data = await nativeApi("/services/" + encodeURIComponent(serviceId) + "/deployments");
          history.replaceChildren();
          const deployments = data.deployments || [];
          if (!deployments.length) {
            const empty = document.createElement("p");
            empty.className = "nr-empty";
            empty.textContent = "No deployment requests for this service.";
            history.append(empty);
          }
          for (const deployment of deployments) {
            const item = document.createElement("div");
            item.className = "nr-resource-row";
            const label = document.createElement("span");
            label.textContent = "Revision " + deployment.revision + " · " + deployment.status + " · " + (deployment.source_revision || "source not pinned");
            const state = document.createElement("strong");
            state.textContent = deployment.artifact_digest || deployment.error_code || deployment.id;
            item.append(label, state);
            history.append(item);
          }
        } catch (error) { history.textContent = error.message; }
      }
      return;
    }
    const button = event.target.closest("[data-native-deploy-service]");
    if (!button) return;
    const serviceId = button.dataset.nativeDeployService;
    button.disabled = true;
    try {
      const idempotencyKey = "n-rp-ui-" + (window.crypto && typeof window.crypto.randomUUID === "function" ? window.crypto.randomUUID() : Date.now() + "-" + Math.random().toString(16).slice(2));
      const result = await nativeApi("/services/" + encodeURIComponent(serviceId) + "/deployments", {
        method: "POST",
        headers: { "Idempotency-Key": idempotencyKey },
        body: JSON.stringify({})
      });
      nativeMessage("Deployment request " + result.deployment.id + " queued. Build and runtime execution remain disabled; no paid resource was started.");
      await refreshNative();
    } catch (error) { nativeMessage(error.message, true); }
    finally { button.disabled = false; }
  });
  $("connectForm").addEventListener("submit", async event => {
    event.preventDefault();
    const input = $("renderApiKey");
    const apiKey = input.value.trim();
    if (!token) return showError(new Error("Sign in to Nkwasibwe IRHCF first."));
    if (!apiKey) return;
    const button = $("connectForm").querySelector("button[type=submit]");
    button.disabled = true;
    button.textContent = "Verifying…";
    try {
      const result = await api("/workspaces", { method: "POST", body: JSON.stringify({ apiKey }) });
      const select = $("renderWorkspaceSelect");
      select.replaceChildren();
      for (const workspace of result.workspaces || []) {
        const option = document.createElement("option");
        option.value = workspace.id;
        option.textContent = workspace.name + " · " + workspace.id;
        select.append(option);
      }
      select.disabled = select.options.length === 0;
      $("saveRenderConnectionButton").disabled = select.options.length === 0;
      $("connectionMessage").textContent = select.options.length
        ? "API key verified. Choose the exact workspace to connect; the key has not been saved yet."
        : "This API key did not return an accessible Render workspace.";
    } catch (error) { showError(error); }
    finally { button.disabled = false; button.textContent = "Verify key"; }
  });
  $("saveRenderConnectionButton").addEventListener("click", async () => {
    const apiKey = $("renderApiKey").value.trim();
    const workspaceId = $("renderWorkspaceSelect").value;
    if (!apiKey || !workspaceId) return;
    const button = $("saveRenderConnectionButton");
    button.disabled = true;
    button.textContent = "Connecting…";
    try {
      const result = await api("/connect", { method: "POST", body: JSON.stringify({ apiKey, workspaceId }) });
      $("renderApiKey").value = "";
      $("renderWorkspaceSelect").replaceChildren();
      $("renderWorkspaceSelect").disabled = true;
      $("workspaceInfo").hidden = false;
      $("workspaceInfo").textContent = "Connected workspace: " + result.workspace.name + " (" + result.workspace.id + ")";
      $("connectForm").hidden = true;
      $("disconnectButton").hidden = false;
      $("connectionMessage").textContent = "Render API key verified and stored encrypted. Key is not returned to this browser.";
      await refreshInventory();
    } catch (error) { showError(error); }
    finally { button.disabled = false; button.textContent = "Connect selected workspace"; }
  });
  $("refreshButton").addEventListener("click", async () => {
    try { await refreshStatus(); } catch (error) { showError(error); }
  });
  $("loadObservabilityStreamsButton").addEventListener("click", async () => {
    const id = $("runtimeServiceSelect").value;
    if (!id) return;
    $("observabilityStreamsOutput").textContent = "Loading workspace metrics/log stream and service override settings; tokens and endpoint paths are hidden…";
    try {
      const data = await api("/observability/streams?resourceId=" + encodeURIComponent(id));
      $("observabilityStreamsOutput").textContent = JSON.stringify(data.streams || {}, null, 2);
    } catch (error) { $("observabilityStreamsOutput").textContent = error.message; }
  });
  $("loadRuntimeDetailsButton").addEventListener("click", async () => {
    const id = $("runtimeServiceSelect").value;
    if (!id) return;
    $("runtimeDetailsOutput").textContent = "Loading runtime instances, outbound IPs and one-off job summaries…";
    try {
      const data = await api("/service/" + encodeURIComponent(id) + "/runtime-details");
      $("runtimeDetailsOutput").textContent = JSON.stringify(data.runtime || {}, null, 2);
    } catch (error) { $("runtimeDetailsOutput").textContent = error.message; }
  });
  $("loadBuildConfigButton").addEventListener("click", async () => {
    const id = $("buildSourceSelect").value;
    if (!id) return;
    $("buildConfigOutput").textContent = "Loading build source settings; environment values and secret file contents remain hidden…";
    try {
      const data = await api("/build-source/" + encodeURIComponent(id) + "/configuration");
      $("buildConfigOutput").textContent = JSON.stringify(data.buildSource || {}, null, 2);
    } catch (error) { $("buildConfigOutput").textContent = error.message; }
  });
  $("loadBuildHistoryButton").addEventListener("click", async () => {
    const id = $("buildSourceSelect").value;
    if (!id) return;
    $("buildHistoryOutput").textContent = "Loading recent shared build history…";
    try {
      const data = await api("/build-source/" + encodeURIComponent(id) + "/builds");
      $("buildHistoryOutput").textContent = JSON.stringify(data.builds || [], null, 2);
    } catch (error) { $("buildHistoryOutput").textContent = error.message; }
  });
  $("loadDeploysButton").addEventListener("click", async () => {
    const id = $("actionServiceSelect").value;
    if (!id || !id.startsWith("srv-")) return;
    $("operationsOutput").textContent = "Loading deploy history…";
    try {
      const data = await api("/service/" + encodeURIComponent(id) + "/deploys");
      const deploys = data.deploys || [];
      const rollback = $("rollbackDeploySelect");
      rollback.replaceChildren();
      for (const deploy of deploys) {
        if (!deploy?.id || !["deactivated"].includes(String(deploy.status || ""))) continue;
        const option = document.createElement("option");
        option.value = deploy.id;
        option.textContent = (deploy.status || "unknown") + " · " + deploy.id + (deploy.createdAt ? " · " + new Date(deploy.createdAt).toLocaleString() : "");
        rollback.append(option);
      }
      rollback.disabled = rollback.options.length === 0;
      $("operationsOutput").textContent = JSON.stringify(deploys, null, 2);
      updateActionConfirmation();
    } catch (error) { $("operationsOutput").textContent = error.message; }
  });
  $("loadObservabilityButton").addEventListener("click", async () => {
    const id = $("resourceSelect").value;
    if (!id) return;
    $("operationsOutput").textContent = "Loading metrics and logs…";
    try {
      const data = await api("/observability?resourceId=" + encodeURIComponent(id));
      $("operationsOutput").textContent = JSON.stringify(data, null, 2);
    } catch (error) { $("operationsOutput").textContent = error.message; }
  });
  $("validateBlueprintButton").addEventListener("click", async () => {
    const yaml = $("blueprintYaml").value;
    if (!yaml.trim()) {
      $("blueprintValidationOutput").textContent = "Paste render.yaml content before validating.";
      return;
    }
    const button = $("validateBlueprintButton");
    button.disabled = true;
    button.textContent = "Validating…";
    $("blueprintValidationOutput").textContent = "Sending YAML to Render's validation endpoint. No resources will be created or changed.";
    try {
      const result = await api("/blueprints/validate", { method: "POST", body: JSON.stringify({ yaml }) });
      $("blueprintValidationOutput").textContent = JSON.stringify(result.validation || {}, null, 2);
    } catch (error) {
      $("blueprintValidationOutput").textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = "Validate Blueprint only";
    }
  });
  $("loadSandboxResourcesButton").addEventListener("click", async () => {
    const id = $("sandboxGroupSelect").value;
    if (!id) return;
    $("sandboxResourcesOutput").textContent = "Loading sandbox builds, snapshots and credential metadata; no sandbox actions will run…";
    try {
      const data = await api("/sandbox-group/" + encodeURIComponent(id) + "/resources");
      $("sandboxResourcesOutput").textContent = JSON.stringify(data.resources || {}, null, 2);
    } catch (error) { $("sandboxResourcesOutput").textContent = error.message; }
  });
  $("loadAutomationRunsButton").addEventListener("click", async () => {
    $("automationOutput").textContent = "Loading workflow tasks, flows and recent runs…";
    try {
      const data = await api("/automation/runs");
      $("automationOutput").textContent = JSON.stringify(data.automation || {}, null, 2);
    } catch (error) { $("automationOutput").textContent = error.message; }
  });
  function updateEnvGroupConfirmation() {
    const groupId = $("envGroupSelect").value;
    const key = $("envGroupVarKey").value.trim();
    const phrase = groupId && key ? "CONFIRM UPDATE ENV GROUP " + groupId + " " + key : "";
    $("envGroupConfirmationHint").textContent = phrase
      ? "To proceed, type exactly: " + phrase + ". Linked services may need a separate deploy to receive changes."
      : "Choose an environment group and enter the variable key.";
    $("updateEnvGroupVarButton").disabled = !groupId || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key);
  }
  $("envGroupSelect").addEventListener("change", updateEnvGroupConfirmation);
  $("envGroupVarKey").addEventListener("input", updateEnvGroupConfirmation);
  $("updateEnvGroupVarButton").addEventListener("click", async () => {
    const groupId = $("envGroupSelect").value;
    const key = $("envGroupVarKey").value.trim();
    const value = $("envGroupVarValue").value;
    const confirmation = $("envGroupConfirmation").value.trim();
    const expected = "CONFIRM UPDATE ENV GROUP " + groupId + " " + key;
    if (!groupId || !key || confirmation !== expected) {
      $("dataOutput").textContent = "Environment group update confirmation does not match. No change was sent.";
      return;
    }
    if (!window.confirm("Update this environment-group variable? Linked services may require a separate deploy. The value will not be stored by IRHCF.")) return;
    const button = $("updateEnvGroupVarButton");
    button.disabled = true;
    button.textContent = "Updating…";
    try {
      const result = await api("/env-group/" + encodeURIComponent(groupId) + "/env-vars/" + encodeURIComponent(key), {
        method: "PUT", body: JSON.stringify({ value, confirmation })
      });
      $("dataOutput").textContent = JSON.stringify(result, null, 2);
      $("envGroupVarValue").value = "";
      $("envGroupConfirmation").value = "";
    } catch (error) { $("dataOutput").textContent = error.message; }
    finally { button.disabled = false; button.textContent = "Update environment-group variable"; }
  });
  $("loadEnvGroupConfigButton").addEventListener("click", async () => {
    const id = $("envGroupSelect").value;
    if (!id) return;
    $("dataOutput").textContent = "Loading environment group names and linked services; values remain hidden…";
    try {
      const data = await api("/env-group/" + encodeURIComponent(id) + "/configuration");
      $("dataOutput").textContent = JSON.stringify(data, null, 2);
    } catch (error) { $("dataOutput").textContent = error.message; }
  });
  $("loadPostgresBackupsButton").addEventListener("click", async () => {
    const id = $("postgresSelect").value;
    if (!id) return;
    $("dataOutput").textContent = "Loading backup and recovery metadata…";
    try {
      const data = await api("/postgres/" + encodeURIComponent(id) + "/backups");
      $("dataOutput").textContent = JSON.stringify(data, null, 2);
    } catch (error) { $("dataOutput").textContent = error.message; }
  });
  $("loadPostgresDiagnosticsButton").addEventListener("click", async () => {
    const id = $("postgresSelect").value;
    if (!id) return;
    $("postgresDiagnosticsOutput").textContent = "Loading Postgres performance diagnostics. SQL statements and client IP addresses are excluded…";
    try {
      const data = await api("/postgres/" + encodeURIComponent(id) + "/diagnostics");
      $("postgresDiagnosticsOutput").textContent = JSON.stringify(data.diagnostics || {}, null, 2);
    } catch (error) { $("postgresDiagnosticsOutput").textContent = error.message; }
  });
  $("loadDiskSnapshotsButton").addEventListener("click", async () => {
    const id = $("diskSelect").value;
    if (!id) return;
    $("dataOutput").textContent = "Loading disk snapshots…";
    try {
      const data = await api("/disk/" + encodeURIComponent(id) + "/snapshots");
      $("dataOutput").textContent = JSON.stringify(data, null, 2);
    } catch (error) { $("dataOutput").textContent = error.message; }
  });
  $("customDomainName").addEventListener("input", updateDomainConfirmation);
  $("actionServiceSelect").addEventListener("change", updateDomainConfirmation);
  $("envVarKey").addEventListener("input", updateEnvConfirmation);
  $("actionServiceSelect").addEventListener("change", updateEnvConfirmation);
  $("addCustomDomainButton").addEventListener("click", async () => {
    const serviceId = $("actionServiceSelect").value;
    const domain = $("customDomainName").value.trim().toLowerCase().replace(/\.$/, "");
    const confirmation = $("domainConfirmation").value.trim();
    if (!serviceId || !domain) return;
    const expected = "CONFIRM ADD DOMAIN " + serviceId + " " + domain;
    if (confirmation !== expected) {
      $("operationsOutput").textContent = "Domain confirmation phrase does not match. No change was sent.";
      return;
    }
    const button = $("addCustomDomainButton");
    button.disabled = true;
    button.textContent = "Adding domain…";
    try {
      const result = await api("/service/" + encodeURIComponent(serviceId) + "/domains", {
        method: "POST", body: JSON.stringify({ domain, confirmation })
      });
      $("operationsOutput").textContent = JSON.stringify(result, null, 2);
      $("customDomainName").value = "";
      $("domainConfirmation").value = "";
      updateDomainConfirmation();
    } catch (error) {
      $("operationsOutput").textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = "Add custom domain";
    }
  });
  $("updateEnvVarButton").addEventListener("click", async () => {
    const serviceId = $("actionServiceSelect").value;
    const key = $("envVarKey").value.trim();
    const value = $("envVarValue").value;
    const confirmation = $("envConfirmation").value.trim();
    const expected = "CONFIRM UPDATE ENV " + serviceId + " " + key;
    if (!serviceId || !key || confirmation !== expected) {
      $("operationsOutput").textContent = "Environment update confirmation does not match. No change was sent.";
      return;
    }
    if (!window.confirm("Update this environment variable? Render may trigger a deploy or restart. The new value will not be saved by IRHCF.")) return;
    const button = $("updateEnvVarButton");
    button.disabled = true;
    button.textContent = "Updating…";
    try {
      const result = await api("/service/" + encodeURIComponent(serviceId) + "/env-vars/" + encodeURIComponent(key), {
        method: "PUT", body: JSON.stringify({ value, confirmation })
      });
      $("operationsOutput").textContent = JSON.stringify(result, null, 2);
      $("envVarValue").value = "";
      $("envConfirmation").value = "";
      updateEnvConfirmation();
    } catch (error) {
      $("operationsOutput").textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = "Update environment variable";
    }
  });
  ["headerRulePath", "headerRuleName", "headerRuleValue", "headerRuleConfirmation", "routeRuleSource", "routeRuleDestination", "routeRuleConfirmation", "routeRuleType", "routingServiceSelect"].forEach(id => {
    $(id).addEventListener(id.endsWith("Confirmation") || id === "headerRuleValue" || id === "headerRulePath" || id === "headerRuleName" || id === "routeRuleSource" || id === "routeRuleDestination" ? "input" : "change", updateRoutingConfirmation);
  });
  $("addHeaderRuleButton").addEventListener("click", async () => {
    const serviceId = $("routingServiceSelect").value;
    const confirmation = $("headerRuleConfirmation").value.trim();
    const path = $("headerRulePath").value.trim();
    const name = $("headerRuleName").value.trim();
    const value = $("headerRuleValue").value;
    if (!serviceId || !confirmation) return;
    const button = $("addHeaderRuleButton");
    button.disabled = true;
    try {
      const result = await api("/service/" + encodeURIComponent(serviceId) + "/headers", {
        method: "POST", body: JSON.stringify({ path, name, value, confirmation })
      });
      $("operationsOutput").textContent = JSON.stringify(result.header || {}, null, 2) + "\nHeader value was not returned.";
      $("headerRuleValue").value = "";
      $("headerRuleConfirmation").value = "";
      await refreshInventory();
    } catch (error) { $("operationsOutput").textContent = error.message; }
    finally { updateRoutingConfirmation(); }
  });
  $("addRouteRuleButton").addEventListener("click", async () => {
    const serviceId = $("routingServiceSelect").value;
    const confirmation = $("routeRuleConfirmation").value.trim();
    const type = $("routeRuleType").value;
    const source = $("routeRuleSource").value.trim();
    const destination = $("routeRuleDestination").value.trim();
    if (!serviceId || !confirmation) return;
    const button = $("addRouteRuleButton");
    button.disabled = true;
    try {
      const result = await api("/service/" + encodeURIComponent(serviceId) + "/routes", {
        method: "POST", body: JSON.stringify({ type, source, destination, confirmation })
      });
      $("operationsOutput").textContent = JSON.stringify(result.route || {}, null, 2);
      $("routeRuleConfirmation").value = "";
      await refreshInventory();
    } catch (error) { $("operationsOutput").textContent = error.message; }
    finally { updateRoutingConfirmation(); }
  });
  $("loadRoutingConfigButton").addEventListener("click", async () => {
    const id = $("actionServiceSelect").value;
    if (!id) return;
    $("operationsOutput").textContent = "Loading response headers and redirect/rewrite rules…";
    try {
      const data = await api("/service/" + encodeURIComponent(id) + "/routing");
      $("operationsOutput").textContent = JSON.stringify(data, null, 2);
    } catch (error) { $("operationsOutput").textContent = error.message; }
  });
  $("loadConfigurationButton").addEventListener("click", async () => {
    const id = $("actionServiceSelect").value;
    if (!id) return;
    $("operationsOutput").textContent = "Loading configuration names only; secret values will not be displayed…";
    try {
      const data = await api("/service/" + encodeURIComponent(id) + "/configuration");
      $("operationsOutput").textContent = JSON.stringify(data, null, 2);
    } catch (error) { $("operationsOutput").textContent = error.message; }
  });
  $("loadEventsButton").addEventListener("click", async () => {
    const id = $("actionServiceSelect").value;
    if (!id) return;
    $("operationsOutput").textContent = "Loading service events…";
    try {
      const data = await api("/service/" + encodeURIComponent(id) + "/events");
      $("operationsOutput").textContent = JSON.stringify(data.events || [], null, 2);
    } catch (error) { $("operationsOutput").textContent = error.message; }
  });
  function updateVerifyDomainConfirmation() {
    const serviceId = $("actionServiceSelect").value;
    const domainRef = $("verifyDomainRef").value.trim();
    const phrase = serviceId && domainRef ? "CONFIRM VERIFY DOMAIN " + serviceId + " " + domainRef : "";
    $("verifyDomainHint").textContent = phrase ? "To proceed, type exactly: " + phrase : "Choose a service and enter a custom-domain ID or name.";
    $("verifyCustomDomainButton").disabled = !serviceId || !domainRef;
  }
  $("verifyDomainRef").addEventListener("input", updateVerifyDomainConfirmation);
  $("actionServiceSelect").addEventListener("change", updateVerifyDomainConfirmation);
  $("verifyCustomDomainButton").addEventListener("click", async () => {
    const serviceId = $("actionServiceSelect").value;
    const domainRef = $("verifyDomainRef").value.trim();
    const confirmation = $("verifyDomainConfirmation").value.trim();
    const expected = "CONFIRM VERIFY DOMAIN " + serviceId + " " + domainRef;
    if (!serviceId || !domainRef || confirmation !== expected) {
      $("operationsOutput").textContent = "DNS verification confirmation does not match. No request was sent.";
      return;
    }
    const button = $("verifyCustomDomainButton");
    button.disabled = true;
    button.textContent = "Verifying DNS…";
    try {
      const result = await api("/service/" + encodeURIComponent(serviceId) + "/domains/" + encodeURIComponent(domainRef) + "/verify", {
        method: "POST", body: JSON.stringify({ confirmation })
      });
      $("operationsOutput").textContent = JSON.stringify(result, null, 2);
      $("verifyDomainConfirmation").value = "";
    } catch (error) { $("operationsOutput").textContent = error.message; }
    finally { button.disabled = false; button.textContent = "Trigger DNS verification"; }
  });
  $("loadDomainsButton").addEventListener("click", async () => {
    const id = $("actionServiceSelect").value;
    if (!id) return;
    $("operationsOutput").textContent = "Loading custom domains…";
    try {
      const data = await api("/service/" + encodeURIComponent(id) + "/domains");
      $("operationsOutput").textContent = JSON.stringify(data.domains || [], null, 2);
    } catch (error) { $("operationsOutput").textContent = error.message; }
  });
  ["workspaceNotificationConfirmation", "serviceNotificationConfirmation"].forEach(id => $(id).addEventListener("input", updateNotificationHints));
  $("notificationServiceSelect").addEventListener("change", syncServiceNotificationInputs);
  $("updateWorkspaceNotificationsButton").addEventListener("click", async () => {
    const confirmation = $("workspaceNotificationConfirmation").value.trim();
    const expected = "CONFIRM WORKSPACE NOTIFICATIONS " + connectedWorkspaceId;
    if (!connectedWorkspaceId || confirmation !== expected) return;
    const button = $("updateWorkspaceNotificationsButton");
    button.disabled = true;
    try {
      const result = await api("/notifications/workspace", {
        method: "POST",
        body: JSON.stringify({
          emailEnabled: $("workspaceEmailEnabled").value === "true",
          previewNotificationsEnabled: $("workspacePreviewEnabled").value === "true",
          notificationsToSend: $("workspaceNotificationsToSend").value,
          confirmation
        })
      });
      $("renderAuditOutput").textContent = JSON.stringify(result.settings || {}, null, 2);
      $("workspaceNotificationConfirmation").value = "";
      await refreshInventory();
    } catch (error) { $("renderAuditOutput").textContent = error.message; }
    finally { updateNotificationHints(); }
  });
  $("updateServiceNotificationsButton").addEventListener("click", async () => {
    const serviceId = $("notificationServiceSelect").value;
    const confirmation = $("serviceNotificationConfirmation").value.trim();
    const expected = "CONFIRM SERVICE NOTIFICATIONS " + serviceId;
    if (!serviceId || confirmation !== expected) return;
    const button = $("updateServiceNotificationsButton");
    button.disabled = true;
    try {
      const result = await api("/notifications/service/" + encodeURIComponent(serviceId), {
        method: "POST",
        body: JSON.stringify({
          previewNotificationsEnabled: $("servicePreviewNotifications").value,
          notificationsToSend: $("serviceNotificationsToSend").value,
          confirmation
        })
      });
      $("renderAuditOutput").textContent = JSON.stringify(result.settings || {}, null, 2);
      $("serviceNotificationConfirmation").value = "";
      await refreshInventory();
    } catch (error) { $("renderAuditOutput").textContent = error.message; }
    finally { updateNotificationHints(); }
  });
  $("loadWebhookEventsButton").addEventListener("click", async () => {
    const id = $("webhookSelect").value;
    if (!id) return;
    $("webhookEventsOutput").textContent = "Loading webhook delivery events; response bodies and error details are omitted…";
    try {
      const data = await api("/webhook/" + encodeURIComponent(id) + "/events");
      $("webhookEventsOutput").textContent = JSON.stringify(data.events || [], null, 2);
    } catch (error) { $("webhookEventsOutput").textContent = error.message; }
  });
  $("loadRenderAuditButton").addEventListener("click", async () => {
    $("renderAuditOutput").textContent = "Loading Render workspace audit logs…";
    try {
      const data = await api("/render-audit");
      $("renderAuditOutput").textContent = JSON.stringify(data.logs || [], null, 2);
    } catch (error) { $("renderAuditOutput").textContent = error.message; }
  });
  $("loadActionAuditButton").addEventListener("click", async () => {
    $("operationsOutput").textContent = "Loading owner action audit…";
    try {
      const data = await api("/audit");
      $("operationsOutput").textContent = JSON.stringify(data.audit || [], null, 2);
    } catch (error) { $("operationsOutput").textContent = error.message; }
  });
  $("actionServiceSelect").addEventListener("change", () => { $("rollbackDeploySelect").replaceChildren(); $("rollbackDeploySelect").disabled = true; updateActionConfirmation(); });
  $("serviceActionSelect").addEventListener("change", updateActionConfirmation);
  $("rollbackDeploySelect").addEventListener("change", updateActionConfirmation);
  $("executeServiceActionButton").addEventListener("click", async () => {
    const serviceId = $("actionServiceSelect").value;
    const action = $("serviceActionSelect").value;
    const confirmation = $("actionConfirmation").value.trim();
    if (!serviceId || !action) return;
    const deployId = action === "rollback" ? $("rollbackDeploySelect").value : "";
    const expected = "CONFIRM " + action.toUpperCase() + " " + serviceId + (action === "rollback" ? " " + deployId : "");
    if (confirmation !== expected) {
      $("operationsOutput").textContent = "Confirmation phrase does not match. No action was sent.";
      return;
    }
    if (action === "suspend" && !window.confirm("Suspend this service? It will stop serving traffic until resumed.")) return;
    const button = $("executeServiceActionButton");
    button.disabled = true;
    button.textContent = "Sending request…";
    $("operationsOutput").textContent = "Checking service ownership and sending confirmed action…";
    try {
      const result = await api("/service/" + encodeURIComponent(serviceId) + "/actions", {
        method: "POST",
        body: JSON.stringify({ action, confirmation, ...(deployId ? { deployId } : {}) })
      });
      $("operationsOutput").textContent = JSON.stringify(result, null, 2);
      $("actionConfirmation").value = "";
      await refreshInventory();
    } catch (error) {
      $("operationsOutput").textContent = error.message;
    } finally {
      button.disabled = false;
      button.textContent = "Run confirmed action";
    }
  });
  $("disconnectButton").addEventListener("click", async () => {
    if (!window.confirm("Disconnect Render from N rendering power? This removes the encrypted API key from IRHCF; it does not delete Render resources.")) return;
    try {
      await api("/connect", { method: "DELETE" });
      connected = false;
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
    if (!inventory) return;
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
      blueprint: "IRHCF infrastructure-as-code compiler",
      blueprints: "IRHCF infrastructure-as-code compiler",
      disks: "IRHCF persistent storage adapter",
      buildSources: "IRHCF shared build and source pipeline",
      dedicatedIPs: "IRHCF egress IP and network policy layer",
      webhooks: "IRHCF event delivery and webhook gateway",
      registryCredentials: "IRHCF secret vault and registry credential broker",
      notificationSettings: "IRHCF notification router",
      notificationOverrides: "IRHCF service notification policy",
      projects: "IRHCF project and environment manager",
      maintenance: "IRHCF maintenance scheduler",
      sandboxes: "IRHCF isolated sandbox runner (not yet provisioned)",
      sandboxGroups: "IRHCF isolated sandbox pool and admission controller (not yet provisioned)"
    };
    const rows = [];
    const blockers = new Set();
    for (const [kind, group] of Object.entries(resources)) {
      for (const item of (group?.items || [])) {
        const type = String(item.type || item.serviceType || kind).toLowerCase();
        const target = targetByType[type] || targetByType[kind] || "Manual architecture review required";
        const dependencies = [];
        for (const key of ["serviceId", "postgresId", "keyValueId", "diskId", "envGroupId", "environmentId", "projectId", "blueprintId", "buildSourceId"]) {
          if (item[key]) dependencies.push({ type: key, id: String(item[key]) });
        }
        for (const id of Array.isArray(item.envGroupIds) ? item.envGroupIds : []) dependencies.push({ type: "envGroupId", id: String(id) });
        for (const link of Array.isArray(item.serviceLinks) ? item.serviceLinks : []) {
          if (link?.id) dependencies.push({ type: "serviceId", id: String(link.id) });
        }
        const diskId = item.serviceDetails?.disk?.id || item.disk?.id;
        if (diskId) dependencies.push({ type: "diskId", id: String(diskId) });
        const buildSourceId = item.serviceDetails?.buildSourceId || item.buildSourceId;
        if (buildSourceId && !dependencies.some(dep => dep.type === "buildSourceId" && dep.id === String(buildSourceId))) {
          dependencies.push({ type: "buildSourceId", id: String(buildSourceId) });
        }
        const blockersForResource = [
          "native_target_not_provisioned",
          "zero_cost_capacity_not_verified",
          "functional_parity_not_tested"
        ];
        if (["postgres", "disk", "keyValue"].includes(kind) || ["postgres", "disk", "key_value"].includes(type)) {
          blockersForResource.push("data_export_import_and_integrity_test_not_completed");
        }
        if (item.envVars || item.secretFiles || item.envGroupIds) blockersForResource.push("secret_rotation_and_configuration_rebinding_required");
        rows.push({
          sourceType: kind,
          sourceId: item.id || null,
          sourceName: item.name || item.id || "Unnamed resource",
          sourcePlan: item.plan || item.serviceDetails?.plan || null,
          sourceRegion: item.region || item.serviceDetails?.region || null,
          sourceStatus: item.status || item.suspended || null,
          target,
          dependencies,
          status: "assessment_only",
          blockers: blockersForResource
        });
        for (const blocker of rows[rows.length - 1].blockers) blockers.add(blocker);
      }
    }
    const dependencyAnalysis = window.NRenderingPowerMigration.analyzeDependencies(rows);
    const { dependencyOrder, dependencyCycles, unresolvedDependencies, dependencyOrderComplete } = dependencyAnalysis;
    if (dependencyCycles.length) blockers.add("dependency_graph_has_cycles");
    if (unresolvedDependencies.length) blockers.add("unresolved_dependencies_require_review");
    const plan = {
      format: "irhcf-migration-plan",
      version: 1,
      generatedAt: new Date().toISOString(),
      source: inventory.workspace,
      status: "assessment_only_not_migrated",
      resourcesAnalyzed: rows.length,
      blockers: Array.from(blockers),
      dependencyOrder,
      dependencyCycles,
      unresolvedDependencies,
      dependencyOrderComplete: dependencyCycles.length === 0 && unresolvedDependencies.length === 0,
      resources: rows,
      safety: { secretsIncluded: false, liveDataMoved: false, sourceResourcesChanged: false, cutoverAllowed: false, ownerApprovalRequired: true }
    };
    $("migrationPlanOutput").textContent = JSON.stringify(plan, null, 2);
    $("migrationMessage").textContent = "Dependency analysis completed. This is a plan only; no resource or data has been moved.";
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
        build_sources: "IRHCF shared build and source pipeline",
        dedicated_ips: "IRHCF egress IP and network policy layer",
        webhooks: "IRHCF event delivery and webhook gateway",
        registry_credentials: "IRHCF secret vault and registry credential broker",
        notificationSettings: "IRHCF notification routing and preference service",
        notificationOverrides: "IRHCF service-level notification policy",
        envGroups: "IRHCF encrypted configuration vault and secret-file metadata",
        projects: "IRHCF project and environment manager",
        environments: "IRHCF environment namespace and promotion service",
        maintenance: "IRHCF maintenance scheduling service",
        blueprints: "IRHCF infrastructure-as-code compiler",
        workflow: "IRHCF durable workflow engine",
        workflows: "IRHCF durable workflow engine",
        disk: "IRHCF persistent block/object storage",
        disks: "IRHCF persistent block/object storage",
        sandboxes: "IRHCF isolated sandbox execution provider (pending zero-cost attestation)",
        sandboxGroups: "IRHCF sandbox group and concurrency manager"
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