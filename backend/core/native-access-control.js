"use strict";

const ROLE_PERMISSIONS = Object.freeze({
  guest: Object.freeze(["profile:read:public"]),
  member: Object.freeze([
    "profile:read:public", "profile:read:own", "profile:update:own",
    "session:read:own", "session:revoke:own", "conversation:read:own",
    "conversation:write:own", "file:read:own", "file:write:own"
  ]),
  moderator: Object.freeze([
    "profile:read:public", "profile:read:own", "profile:update:own",
    "session:read:own", "session:revoke:own", "conversation:read:own",
    "conversation:write:own", "file:read:own", "file:write:own",
    "report:read", "content:moderate"
  ]),
  administrator: Object.freeze(["*"])
});

const VALID_EFFECTS = new Set(["allow", "deny"]);
const ROLE_NAMES = new Set(Object.keys(ROLE_PERMISSIONS));

function normalizePermission(permission) {
  if (typeof permission !== "string") throw new TypeError("Permission must be a string.");
  const value = permission.trim().toLowerCase();
  if (!/^[a-z][a-z0-9-]*(?::[a-z][a-z0-9-]*){0,2}$/.test(value)) {
    throw new TypeError("Permission must use resource:action[:scope] syntax.");
  }
  return value;
}

function normalizeRole(role) {
  const value = String(role || "").trim().toLowerCase();
  if (!ROLE_NAMES.has(value)) throw new TypeError("Unknown IRHCF role.");
  return value;
}

function matchesGrant(grant, requested) {
  if (grant === "*") return true;
  if (grant === requested) return true;
  const parts = grant.split(":");
  if (parts.length === 2 && parts[1] === "*" && requested.startsWith(parts[0] + ":")) return true;
  if (parts.length === 3 && parts[2] === "*" && requested.startsWith(parts[0] + ":" + parts[1] + ":")) return true;
  return false;
}

function createAccessControl({ rolePermissions = ROLE_PERMISSIONS } = {}) {
  const roles = new Map();
  for (const [name, permissions] of Object.entries(rolePermissions)) {
    const normalizedName = normalizeRole(name);
    if (!Array.isArray(permissions)) throw new TypeError("Each role must have a permission array.");
    roles.set(normalizedName, Object.freeze(permissions.map(item => item === "*" ? "*" : normalizePermission(item))));
  }

  function hasPermission({ roles: assignedRoles = [], permission, subjectId, resourceOwnerId, policy = [] } = {}) {
    const requested = normalizePermission(permission);
    if (!Array.isArray(assignedRoles)) throw new TypeError("roles must be an array.");
    const normalizedRoles = [...new Set(assignedRoles.map(normalizeRole))];
    const grants = normalizedRoles.flatMap(role => roles.get(role) || []);

    const matchingPolicies = policy.filter(rule => {
      if (!rule || !VALID_EFFECTS.has(rule.effect)) return false;
      if (rule.permission !== "*" && normalizePermission(rule.permission) !== requested) return false;
      if (rule.subjectId != null && String(rule.subjectId) !== String(subjectId)) return false;
      return true;
    });

    // Explicit deny always overrides role and policy grants.
    if (matchingPolicies.some(rule => rule.effect === "deny")) return false;
    if (matchingPolicies.some(rule => rule.effect === "allow")) return true;
    if (grants.some(grant => matchesGrant(grant, requested))) return true;

    // Ownership is never inferred from a role; it must be explicitly asserted by the caller.
    if (resourceOwnerId != null && subjectId != null && String(resourceOwnerId) === String(subjectId)) {
      return grants.some(grant => matchesGrant(grant, requested.replace(/:[^:]+$/, ":own")));
    }
    return false;
  }

  function describe() {
    return Object.freeze({
      roles: [...roles.keys()],
      policyEffect: "explicit-deny-overrides",
      wildcardSupport: true,
      ownershipRequiresExplicitIds: true
    });
  }

  return Object.freeze({ hasPermission, describe });
}

module.exports = { createAccessControl, ROLE_PERMISSIONS, normalizePermission };
