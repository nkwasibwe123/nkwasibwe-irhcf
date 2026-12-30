"use strict";
const crypto = require("node:crypto");
const express = require("express");

async function ensureNccCardSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ncc_member_cards (
      id UUID PRIMARY KEY,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      member_number VARCHAR(10) NOT NULL UNIQUE CHECK (member_number ~ '^25087[0-9]{5}$' OR member_number ~ '^25088[0-9]{5}$'),
      sex_code CHAR(1) NOT NULL CHECK (sex_code IN ('7','8')),
      sex_code_public_consent BOOLEAN NOT NULL DEFAULT FALSE CHECK (sex_code_public_consent = TRUE),
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked')),
      issued_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    ALTER TABLE ncc_member_cards
      ADD COLUMN IF NOT EXISTS valid_until TIMESTAMPTZ
      NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '5 years');
    CREATE TABLE IF NOT EXISTS ncc_device_bindings (
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
      device_id UUID NOT NULL UNIQUE,
      public_key_jwk JSONB NOT NULL,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','revoked')),
      enrolled_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      revoked_at TIMESTAMPTZ
    );
    CREATE TABLE IF NOT EXISTS ncc_device_challenges (
      id UUID PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      challenge_hash CHAR(64) NOT NULL,
      purpose TEXT NOT NULL CHECK (purpose IN ('enroll')),
      expires_at TIMESTAMPTZ NOT NULL,
      consumed_at TIMESTAMPTZ,
      created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
    );
    CREATE INDEX IF NOT EXISTS idx_ncc_device_challenges_user_created
      ON ncc_device_challenges(user_id, created_at DESC);
  `);
}

function createNccCardRouter({ pool, authenticateToken, checkRateLimit } = {}) {
  if (!pool || typeof authenticateToken !== "function") throw new Error("NCC card router requires pool and authentication.");
  const router = express.Router();
  const limited = (req,res,key,limit) => {
    if (typeof checkRateLimit !== "function") return false;
    const result = checkRateLimit(req,key,limit);
    if (result?.allowed === true) return false;
    res.setHeader("Retry-After",String(Math.max(1,Number(result?.retryAfter)||60)));
    res.setHeader("Cache-Control","no-store");
    res.status(429).json({success:false,code:"NCC_RATE_LIMITED"});
    return true;
  };
  const present = row => ({
    memberNumber: String(row.member_number).trim(),
    cardholderName: row.cardholder_name || "NCC MEMBER",
    status: row.status,
    issuedAt: row.issued_at,
    validThru: row.valid_until
      ? new Date(row.valid_until).toLocaleDateString("en-GB", { month: "2-digit", year: "2-digit", timeZone: "UTC" })
      : null,
    cardType: "NCC_FREE_MEMBER",
    paymentCard: false,
    realPaymentsEnabled: false
  });

  router.get("/ncc/card",authenticateToken,async(req,res)=>{
    if(limited(req,res,"ncc-card-read",60)) return;
    if(!Number.isSafeInteger(Number(req.user?.id))) return res.status(401).json({success:false,code:"AUTH_REQUIRED"});
    try {
      const q=await pool.query(`SELECT c.member_number,c.status,c.issued_at,c.valid_until,u.name AS cardholder_name
        FROM ncc_member_cards c JOIN users u ON u.id=c.user_id WHERE c.user_id=$1 LIMIT 1`,[req.user.id]);
      res.setHeader("Cache-Control","no-store");
      if(!q.rows.length) return res.status(404).json({success:false,code:"NCC_CARD_NOT_ISSUED"});
      return res.json({success:true,card:present(q.rows[0])});
    } catch(e) {
      console.error("[NCC] card read failed:",String(e?.message||e).slice(0,160));
      return res.status(503).json({success:false,code:"NCC_CARD_UNAVAILABLE"});
    }
  });

  router.post("/ncc/card/issue",authenticateToken,async(req,res)=>{
    if(limited(req,res,"ncc-card-issue",5)) return;
    if(!Number.isSafeInteger(Number(req.user?.id))) return res.status(401).json({success:false,code:"AUTH_REQUIRED"});
    if(req.body?.confirmFreeCard!==true) return res.status(400).json({success:false,code:"CONFIRM_FREE_CARD_REQUIRED"});
    const sexCode=String(req.body?.sexCode||"");
    if(!["7","8"].includes(sexCode)) return res.status(400).json({success:false,code:"SEX_CODE_REQUIRED"});
    if(req.body?.publicSexCodeConsent!==true) return res.status(400).json({success:false,code:"PUBLIC_SEX_CODE_CONSENT_REQUIRED",message:"The selected 7/8 digit reveals a sex category on a shareable card number. Confirm explicit consent or do not issue."});
    for(let attempt=0;attempt<20;attempt++){
      const number="2508"+sexCode+String(crypto.randomInt(0,100000)).padStart(5,"0");
      try{
        const q=await pool.query(`INSERT INTO ncc_member_cards(id,user_id,member_number,sex_code,sex_code_public_consent)
          VALUES($1,$2,$3,$4,TRUE) ON CONFLICT(user_id) DO NOTHING
          RETURNING member_number,status,issued_at,valid_until`,[crypto.randomUUID(),req.user.id,number,sexCode]);
        if(q.rows.length){
          const p=await pool.query("SELECT name FROM users WHERE id=$1 LIMIT 1",[req.user.id]);
          return res.status(201).set("Cache-Control","no-store").json({success:true,card:present({...q.rows[0],cardholder_name:p.rows[0]?.name})});
        }
        const existing=await pool.query(`SELECT c.member_number,c.status,c.issued_at,c.valid_until,u.name AS cardholder_name
          FROM ncc_member_cards c JOIN users u ON u.id=c.user_id WHERE c.user_id=$1 LIMIT 1`,[req.user.id]);
        if(existing.rows.length) return res.set("Cache-Control","no-store").json({success:true,alreadyIssued:true,card:present(existing.rows[0])});
        // A globally colliding member number is retried; user_id conflicts are handled above.
      }catch(e){
        if(e?.code==="23505") continue;
        console.error("[NCC] card issue failed:",String(e?.message||e).slice(0,160));
        return res.status(503).json({success:false,code:"NCC_CARD_ISSUE_UNAVAILABLE"});
      }
    }
    return res.status(503).json({success:false,code:"NCC_NUMBER_RETRY_REQUIRED"});
  });
  return router;
}
module.exports={ensureNccCardSchema,createNccCardRouter};
