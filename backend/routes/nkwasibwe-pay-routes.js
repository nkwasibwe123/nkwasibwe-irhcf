"use strict";

const crypto = require("node:crypto");
const express = require("express");
const { normalizeSimulation, isSimulatorEnabled } = require("../core/nkwasibwe-pay-simulator");

async function ensureNkwasibwePaySchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS nkwasibwe_pay_simulations (
      id UUID PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      idempotency_key TEXT NOT NULL,
      amount_minor BIGINT NOT NULL CHECK (amount_minor > 0),
      currency TEXT NOT NULL CHECK (currency IN ('RWF','USD','EUR','GBP','UGX','KES','TZS')),
      outcome TEXT NOT NULL CHECK (outcome IN ('success','failed','pending')),
      developer_share_minor BIGINT NOT NULL CHECK (developer_share_minor >= 0),
      service_fund_share_minor BIGINT NOT NULL CHECK (service_fund_share_minor >= 0),
      metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      UNIQUE(user_id, idempotency_key),
      CHECK (developer_share_minor + service_fund_share_minor = amount_minor)
    );
    CREATE INDEX IF NOT EXISTS idx_nkwasibwe_pay_sim_user_created
      ON nkwasibwe_pay_simulations(user_id, created_at DESC);
  `);
}

function createNkwasibwePayRouter({ pool, authenticateToken, env = process.env } = {}) {
  if (!pool || typeof authenticateToken !== "function") {
    throw new Error("Nkwasibwe Pay router requires a database pool and authentication middleware.");
  }
  const router = express.Router();

  router.get("/status", authenticateToken, (req, res) => {
    const enabled = isSimulatorEnabled(env);
    return res.json({
      success: true,
      product: "Nkwasibwe Pay",
      mode: "sandbox",
      simulatorEnabled: enabled,
      realPaymentsEnabled: false,
      payoutsEnabled: false,
      message: enabled
        ? "Sandbox simulation only. No money is collected or transferred."
        : "Sandbox simulator is disabled. No payment functionality is active."
    });
  });

  router.post("/simulate", authenticateToken, async (req, res) => {
    if (!isSimulatorEnabled(env)) {
      return res.status(403).json({ success: false, code: "PAY_SANDBOX_DISABLED" });
    }
    if (req.body?.sandboxAcknowledged !== true) {
      return res.status(400).json({ success: false, code: "SANDBOX_ACKNOWLEDGEMENT_REQUIRED" });
    }
    const idempotencyKey = String(req.get("Idempotency-Key") || "").trim();
    if (!/^[A-Za-z0-9._:-]{16,200}$/.test(idempotencyKey)) {
      return res.status(400).json({ success: false, code: "VALID_IDEMPOTENCY_KEY_REQUIRED" });
    }
    let simulation;
    try {
      simulation = normalizeSimulation(req.body);
    } catch (error) {
      return res.status(400).json({ success: false, code: "INVALID_SANDBOX_SIMULATION", error: error.message });
    }

    try {
      const id = crypto.randomUUID();
      const inserted = await pool.query(
        `INSERT INTO nkwasibwe_pay_simulations
          (id,user_id,idempotency_key,amount_minor,currency,outcome,
           developer_share_minor,service_fund_share_minor,metadata)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)
         ON CONFLICT (user_id,idempotency_key) DO NOTHING
         RETURNING id,user_id,amount_minor,currency,outcome,
                   developer_share_minor,service_fund_share_minor,created_at`,
        [
          id, req.user.id, idempotencyKey, simulation.amountMinor, simulation.currency,
          simulation.outcome, simulation.allocation.developerShareMinor,
          simulation.allocation.serviceFundShareMinor,
          JSON.stringify({ mode: "sandbox", simulatedOnly: true, noMoneyMovement: true })
        ]
      );
      if (inserted.rows.length) {
        return res.status(201).json({
          success: true, mode: "sandbox", simulatedOnly: true, realMoneyMoved: false,
          simulation: inserted.rows[0]
        });
      }
      const prior = await pool.query(
        `SELECT id,user_id,amount_minor,currency,outcome,
                developer_share_minor,service_fund_share_minor,created_at
         FROM nkwasibwe_pay_simulations WHERE user_id=$1 AND idempotency_key=$2 LIMIT 1`,
        [req.user.id, idempotencyKey]
      );
      if (!prior.rows.length) return res.status(409).json({ success: false, code: "SIMULATION_RETRY_REQUIRED" });
      const row = prior.rows[0];
      if (Number(row.amount_minor) !== simulation.amountMinor ||
          row.currency !== simulation.currency || row.outcome !== simulation.outcome) {
        return res.status(409).json({ success: false, code: "IDEMPOTENCY_KEY_ALREADY_USED" });
      }
      return res.json({ success: true, mode: "sandbox", simulatedOnly: true, realMoneyMoved: false, reused: true, simulation: row });
    } catch (error) {
      console.error("[NKWASIBWE_PAY] Sandbox simulation failed:", String(error?.message || error).slice(0, 250));
      return res.status(503).json({ success: false, code: "PAY_SANDBOX_UNAVAILABLE" });
    }
  });

  router.get("/simulations/:id", authenticateToken, async (req, res) => {
    if (!isSimulatorEnabled(env)) return res.status(403).json({ success: false, code: "PAY_SANDBOX_DISABLED" });
    const id = String(req.params.id || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) return res.status(400).json({ success: false, code: "INVALID_SIMULATION_ID" });
    try {
      const result = await pool.query(
        `SELECT id,amount_minor,currency,outcome,developer_share_minor,
                service_fund_share_minor,created_at
         FROM nkwasibwe_pay_simulations WHERE id=$1 AND user_id=$2 LIMIT 1`,
        [id, req.user.id]
      );
      if (!result.rows.length) return res.status(404).json({ success: false, code: "SIMULATION_NOT_FOUND" });
      return res.json({ success: true, mode: "sandbox", simulatedOnly: true, realMoneyMoved: false, simulation: result.rows[0] });
    } catch (error) {
      return res.status(503).json({ success: false, code: "PAY_SANDBOX_UNAVAILABLE" });
    }
  });

  return router;
}

module.exports = { ensureNkwasibwePaySchema, createNkwasibwePayRouter };
