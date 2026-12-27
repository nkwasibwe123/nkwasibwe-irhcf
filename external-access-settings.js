"use strict";

(() => {
  const refreshButton = document.getElementById("externalAccessRefreshButton");
  const list = document.getElementById("externalAccessGrantList");
  const status = document.getElementById("externalAccessStatus");
  if (!refreshButton || !list || !status) return;

  const apiBase = String(window.IRHCF_API_BASE_URL || "").replace(/\/$/, "");
  const endpoint = apiBase + "/api/external-access/grants";
  const token = () => {
    try { return localStorage.getItem("nkwasibwe_auth_token") || ""; }
    catch { return ""; }
  };
  const escapeHtml = value => String(value ?? "").replace(/[&<>"']/g, char => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[char]);
  const headers = () => {
    const value = token();
    return value ? { Authorization: "Bearer " + value } : {};
  };
  const dateLabel = value => {
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? "Unknown" : date.toLocaleString();
  };

  async function loadGrants() {
    if (!token()) {
      status.textContent = "Sign in first to view access grants for this account.";
      list.replaceChildren();
      return;
    }
    refreshButton.disabled = true;
    status.textContent = "Loading access grants…";
    try {
      const response = await fetch(endpoint, { headers: headers(), credentials: "same-origin" });
      const payload = await response.json().catch(() => ({}));
      if (!response.ok || payload.success !== true || !Array.isArray(payload.grants)) {
        throw new Error(payload.error || payload.code || "Could not load access grants.");
      }
      list.replaceChildren();
      if (!payload.grants.length) {
        status.textContent = "No external access grants are recorded for this account.";
        return;
      }
      status.textContent = payload.grants.length + " access grant(s) found.";
      for (const grant of payload.grants) {
        const card = document.createElement("article");
        card.className = "external-access-grant";
        const heading = document.createElement("h5");
        heading.textContent = (grant.provider || "Provider") + " · " + (grant.resourceType || "resource");
        const details = document.createElement("p");
        details.textContent = String(grant.resourceId || "Unknown resource") +
          " · Scopes: " + (Array.isArray(grant.scopes) ? grant.scopes.join(", ") : "none") +
          " · Expires: " + dateLabel(grant.expiresAt);
        const state = document.createElement("p");
        state.textContent = "Status: " + String(grant.status || "unknown");
        card.append(heading, details, state);
        if (grant.status === "active" && grant.grantId) {
          const revoke = document.createElement("button");
          revoke.type = "button";
          revoke.className = "task-secondary-button";
          revoke.textContent = "Revoke access";
          revoke.addEventListener("click", async () => {
            if (!window.confirm("Revoke this access grant? Future actions using it will be denied.")) return;
            revoke.disabled = true;
            try {
              const result = await fetch(endpoint + "/" + encodeURIComponent(grant.grantId), {
                method: "DELETE", headers: headers(), credentials: "same-origin"
              });
              const data = await result.json().catch(() => ({}));
              if (!result.ok || data.success !== true) throw new Error(data.error || data.code || "Revocation failed.");
              status.textContent = "Access grant revoked.";
              await loadGrants();
            } catch (error) {
              status.textContent = String(error.message || "Could not revoke access.");
              revoke.disabled = false;
            }
          });
          card.append(revoke);
        }
        list.append(card);
      }
    } catch (error) {
      status.textContent = String(error.message || "Could not load access grants.");
      list.replaceChildren();
    } finally {
      refreshButton.disabled = false;
    }
  }

  refreshButton.addEventListener("click", loadGrants);
})();
