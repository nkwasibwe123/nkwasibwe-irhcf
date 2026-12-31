"use strict";
const express = require("express");
const crypto = require("node:crypto");
function createNccCardRouter({ pool, authenticateToken } = {}) {
  if (!pool || typeof pool.query !== "function" || typeof authenticateToken !== "function") throw new Error("NCC card routes require a database pool and authentication middleware.");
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
    `).catch(error => { schemaPromise = null; throw error; });
    return schemaPromise;
  }
  router.get("/card", authenticateToken, async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    try {
      await ensureSchema();
      let card = null;
      for (let attempt = 0; attempt < 3 && !card; attempt += 1) {
        const cardId = crypto.randomUUID();
        const cardNumber = "250" + String(crypto.randomInt(0, 10000000)).padStart(7, "0");
        try {
          await pool.query("INSERT INTO ncc_cards (id,user_id,card_number,expires_at) VALUES ($1,$2,$3,NOW() + INTERVAL '5 years') ON CONFLICT (user_id) DO NOTHING", [cardId, Number(req.user.id), cardNumber]);
        } catch (error) {
          if (error.code === "23505" && attempt < 2) continue;
          throw error;
        }
        const result = await pool.query("SELECT c.card_number,c.issued_at,c.expires_at,c.status,u.name AS holder_name FROM ncc_cards c JOIN users u ON u.id=c.user_id WHERE c.user_id=$1 LIMIT 1", [Number(req.user.id)]);
        card = result.rows?.[0] || null;
      }
      if (!card) return res.status(503).json({ success: false, code: "NCC_CARD_UNAVAILABLE", error: "Your NCC card could not be issued right now. Please try again." });
      return res.json({ success: true, card: { cardNumber: card.card_number, holderName: card.holder_name, issuedAt: card.issued_at, expiresAt: card.expires_at, status: card.status, cardType: "FREE MEMBER CARD", isPaymentCard: false }, serviceNotice: "NCC is a free membership and communication card. Airtime, data, transfers, bills and merchant payment features require supported provider integrations and are not activated by this card alone." });
    } catch {
      return res.status(503).json({ success: false, code: "NCC_CARD_UNAVAILABLE", error: "NCC card service is temporarily unavailable." });
    }
  });
  return router;
}
module.exports = { createNccCardRouter };
