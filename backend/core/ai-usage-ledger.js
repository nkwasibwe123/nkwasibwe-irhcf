"use strict";

/**
 * Persistent, fail-closed AI usage ledger.
 *
 * This module is deliberately not wired into provider execution yet. Paid
 * traffic must remain disabled until every billable path reserves and settles
 * usage, including streaming, media and voice.
 */

function parsePositiveRwf(value) {
  const number = Number(value);
  return Number.isSafeInteger(number) && number > 0 ? number : null;
}

function calculateCostRwf({ promptTokens, completionTokens, inputRwfPerMillion, outputRwfPerMillion }) {
  const values = [promptTokens, completionTokens, inputRwfPerMillion, outputRwfPerMillion];
  if (values.some((value) => !Number.isSafeInteger(value) || value < 0)) return null;
  if (inputRwfPerMillion === 0 && outputRwfPerMillion === 0) return 0;
  const cost = (promptTokens * inputRwfPerMillion + completionTokens * outputRwfPerMillion) / 1_000_000;
  return Number.isFinite(cost) ? Math.ceil(cost * 1_000_000) / 1_000_000 : null;
}

function currentUtcPeriod(now = new Date()) {
  if (!(now instanceof Date) || !Number.isFinite(now.getTime())) throw new Error("Valid date required.");
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)).toISOString().slice(0, 10);
}

async function ensureAiUsageLedgerSchema(pool) {
  if (!pool || typeof pool.query !== "function") throw new Error("Database pool is required.");
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ai_usage_budgets (
      period_start DATE PRIMARY KEY,
      budget_rwf NUMERIC(20,6) NOT NULL CHECK (budget_rwf >= 0),
      reserved_rwf NUMERIC(20,6) NOT NULL DEFAULT 0 CHECK (reserved_rwf >= 0),
      spent_rwf NUMERIC(20,6) NOT NULL DEFAULT 0 CHECK (spent_rwf >= 0),
      updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE TABLE IF NOT EXISTS ai_usage_ledger (
      id BIGSERIAL PRIMARY KEY,
      request_id TEXT NOT NULL UNIQUE,
      period_start DATE NOT NULL REFERENCES ai_usage_budgets(period_start),
      provider TEXT NOT NULL,
      model TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('reserved','settled','usage_unknown','failed')),
      reserved_rwf NUMERIC(20,6) NOT NULL CHECK (reserved_rwf >= 0),
      actual_rwf NUMERIC(20,6),
      prompt_tokens BIGINT,
      completion_tokens BIGINT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      settled_at TIMESTAMPTZ
    );
    CREATE INDEX IF NOT EXISTS idx_ai_usage_ledger_period_status
      ON ai_usage_ledger(period_start, status);
  `);
}

/**
 * Reserve funds atomically before a paid provider request.
 * Caller must reserve a conservative upper bound, not an average estimate.
 */
async function reserveAiUsage(pool, {
  requestId, provider, model, budgetRwf, reserveRwf, now = new Date()
}) {
  const budget = parsePositiveRwf(budgetRwf);
  const reserve = Number(reserveRwf);
  if (!budget || !Number.isFinite(reserve) || reserve <= 0 || !requestId || !provider || !model) {
    return { allowed: false, reason: "invalid_or_missing_budget_reservation" };
  }
  const period = currentUtcPeriod(now);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(
      `INSERT INTO ai_usage_budgets(period_start,budget_rwf)
       VALUES ($1,$2) ON CONFLICT (period_start) DO NOTHING`,
      [period, budget]
    );
    const locked = await client.query(
      "SELECT budget_rwf,reserved_rwf,spent_rwf FROM ai_usage_budgets WHERE period_start=$1 FOR UPDATE",
      [period]
    );
    const row = locked.rows[0];
    if (!row || Number(row.budget_rwf) !== budget) {
      await client.query("ROLLBACK");
      return { allowed: false, reason: "budget_configuration_mismatch" };
    }
    const remaining = budget - Number(row.reserved_rwf) - Number(row.spent_rwf);
    if (remaining + 1e-9 < reserve) {
      await client.query("ROLLBACK");
      return { allowed: false, reason: "monthly_budget_exhausted" };
    }
    await client.query(
      `INSERT INTO ai_usage_ledger(request_id,period_start,provider,model,status,reserved_rwf)
       VALUES ($1,$2,$3,$4,'reserved',$5)`,
      [String(requestId), period, String(provider), String(model), reserve]
    );
    await client.query(
      `UPDATE ai_usage_budgets SET reserved_rwf=reserved_rwf+$2,updated_at=CURRENT_TIMESTAMP
       WHERE period_start=$1`,
      [period, reserve]
    );
    await client.query("COMMIT");
    return { allowed: true, period, requestId: String(requestId), reservedRwf: reserve };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

/**
 * Settle only when token usage is known. Unknown usage retains the reservation
 * and marks the request for reconciliation, preventing unsafe budget release.
 */
async function settleAiUsage(pool, {
  requestId, promptTokens, completionTokens, actualRwf = null, usageKnown = true
}) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await client.query(
      "SELECT * FROM ai_usage_ledger WHERE request_id=$1 FOR UPDATE",
      [String(requestId)]
    );
    const entry = result.rows[0];
    if (!entry || entry.status !== "reserved") {
      await client.query("ROLLBACK");
      return { settled: false, reason: "reservation_not_found_or_already_final" };
    }
    if (!usageKnown || actualRwf == null || !Number.isFinite(Number(actualRwf)) || Number(actualRwf) < 0 || !Number.isSafeInteger(promptTokens) || promptTokens < 0 || !Number.isSafeInteger(completionTokens) || completionTokens < 0) {
      await client.query(
        "UPDATE ai_usage_ledger SET status='usage_unknown' WHERE request_id=$1",
        [String(requestId)]
      );
      await client.query("COMMIT");
      return { settled: false, blocked: true, reason: "usage_unknown_reservation_retained" };
    }
    const actual = Number(actualRwf);
    const reserved = Number(entry.reserved_rwf);
    if (actual > reserved) {
      // Provider spend has already happened; record it conservatively and keep
      // the reservation locked so no subsequent request can use this budget.
      await client.query(
        `UPDATE ai_usage_budgets SET spent_rwf=spent_rwf+$2,updated_at=CURRENT_TIMESTAMP
         WHERE period_start=$1`,
        [entry.period_start, actual]
      );
      await client.query(
        `UPDATE ai_usage_ledger SET status='usage_unknown',actual_rwf=$2,prompt_tokens=$3,
         completion_tokens=$4 WHERE request_id=$1`,
        [String(requestId), actual, promptTokens, completionTokens]
      );
      await client.query("COMMIT");
      return { settled: false, blocked: true, reason: "actual_cost_exceeded_reservation_budget_locked", reservedRwf: reserved, actualRwf: actual };
    }
    await client.query(
      `UPDATE ai_usage_budgets SET reserved_rwf=GREATEST(0,reserved_rwf-$2),
       spent_rwf=spent_rwf+$3,updated_at=CURRENT_TIMESTAMP WHERE period_start=$1`,
      [entry.period_start, reserved, actual]
    );
    await client.query(
      `UPDATE ai_usage_ledger SET status='settled',actual_rwf=$2,prompt_tokens=$3,
       completion_tokens=$4,settled_at=CURRENT_TIMESTAMP WHERE request_id=$1`,
      [String(requestId), actual, promptTokens, completionTokens]
    );
    await client.query("COMMIT");
    return { settled: true, reservedRwf: reserved, actualRwf: actual, overReservation: actual > reserved };
  } catch (error) {
    try { await client.query("ROLLBACK"); } catch {}
    throw error;
  } finally {
    client.release();
  }
}

module.exports = {
  parsePositiveRwf,
  calculateCostRwf,
  currentUtcPeriod,
  ensureAiUsageLedgerSchema,
  reserveAiUsage,
  settleAiUsage
};
