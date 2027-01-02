"use strict";

const TOOL_NAME = /^[a-z0-9][a-z0-9._:-]{0,99}$/;
const ACTION_NAME = /^[a-z0-9][a-z0-9._:-]{0,119}$/;

function positiveId(value, label) {
  const id = Number(value);
  if (!Number.isSafeInteger(id) || id <= 0) throw new Error(label + " is invalid.");
  return id;
}

function normalizedName(value, pattern, label) {
  const name = String(value || "").trim().toLowerCase();
  if (!pattern.test(name)) throw new Error(label + " is invalid.");
  return name;
}

function createCentralAuthorizationStore({ pool, clock = () => new Date() } = {}) {
  if (!pool || typeof pool.query !== "function") throw new Error("A PostgreSQL pool is required.");

  async function grantToolPermission({ userId, toolName, grantedBy = null, reason = null, expiresAt = null } = {}) {
    const ownerId = positiveId(userId, "User id");
    const tool = normalizedName(toolName, TOOL_NAME, "Tool name");
    const actorId = grantedBy == null ? ownerId : positiveId(grantedBy, "Granting user id");
    const expiry = expiresAt == null ? null : new Date(expiresAt);
    if (expiry && (!Number.isFinite(expiry.getTime()) || expiry <= clock())) throw new Error("Permission expiry must be in the future.");
    const result = await pool.query(
      `INSERT INTO user_tool_permissions (user_id, tool_name, permission, granted_by, reason, expires_at, revoked_at, updated_at)
       VALUES ($1,$2,'allow',$3,$4,$5,NULL,CURRENT_TIMESTAMP)
       ON CONFLICT (user_id, tool_name) DO UPDATE SET
         permission='allow', granted_by=EXCLUDED.granted_by, reason=EXCLUDED.reason,
         expires_at=EXCLUDED.expires_at, revoked_at=NULL, updated_at=CURRENT_TIMESTAMP
       RETURNING id, user_id, tool_name, permission, expires_at, revoked_at, created_at, updated_at`,
      [ownerId, tool, actorId, reason == null ? null : String(reason).slice(0, 500), expiry]
    );
    return result.rows[0];
  }

  async function revokeToolPermission({ userId, toolName, reason = null } = {}) {
    const ownerId = positiveId(userId, "User id");
    const tool = normalizedName(toolName, TOOL_NAME, "Tool name");
    const result = await pool.query(
      `UPDATE user_tool_permissions SET permission='deny', revoked_at=CURRENT_TIMESTAMP,
         reason=COALESCE($3, reason), updated_at=CURRENT_TIMESTAMP
       WHERE user_id=$1 AND tool_name=$2
       RETURNING id, user_id, tool_name, permission, revoked_at, updated_at`,
      [ownerId, tool, reason == null ? null : String(reason).slice(0, 500)]
    );
    return result.rows[0] || null;
  }

  async function listToolPermissions({ userId } = {}) {
    const ownerId = positiveId(userId, "User id");
    const result = await pool.query(
      `SELECT id, tool_name, permission, reason, expires_at, revoked_at, created_at, updated_at
       FROM user_tool_permissions WHERE user_id=$1 ORDER BY tool_name ASC`,
      [ownerId]
    );
    return result.rows;
  }

  async function authorizeTool({ userId, tool } = {}) {
    if (!userId || !tool?.name) return { allowed: false, reason: "Authenticated user and registered tool are required." };
    const ownerId = positiveId(userId, "User id");
    const name = normalizedName(tool.name, TOOL_NAME, "Tool name");
    const result = await pool.query(
      `SELECT permission, expires_at, revoked_at
       FROM user_tool_permissions
       WHERE user_id=$1 AND tool_name=$2
       LIMIT 1`,
      [ownerId, name]
    );
    const row = result.rows[0];
    if (!row || row.permission !== "allow" || row.revoked_at) {
      return { allowed: false, reason: "No active per-user permission exists for this tool." };
    }
    if (row.expires_at && new Date(row.expires_at) <= clock()) {
      return { allowed: false, reason: "The per-user tool permission has expired." };
    }
    return { allowed: true, permission: name };
  }

  async function createApprovalRequest({ taskId, userId, action, requestedBy = null, reason = null, expiresAt } = {}) {
    const task = positiveId(taskId, "Task id");
    const owner = positiveId(userId, "User id");
    const verb = normalizedName(action, ACTION_NAME, "Approval action");
    const actor = requestedBy == null ? owner : positiveId(requestedBy, "Requester id");
    const expiry = new Date(expiresAt);
    if (!Number.isFinite(expiry.getTime()) || expiry <= clock()) throw new Error("Approval expiry must be in the future.");
    const result = await pool.query(
      `INSERT INTO task_approval_requests
        (task_id,user_id,action,status,reason,requested_by,expires_at)
       SELECT $1,$2,$3,'pending',$4,$5,$6
       WHERE EXISTS (SELECT 1 FROM tasks WHERE id=$1 AND user_id=$2)
       ON CONFLICT (task_id,user_id,action) DO UPDATE SET
         status=CASE WHEN task_approval_requests.status='pending'
           AND task_approval_requests.expires_at>CURRENT_TIMESTAMP THEN 'pending' ELSE 'pending' END,
         reason=EXCLUDED.reason, requested_by=EXCLUDED.requested_by,
         decided_by=NULL, decision_reason=NULL, decided_at=NULL,
         expires_at=EXCLUDED.expires_at, updated_at=CURRENT_TIMESTAMP
       RETURNING id, task_id, user_id, action, status, reason, expires_at, created_at`,
      [task, owner, verb, reason == null ? null : String(reason).slice(0, 1000), actor, expiry]
    );
    if (!result.rows[0]) throw new Error("Approval request must belong to the authenticated task owner.");
    return result.rows[0];
  }

  async function decideApproval({ approvalId, userId, decision, reason = null } = {}) {
    const id = positiveId(approvalId, "Approval id");
    const owner = positiveId(userId, "User id");
    const status = String(decision || "").trim().toLowerCase();
    if (!["approved", "rejected", "revoked"].includes(status)) throw new Error("Approval decision is invalid.");
    const result = await pool.query(
      `UPDATE task_approval_requests
       SET status=$3, decided_by=$2, decision_reason=$4, decided_at=CURRENT_TIMESTAMP, updated_at=CURRENT_TIMESTAMP
       WHERE id=$1 AND user_id=$2 AND status='pending' AND expires_at>CURRENT_TIMESTAMP
       RETURNING id, task_id, user_id, action, status, decided_by, decision_reason, decided_at, expires_at`,
      [id, owner, status, reason == null ? null : String(reason).slice(0, 1000)]
    );
    const decided = result.rows[0] || null;
    if (decided && status === 'approved') {
      const gate = await pool.query(
        `SELECT COUNT(*)::int AS total,
                COUNT(*) FILTER (WHERE status='approved' AND expires_at>CURRENT_TIMESTAMP)::int AS approved
         FROM task_approval_requests WHERE task_id=$1 AND user_id=$2`,
        [decided.task_id, owner]
      );
      const total = Number(gate.rows?.[0]?.total || 0);
      const approved = Number(gate.rows?.[0]?.approved || 0);
      if (total > 0 && approved === total) {
        await pool.query(
          `UPDATE tasks SET status='PLANNED', worker_id=NULL, locked_at=NULL,
             progress_message='Required approvals received; task returned to queue.', updated_at=CURRENT_TIMESTAMP
           WHERE id=$1 AND user_id=$2 AND status='WAITING_FOR_USER'`,
          [decided.task_id, owner]
        );
      }
    }
    return decided;
  }

  async function validateTaskApproval({ taskId, userId, action } = {}) {
    const task = positiveId(taskId, "Task id");
    const owner = positiveId(userId, "User id");
    const verb = normalizedName(action, ACTION_NAME, "Approval action");
    const result = await pool.query(
      `SELECT id, task_id, user_id, action, status, expires_at, decided_at
       FROM task_approval_requests
       WHERE task_id=$1 AND user_id=$2 AND action=$3
         AND status='approved' AND expires_at>CURRENT_TIMESTAMP
       LIMIT 1`,
      [task, owner, verb]
    );
    return result.rows[0] || null;
  }

  async function listApprovalRequests({ userId, taskId = null } = {}) {
    const owner = positiveId(userId, "User id");
    const task = taskId == null ? null : positiveId(taskId, "Task id");
    const result = await pool.query(
      `SELECT id, task_id, action, status, reason, decision_reason, expires_at, decided_at, created_at
       FROM task_approval_requests
       WHERE user_id=$1 AND ($2::bigint IS NULL OR task_id=$2)
       ORDER BY created_at DESC LIMIT 200`,
      [owner, task]
    );
    return result.rows;
  }

  return Object.freeze({
    grantToolPermission, revokeToolPermission, listToolPermissions, authorizeTool,
    createApprovalRequest, decideApproval, validateTaskApproval, listApprovalRequests
  });
}

module.exports = { createCentralAuthorizationStore };
