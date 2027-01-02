"use strict";
const express = require("express");
const crypto = require("node:crypto");

function createNccCardRouter({ pool, authenticateToken } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof authenticateToken !== "function") {
    throw new Error("NCC card routes require a database pool and authentication middleware.");
  }
  const router = express.Router();
  let schemaPromise = null;

  async function ensureSchema() {
    if (!schemaPromise) schemaPromise = pool.query(`
      CREATE TABLE IF NOT EXISTS ncc_cards (
        id UUID PRIMARY KEY,
        user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        card_number VARCHAR(32) NOT NULL UNIQUE,
        issued_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        expires_at TIMESTAMPTZ NOT NULL,
        status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked'))
      );
      CREATE INDEX IF NOT EXISTS idx_ncc_cards_status ON ncc_cards(status, expires_at);
      CREATE TABLE IF NOT EXISTS n_internet_accounts (
        id UUID PRIMARY KEY,
        user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
        ncc_card_id UUID NOT NULL UNIQUE REFERENCES ncc_cards(id) ON DELETE CASCADE,
        state TEXT NOT NULL DEFAULT 'awaiting_gateway'
          CHECK (state IN ('awaiting_gateway','ready','suspended','revoked')),
        gateway_state TEXT NOT NULL DEFAULT 'not_configured'
          CHECK (gateway_state IN ('not_configured','discovered_unverified','verified','unavailable')),
        access_enabled BOOLEAN NOT NULL DEFAULT FALSE,
        daily_quota_bytes BIGINT NOT NULL DEFAULT 0 CHECK (daily_quota_bytes >= 0),
        created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_n_internet_accounts_state ON n_internet_accounts(state, gateway_state);
    `).catch(error => { schemaPromise = null; throw error; });
    return schemaPromise;
  }

  router.get("/card", authenticateToken, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      const userId = Number(req.user?.id);
      if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(401).json({ success:false, code:"NCC_AUTH_REQUIRED", error:"A valid authenticated account is required." });
      }
      await ensureSchema();
      let card = null;
      for (let attempt = 0; attempt < 3 && !card; attempt += 1) {
        const cardId = crypto.randomUUID();
        const cardNumber = "NCC-" + crypto.randomBytes(5).toString("hex").toUpperCase();
        try {
          await pool.query(
            "INSERT INTO ncc_cards (id,user_id,card_number,expires_at) VALUES ($1,$2,$3,NOW() + INTERVAL '5 years') ON CONFLICT (user_id) DO NOTHING",
            [cardId, userId, cardNumber]
          );
        } catch (error) {
          if (error.code === "23505" && attempt < 2) continue;
          throw error;
        }
        const result = await pool.query(
          "SELECT c.id,c.card_number,c.issued_at,c.expires_at,c.status,u.name AS holder_name FROM ncc_cards c JOIN users u ON u.id=c.user_id WHERE c.user_id=$1 LIMIT 1",
          [userId]
        );
        card = result.rows?.[0] || null;
      }
      if (!card) return res.status(503).json({ success:false, code:"NCC_CARD_UNAVAILABLE", error:"Your NCC card could not be issued right now. Please try again." });

      // Creating an NCC card creates a linked N-Internet identity, but never
      // grants data or enables forwarding without a verified live gateway.
      const networkAccountId = crypto.randomUUID();
      const provisioning = await pool.query(
        `INSERT INTO n_internet_accounts
          (id,user_id,ncc_card_id,state,gateway_state,access_enabled,daily_quota_bytes)
         VALUES ($1,$2,$3,CASE WHEN $4='suspended' THEN 'suspended' WHEN $4='revoked' THEN 'revoked' ELSE 'awaiting_gateway' END,'not_configured',FALSE,0)
         ON CONFLICT (user_id) DO UPDATE SET
           ncc_card_id=EXCLUDED.ncc_card_id,
           state=CASE
             WHEN EXCLUDED.state='suspended' THEN 'suspended'
             WHEN EXCLUDED.state='revoked' THEN 'revoked'
             WHEN n_internet_accounts.state IN ('suspended','revoked') THEN n_internet_accounts.state
             ELSE 'awaiting_gateway' END,
           access_enabled=CASE WHEN EXCLUDED.state IN ('suspended','revoked')
             THEN FALSE ELSE n_internet_accounts.access_enabled END,
           updated_at=NOW()
         RETURNING id,state,gateway_state,access_enabled,daily_quota_bytes`,
        [networkAccountId, userId, card.id, card.status]
      );
      const network = provisioning.rows?.[0] || {
        id: networkAccountId,
        state: "awaiting_gateway",
        gateway_state: "not_configured",
        access_enabled: false,
        daily_quota_bytes: "0"
      };
      const accessEnabled = network.access_enabled === true && network.gateway_state === "verified" && network.state === "ready";
      return res.json({
        success:true,
        card:{
          cardNumber:card.card_number,
          holderName:card.holder_name,
          issuedAt:card.issued_at,
          expiresAt:card.expires_at,
          status:card.status,
          cardType:"FREE MEMBER CARD",
          isPaymentCard:false
        },
        nInternet:{
          accountId:network.id,
          state:network.state,
          gatewayState:network.gateway_state,
          accessEnabled,
          dailyQuotaBytes:Number(network.daily_quota_bytes || 0),
          provisioning:"identity_linked_gateway_required"
        },
        serviceNotice:"NCC is a free membership and communication card, not a payment card. Its N-Internet identity is prepared automatically, but internet access and data are not activated by this card alone; activation requires an authorized, verified gateway and lawful upstream capacity."
      });
    } catch {
      return res.status(503).json({ success:false, code:"NCC_CARD_UNAVAILABLE", error:"NCC card service is temporarily unavailable." });
    }
  });
  return router;
}
module.exports = { createNccCardRouter };
