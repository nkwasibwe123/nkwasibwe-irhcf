"use strict";
const crypto = require("node:crypto");
const express = require("express");

const COUNTRY_PREFIX = "250";
const SUFFIX_SPACE = 10_000_000;
const MAX_ALLOCATION_ATTEMPTS = 12;

async function ensureNccMemberCardSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ncc_member_cards (
      id UUID PRIMARY KEY,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      member_number CHAR(10) NOT NULL UNIQUE
        CHECK (member_number ~ '^250[0-9]{7}$'),
      status TEXT NOT NULL DEFAULT 'active'
        CHECK (status IN ('active', 'suspended', 'revoked')),
      issued_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ncc_member_cards_status_issued
      ON ncc_member_cards(status, issued_at DESC);
  `);
}

function createNccMemberCardRouter({ pool, authenticateToken, checkRateLimit } = {}) {
  if (!pool || typeof authenticateToken !== "function") {
    throw new Error("NCC member-card router requires a database pool and authentication middleware.");
  }
  const router = express.Router();

  function limited(req, res, namespace, limit) {
    if (typeof checkRateLimit !== "function") return false;
    const result = checkRateLimit(req, namespace, limit);
    if (result?.allowed === true) return false;
    const retryAfter = Math.max(1, Math.min(3600, Number(result?.retryAfter) || 60));
    res.setHeader("Retry-After", String(retryAfter));
    res.setHeader("Cache-Control", "no-store");
    res.status(429).json({ success: false, code: "NCC_RATE_LIMITED", retryAfter });
    return true;
  }

  function userId(req) {
    const id = Number(req.user?.id);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  function serialize(row) {
    return {
      memberNumber: String(row.member_number).trim(),
      cardholderName: row.cardholder_name,
      status: row.status,
      issuedAt: row.issued_at,
      memberSinceYear: new Date(row.issued_at).getUTCFullYear(),
      cardType: "NCC_FREE_MEMBER",
      paymentCard: false,
      realPaymentsEnabled: false
    };
  }

  router.get("/ncc/card", authenticateToken, async (req, res) => {
    if (limited(req, res, "ncc-card-read", 60)) return;
    const id = userId(req);
    if (!id) return res.status(401).json({ success: false, code: "AUTHENTICATED_USER_REQUIRED" });
    try {
      const result = await pool.query(
        `SELECT c.member_number,c.status,c.issued_at,u.name AS cardholder_name
         FROM ncc_member_cards c JOIN users u ON u.id=c.user_id
         WHERE c.user_id=$1 LIMIT 1`, [id]
      );
      res.setHeader("Cache-Control", "no-store");
      if (!result.rows.length) return res.status(404).json({ success: false, code: "NCC_CARD_NOT_ISSUED" });
      return res.json({ success: true, card: serialize(result.rows[0]) });
    } catch (error) {
      console.error("[NCC_CARD] Read failed:", String(error?.message || error).slice(0, 180));
      return res.status(503).json({ success: false, code: "NCC_CARD_UNAVAILABLE" });
    }
  });

  router.post("/ncc/card/issue", authenticateToken, async (req, res) => {
    if (limited(req, res, "ncc-card-issue", 5)) return;
    const id = userId(req);
    if (!id) return res.status(401).json({ success: false, code: "AUTHENTICATED_USER_REQUIRED" });
    if (req.body?.confirmFreeMemberCard !== true) {
      return res.status(400).json({ success: false, code: "NCC_CARD_CONFIRMATION_REQUIRED" });
    }

    for (let attempt = 0; attempt < MAX_ALLOCATION_ATTEMPTS; attempt += 1) {
      const memberNumber = COUNTRY_PREFIX + String(crypto.randomInt(0, SUFFIX_SPACE)).padStart(7, "0");
      try {
        const inserted = await pool.query(
          `INSERT INTO ncc_member_cards (id,user_id,member_number)
           VALUES ($1,$2,$3) ON CONFLICT (user_id) DO NOTHING
           RETURNING member_number,status,issued_at`,
          [crypto.randomUUID(), id, memberNumber]
        );
        if (!inserted.rows.length) {
          const existing = await pool.query(
            `SELECT c.member_number,c.status,c.issued_at,u.name AS cardholder_name
             FROM ncc_member_cards c JOIN users u ON u.id=c.user_id
             WHERE c.user_id=$1 LIMIT 1`, [id]
          );
          if (!existing.rows.length) return res.status(409).json({ success: false, code: "NCC_CARD_ISSUE_CONFLICT" });
          res.setHeader("Cache-Control", "no-store");
          return res.json({ success: true, alreadyIssued: true, card: serialize(existing.rows[0]) });
        }
        const profile = await pool.query("SELECT name FROM users WHERE id=$1 LIMIT 1", [id]);
        if (!profile.rows.length) return res.status(404).json({ success: false, code: "USER_NOT_FOUND" });
        const row = { ...inserted.rows[0], cardholder_name: profile.rows[0].name };
        res.setHeader("Cache-Control", "no-store");
        return res.status(201).json({
          success: true, alreadyIssued: false,
          message: "NCC free membership number issued; this is not a payment card.",
          card: serialize(row)
        });
      } catch (error) {
        if (error?.code === "23505") continue;
        console.error("[NCC_CARD] Issue failed:", String(error?.message || error).slice(0, 180));
        return res.status(503).json({ success: false, code: "NCC_CARD_ISSUE_UNAVAILABLE" });
      }
    }
    return res.status(503).json({ success: false, code: "NCC_MEMBER_NUMBER_SPACE_RETRY_REQUIRED" });
  });
  return router;
}

module.exports = { COUNTRY_PREFIX, ensureNccMemberCardSchema, createNccMemberCardRouter };
