"use strict";

/**
 * HAND OF GOD Agent Workforce Registry
 *
 * Registers bounded specialist role templates for the 14 departments.
 * This is a planning/assignment registry, not an autonomous code executor.
 * Agent instances are logical records; an authenticated worker runtime must
 * still enforce task-scoped permissions, provider eligibility, budgets,
 * sandboxing, approvals, cancellation and audit at execution time.
 */

const { DEPARTMENTS } = require("./hand-of-god-department-runtime");

const AGENT_STATES = Object.freeze([
  "registered", "available", "assigned", "busy", "paused", "retired"
]);

const ROLE_TEMPLATES = Object.freeze([
  ["technology_creation", "inventor", "Technology Inventor", ["invention", "technology_design"], 2],
  ["technology_creation", "prototype_architect", "Prototype Architect", ["prototype", "system_design"], 2],
  ["software_systems", "software_architect", "Software Architect", ["software_architecture", "api_design"], 3],
  ["software_systems", "implementation_engineer", "Implementation Engineer", ["software", "debugging"], 5],
  ["intelligence_research", "research_analyst", "Research Analyst", ["research", "source_evaluation"], 4],
  ["intelligence_research", "knowledge_curator", "Knowledge Curator", ["knowledge", "synthesis"], 2],
  ["engineering_robotics", "systems_engineer", "Systems Engineer", ["engineering", "system_design"], 3],
  ["engineering_robotics", "robotics_simulator", "Robotics Simulation Specialist", ["robotics", "simulation"], 2],
  ["cybersecurity", "defensive_security_analyst", "Defensive Security Analyst", ["defensive_security", "security_review"], 3],
  ["cybersecurity", "assurance_reviewer", "Security Assurance Reviewer", ["authorized_test", "verification"], 2],
  ["network_internet", "network_architect", "Network Architect", ["networking", "connectivity"], 2],
  ["network_internet", "mesh_engineer", "Private Mesh Engineer", ["private_mesh", "offline_sync"], 2],
  ["science_discovery", "scientific_researcher", "Scientific Researcher", ["mathematics", "physics", "chemistry", "biology"], 4],
  ["digital_economy", "commerce_analyst", "Commerce Analyst", ["commerce", "marketplace"], 2],
  ["media_communication", "media_producer", "Media Producer", ["media", "audio", "video"], 4],
  ["media_communication", "community_specialist", "Communication Specialist", ["communication", "moderation"], 2],
  ["cloud_infrastructure", "infrastructure_engineer", "Infrastructure Engineer", ["cloud", "compute", "hosting"], 3],
  ["cloud_infrastructure", "data_storage_engineer", "Data & Storage Engineer", ["storage", "backup", "reliability"], 2],
  ["education", "learning_designer", "Learning Designer", ["education", "training"], 2],
  ["education", "assessment_specialist", "Assessment Specialist", ["assessment", "evaluation"], 2],
  ["health_technology", "health_software_specialist", "Health Software Specialist", ["health_software", "privacy"], 2],
  ["health_technology", "medical_evidence_reviewer", "Medical Evidence Reviewer", ["medical_research", "evidence_review"], 2],
  ["governance_law", "policy_analyst", "Policy Analyst", ["governance", "compliance"], 2],
  ["governance_law", "privacy_steward", "Privacy Steward", ["privacy", "data_governance"], 2],
  ["evolution_quality", "quality_engineer", "Quality Engineer", ["quality", "testing"], 3],
  ["evolution_quality", "reliability_evaluator", "Reliability Evaluator", ["reliability", "evaluation"], 2]
].map(([departmentId, roleId, title, capabilities, defaultCapacity]) => Object.freeze({
  departmentId, roleId, title, capabilities: Object.freeze(capabilities), defaultCapacity
})));

const TEMPLATE_BY_ID = new Map(ROLE_TEMPLATES.map((item) => [item.roleId, item]));

function validateId(value, field) {
  const result = String(value || "").trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(result)) {
    throw new TypeError(field + " must be a valid identifier");
  }
  return result;
}

function normalizeCapabilities(values) {
  if (!Array.isArray(values) || values.length === 0 || values.length > 20) {
    throw new TypeError("At least one and at most twenty capabilities are required");
  }
  return [...new Set(values.map((value) => {
    const normalized = String(value || "").trim().toLowerCase();
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(normalized)) throw new TypeError("Invalid capability");
    return normalized;
  }))];
}

function createWorkforceRegistry(options = {}) {
  const agents = new Map();
  const assignments = new Map();
  const now = typeof options.now === "function" ? options.now : () => new Date().toISOString();

  function timestamp() {
    const value = now();
    if (!Number.isFinite(Date.parse(value))) throw new TypeError("Registry clock must return an ISO date");
    return new Date(value).toISOString();
  }

  function registerAgent(input = {}) {
    const agentId = validateId(input.agentId, "agentId");
    if (agents.has(agentId)) {
      const error = new Error("Agent already exists");
      error.code = "AGENT_ALREADY_EXISTS";
      throw error;
    }
    const roleId = validateId(input.roleId, "roleId");
    const template = TEMPLATE_BY_ID.get(roleId);
    if (!template) throw new Error("Unknown specialist role template");
    if (input.departmentId && input.departmentId !== template.departmentId) {
      throw new Error("Agent department does not match its role template");
    }
    const capacity = input.capacity === undefined ? template.defaultCapacity : input.capacity;
    if (!Number.isInteger(capacity) || capacity < 1 || capacity > 20) throw new RangeError("Agent capacity must be 1 to 20");
    const record = Object.freeze({
      agentId,
      roleId,
      title: template.title,
      departmentId: template.departmentId,
      capabilities: template.capabilities,
      capacity,
      activeAssignments: 0,
      state: "available",
      createdAt: timestamp(),
      executionEnabled: false
    });
    agents.set(agentId, record);
    return record;
  }

  function assignTask(input = {}) {
    const taskId = validateId(input.taskId, "taskId");
    const agentId = validateId(input.agentId, "agentId");
    const agent = agents.get(agentId);
    if (!agent) throw new Error("Agent is not registered");
    if (assignments.has(taskId)) {
      const error = new Error("Task already has an assignment");
      error.code = "TASK_ALREADY_ASSIGNED";
      throw error;
    }
    const taskCapabilities = normalizeCapabilities(input.capabilities);
    if (input.departmentId && input.departmentId !== agent.departmentId) {
      throw new Error("Task department does not match agent department");
    }
    const missing = taskCapabilities.filter((capability) => !agent.capabilities.includes(capability));
    if (missing.length) {
      const error = new Error("Agent lacks required task capabilities");
      error.code = "CAPABILITY_MISMATCH";
      error.missingCapabilities = missing;
      throw error;
    }
    if (agent.state !== "available" && agent.state !== "assigned" && agent.state !== "busy") {
      throw new Error("Agent is not available for assignment");
    }
    if (agent.activeAssignments >= agent.capacity) {
      const error = new Error("Agent capacity reached");
      error.code = "AGENT_CAPACITY_REACHED";
      throw error;
    }
    const assignment = Object.freeze({
      taskId,
      agentId,
      departmentId: agent.departmentId,
      capabilities: Object.freeze(taskCapabilities),
      assignedAt: timestamp(),
      state: "assigned",
      executionEnabled: false
    });
    assignments.set(taskId, assignment);
    agents.set(agentId, Object.freeze({
      ...agent,
      activeAssignments: agent.activeAssignments + 1,
      state: agent.activeAssignments + 1 >= agent.capacity ? "busy" : "assigned"
    }));
    return assignment;
  }

  function releaseTask(taskIdValue) {
    const taskId = validateId(taskIdValue, "taskId");
    const assignment = assignments.get(taskId);
    if (!assignment) return false;
    assignments.delete(taskId);
    const agent = agents.get(assignment.agentId);
    if (agent) {
      const activeAssignments = Math.max(0, agent.activeAssignments - 1);
      agents.set(agent.agentId, Object.freeze({
        ...agent,
        activeAssignments,
        state: agent.state === "paused" || agent.state === "retired"
          ? agent.state
          : activeAssignments === 0 ? "available" : "assigned"
      }));
    }
    return true;
  }

  function setAgentState(agentIdValue, nextState) {
    const agentId = validateId(agentIdValue, "agentId");
    const agent = agents.get(agentId);
    if (!agent) throw new Error("Agent is not registered");
    if (!AGENT_STATES.includes(nextState)) throw new Error("Unknown agent state");
    if (nextState === "available" && agent.activeAssignments > 0) {
      throw new Error("Release active tasks before making an agent available");
    }
    if (nextState === "retired" && agent.activeAssignments > 0) {
      throw new Error("Release active tasks before retiring an agent");
    }
    if (nextState === "registered" && agent.state !== "registered") {
      throw new Error("An active agent cannot be reset to registered");
    }
    const updated = Object.freeze({ ...agent, state: nextState });
    agents.set(agentId, updated);
    return updated;
  }

  function listAgents(filter = {}) {
    return [...agents.values()]
      .filter((agent) => !filter.departmentId || agent.departmentId === filter.departmentId)
      .filter((agent) => !filter.state || agent.state === filter.state)
      .sort((a, b) => a.departmentId.localeCompare(b.departmentId) || a.agentId.localeCompare(b.agentId));
  }

  function getAgent(agentIdValue) {
    return agents.get(validateId(agentIdValue, "agentId")) || null;
  }

  function getAssignment(taskIdValue) {
    return assignments.get(validateId(taskIdValue, "taskId")) || null;
  }

  return Object.freeze({
    registerAgent,
    assignTask,
    releaseTask,
    setAgentState,
    listAgents,
    getAgent,
    getAssignment,
    listRoleTemplates: () => ROLE_TEMPLATES,
    getAgentStates: () => AGENT_STATES
  });
}

function validateWorkforceCatalog() {
  const departmentIds = new Set(DEPARTMENTS.map((item) => item.id));
  const roleIds = new Set();
  for (const template of ROLE_TEMPLATES) {
    if (!departmentIds.has(template.departmentId)) throw new Error("Role template references an unknown department");
    if (roleIds.has(template.roleId)) throw new Error("Duplicate role template: " + template.roleId);
    roleIds.add(template.roleId);
  }
  return Object.freeze({
    departmentCount: departmentIds.size,
    roleTemplateCount: ROLE_TEMPLATES.length,
    allDepartmentsCovered: DEPARTMENTS.every((item) => ROLE_TEMPLATES.some((role) => role.departmentId === item.id))
  });
}

module.exports = {
  AGENT_STATES,
  ROLE_TEMPLATES,
  createWorkforceRegistry,
  validateWorkforceCatalog
};
