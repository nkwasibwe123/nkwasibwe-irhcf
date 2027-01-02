"use strict";

const crypto = require("node:crypto");

const MAX_CANDIDATES_PER_RUN = 3;
const MAX_CANDIDATE_LENGTH = 1200;
const SENSITIVE_PATTERN = /(?:api[_-]?key|access[_-]?token|refresh[_-]?token|password|secret|private[_-]?key|authorization\s*[:=])/i;

function cleanCandidate(value) {
  return String(value ?? "")
    .replace(/\u0000/g, "")
    .replace(/[\r\t]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_CANDIDATE_LENGTH);
}

function extractAgentMemoryCandidates(teamExecution) {
  const results = Array.isArray(teamExecution?.results) ? teamExecution.results : [];
  const candidates = [];
  const seen = new Set();

  for (const result of results) {
    if (result?.status !== "completed" || typeof result.brief !== "string") continue;
    for (const line of result.brief.split(/\r?\n/)) {
      const match = line.match(/^\s*\[MEMORY_CANDIDATE\]\s*(.+)$/i);
      if (!match) continue;
      const content = cleanCandidate(match[1]);
      const key = content.toLowerCase();
      if (content.length < 24 || SENSITIVE_PATTERN.test(content) || seen.has(key)) continue;
      seen.add(key);
      candidates.push({
        content,
        specialist: String(result.specialist || "unknown").slice(0, 80)
      });
      if (candidates.length >= MAX_CANDIDATES_PER_RUN) return candidates;
    }
  }
  return candidates;
}

async function savePendingAgentMemoryCandidates({ pool, userId, taskId = null, teamExecution } = {}) {
  if (!pool || typeof pool.query !== "function" || !userId) {
    return { saved: 0, skipped: 0 };
  }

  const candidates = extractAgentMemoryCandidates(teamExecution);
  let saved = 0;
  let skipped = 0;

  for (const candidate of candidates) {
    const memoryKey = "agent-proposal:" + crypto.randomUUID();
    const metadata = {
      source: "agent_workforce",
      source_label: "Agent knowledge proposal",
      contextConsent: false,
      approvalStatus: "pending",
      taskId: taskId ? String(taskId).slice(0, 120) : null,
      specialist: candidate.specialist,
      requiresUserApproval: true
    };
    try {
      await pool.query(
        `INSERT INTO user_memory
           (user_id, memory_key, memory_value, memory_type, importance, metadata)
         VALUES ($1, $2, $3, 'general', 3, $4::jsonb)`,
        [userId, memoryKey, candidate.content, JSON.stringify(metadata)]
      );
      saved++;
    } catch (error) {
      // Memory proposals are optional and must not interrupt task execution.
      skipped++;
    }
  }

  return { saved, skipped };
}

module.exports = {
  extractAgentMemoryCandidates,
  savePendingAgentMemoryCandidates
};
