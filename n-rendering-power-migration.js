(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  if (root) root.NRenderingPowerMigration = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function analyzeDependencies(rows) {
    const resources = Array.isArray(rows) ? rows : [];
    const byId = new Map();
    const duplicateIds = new Set();
    for (const row of resources) {
      if (!row || !row.sourceId) continue;
      const id = String(row.sourceId);
      if (byId.has(id)) duplicateIds.add(id);
      else byId.set(id, row);
    }

    const indegree = new Map(resources.map(row => [row, 0]));
    const outgoing = new Map(resources.map(row => [row, []]));
    const unresolvedDependencies = [];
    for (const row of resources) {
      const seen = new Set();
      for (const dependency of Array.isArray(row?.dependencies) ? row.dependencies : []) {
        const id = String(dependency?.id || "");
        if (!id || seen.has(id)) continue;
        seen.add(id);
        if (duplicateIds.has(id)) {
          unresolvedDependencies.push({
            resourceId: row.sourceId || null,
            resourceName: row.sourceName || "Unnamed resource",
            dependencyType: dependency.type || "unknown",
            dependencyId: id,
            reason: "ambiguous_source_id"
          });
          continue;
        }
        const parent = byId.get(id);
        if (!parent) {
          unresolvedDependencies.push({
            resourceId: row.sourceId || null,
            resourceName: row.sourceName || "Unnamed resource",
            dependencyType: dependency.type || "unknown",
            dependencyId: id,
            reason: "dependency_not_in_inventory"
          });
          continue;
        }
        if (parent === row) continue;
        outgoing.get(parent).push(row);
        indegree.set(row, indegree.get(row) + 1);
      }
    }

    const ready = resources.filter(row => indegree.get(row) === 0);
    const dependencyOrder = [];
    while (ready.length) {
      const row = ready.shift();
      dependencyOrder.push({
        sourceId: row.sourceId || null,
        sourceName: row.sourceName || "Unnamed resource",
        sourceType: row.sourceType || "unknown"
      });
      for (const dependent of outgoing.get(row)) {
        indegree.set(dependent, indegree.get(dependent) - 1);
        if (indegree.get(dependent) === 0) ready.push(dependent);
      }
    }

    const dependencyCycles = resources.filter(row => indegree.get(row) > 0).map(row => ({
      sourceId: row.sourceId || null,
      sourceName: row.sourceName || "Unnamed resource",
      sourceType: row.sourceType || "unknown"
    }));
    return {
      dependencyOrder,
      dependencyCycles,
      unresolvedDependencies,
      dependencyOrderComplete: dependencyCycles.length === 0 && unresolvedDependencies.length === 0
    };
  }

  return { analyzeDependencies };
});
