"use strict";
const crypto = require("node:crypto");
const express = require("express");
const { createNccDeviceProofMiddleware, ensureNccDeviceProofSchema } = require("../core/ncc-device-proof");

async function ensureNccCardSchema(pool) {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS ncc_member_cards (
      id UUID PRIMARY KEY,
      user_id INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
      member_number VARCHAR(10) NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active','suspended','revoked')),
      issued_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
      valid_until TIMESTAMPTZ NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '5 years')
    );
    ALTER TABLE ncc_member_cards
      ADD COLUMN IF NOT EXISTS valid_until TIMESTAMPTZ
      NOT NULL DEFAULT (CURRENT_TIMESTAMP + INTERVAL '5 years');
    -- Keep legacy columns untouched during this compatibility migration.
    -- The API no longer reads or returns sex-code fields; physical deletion
    -- belongs in a separately reviewed data migration with a backup.
    ALTER TABLE ncc_member_cards
      DROP CONSTRAINT IF EXISTS ncc_member_cards_member_number_check;
    ALTER TABLE ncc_member_cards
      DROP CONSTRAINT IF EXISTS ncc_member_cards_member_number_format;
    CREATE OR REPLACE FUNCTION ncc_validate_member_number_format()
    RETURNS TRIGGER LANGUAGE plpgsql AS $ncc_format$
    BEGIN
      IF TG_OP = 'INSERT' THEN
        IF NEW.member_number !~ '^250[0-9]{7}$' THEN
          RAISE EXCEPTION 'NCC member number must use the 250 plus seven digits format';
        END IF;
      ELSIF NEW.member_number IS DISTINCT FROM OLD.member_number THEN
        IF NEW.member_number !~ '^250[0-9]{7}$' THEN
          RAISE EXCEPTION 'NCC member number must use the 250 plus seven digits format';
        END IF;
      END IF;
      RETURN NEW;
    END
    $ncc_format$;

    DROP TRIGGER IF EXISTS ncc_member_number_format_guard ON ncc_member_cards;
    CREATE TRIGGER ncc_member_number_format_guard
      BEFORE INSERT OR UPDATE ON ncc_member_cards
      FOR EACH ROW EXECUTE FUNCTION ncc_validate_member_number_format();

    CREATE OR REPLACE FUNCTION ncc_issue_member_card(p_user_id INTEGER)
    RETURNS VOID LANGUAGE plpgsql AS $ncc_issue$
    DECLARE
      candidate TEXT;
      attempt INTEGER;
    BEGIN
      IF EXISTS (SELECT 1 FROM ncc_member_cards WHERE user_id = p_user_id) THEN
        RETURN;
      END IF;
      FOR attempt IN 1..50 LOOP
        candidate := '250' || LPAD(
          (('x' || SUBSTR(MD5(gen_random_uuid()::text), 1, 8))::bit(32)::bigint % 10000000)::text,
          7, '0'
        );
        BEGIN
          INSERT INTO ncc_member_cards(id, user_id, member_number)
          VALUES(gen_random_uuid(), p_user_id, candidate)
          ON CONFLICT (user_id) DO NOTHING;
          IF EXISTS (SELECT 1 FROM ncc_member_cards WHERE user_id = p_user_id) THEN
            RETURN;
          END IF;
        EXCEPTION WHEN unique_violation THEN
          -- Retry only when the globally unique member number collides.
          NULL;
        END;
      END LOOP;
      RAISE EXCEPTION 'NCC member number allocation exhausted for user %', p_user_id;
    END
    $ncc_issue$;

    CREATE OR REPLACE FUNCTION ncc_auto_issue_member_card_trigger()
    RETURNS TRIGGER LANGUAGE plpgsql AS $ncc_trigger$
    BEGIN
      PERFORM ncc_issue_member_card(NEW.id);
      RETURN NEW;
    END
    $ncc_trigger$;

    DROP TRIGGER IF EXISTS users_auto_issue_ncc_card ON users;
    CREATE TRIGGER users_auto_issue_ncc_card
      AFTER INSERT ON users
      FOR EACH ROW EXECUTE FUNCTION ncc_auto_issue_member_card_trigger();

    DO $ncc_backfill$
    DECLARE account_row RECORD;
    BEGIN
      FOR account_row IN
        SELECT u.id FROM users u
        WHERE NOT EXISTS (
          SELECT 1 FROM ncc_member_cards c WHERE c.user_id = u.id
        )
        ORDER BY u.id
      LOOP
        PERFORM ncc_issue_member_card(account_row.id);
      END LOOP;
    END
    $ncc_backfill$;
  `);
  await ensureNccDeviceProofSchema(pool);
}

function createNccCardRouter({ pool, authenticateToken, checkRateLimit } = {}) {
  if (!pool || typeof authenticateToken !== "function") throw new Error("NCC card router requires pool and authentication.");
  const router = express.Router();
  const requireBoundDeviceProof = createNccDeviceProofMiddleware({ pool, allowUnboundForBootstrap: true });
  const limited = (req,res,key,limit) => {
    if (typeof checkRateLimit !== "function") return false;
    const result = checkRateLimit(req,key,limit);
    if (result?.allowed === true) return false;
    res.setHeader("Retry-After",String(Math.max(1,Number(result?.retryAfter)||60)));
    res.setHeader("Cache-Control","no-store");
    res.status(429).json({success:false,code:"NCC_RATE_LIMITED"});
    return true;
  };
  const rateLimit = (key, limit) => (req, res, next) => {
    if (limited(req, res, key, limit)) return;
    return next();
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


  // Device enrollment proves possession of a P-256 private key. The private key
  // remains in the browser/device; only its public JWK is stored by the server.
  router.post("/ncc/device/challenge",authenticateToken,async(req,res)=>{
    if(limited(req,res,"ncc-device-challenge",5)) return;
    const userId=Number(req.user?.id);
    if(!Number.isSafeInteger(userId)||userId<=0) return res.status(401).json({success:false,code:"AUTH_REQUIRED"});
    try {
      const existing=await pool.query("SELECT status FROM ncc_device_bindings WHERE user_id=$1 LIMIT 1",[userId]);
      if(existing.rows.some(row=>row.status==="active")) return res.status(409).json({success:false,code:"NCC_DEVICE_ALREADY_BOUND"});
      const challengeId=crypto.randomUUID();
      const challenge=crypto.randomBytes(32).toString("base64url");
      const challengeHash=crypto.createHash("sha256").update(challenge,"utf8").digest("hex");
      await pool.query(`INSERT INTO ncc_device_challenges(id,user_id,challenge_hash,purpose,expires_at)
        VALUES($1,$2,$3,'enroll',CURRENT_TIMESTAMP + INTERVAL '5 minutes')`,[challengeId,userId,challengeHash]);
      return res.set("Cache-Control","no-store").json({success:true,challengeId,challenge,expiresInSeconds:300,algorithm:"ECDSA-P256-SHA256"});
    } catch(error) {
      console.error("[NCC] device challenge failed:",String(error?.message||error).slice(0,160));
      return res.status(503).json({success:false,code:"NCC_DEVICE_ENROLLMENT_UNAVAILABLE"});
    }
  });

  router.post("/ncc/device/enroll",authenticateToken,async(req,res)=>{
    if(limited(req,res,"ncc-device-enroll",3)) return;
    const userId=Number(req.user?.id);
    if(!Number.isSafeInteger(userId)||userId<=0) return res.status(401).json({success:false,code:"AUTH_REQUIRED"});
    const challengeId=String(req.body?.challengeId||"");
    const challenge=String(req.body?.challenge||"");
    const signature=String(req.body?.signature||"");
    const jwk=req.body?.publicKey;
    if(!/^[0-9a-f-]{36}$/i.test(challengeId)||!challenge||challenge.length>128||
       !/^[A-Za-z0-9_-]{80,100}$/.test(signature)||
       !jwk||jwk.kty!=="EC"||jwk.crv!=="P-256"||
       typeof jwk.x!=="string"||typeof jwk.y!=="string"||
       !/^[A-Za-z0-9_-]{43}$/.test(jwk.x)||!/^[A-Za-z0-9_-]{43}$/.test(jwk.y)||
       Object.keys(jwk).some(key=>!["kty","crv","x","y","ext","key_ops"].includes(key))) {
      return res.status(400).json({success:false,code:"NCC_DEVICE_PROOF_INVALID"});
    }
    try {
      const challengeHash=crypto.createHash("sha256").update(challenge,"utf8").digest("hex");
      const pending=await pool.query(`UPDATE ncc_device_challenges SET consumed_at=CURRENT_TIMESTAMP
        WHERE id=$1 AND user_id=$2 AND purpose='enroll' AND challenge_hash=$3
          AND consumed_at IS NULL AND expires_at>CURRENT_TIMESTAMP
        RETURNING id`,[challengeId,userId,challengeHash]);
      if(!pending.rows.length) return res.status(401).json({success:false,code:"NCC_DEVICE_CHALLENGE_INVALID_OR_EXPIRED"});
      let publicKey;
      try { publicKey=crypto.createPublicKey({key:jwk,format:"jwk"}); }
      catch { return res.status(400).json({success:false,code:"NCC_DEVICE_PUBLIC_KEY_INVALID"}); }
      let valid=false;
      try {
        valid=crypto.verify("sha256",Buffer.from(challenge,"utf8"),
          {key:publicKey,dsaEncoding:"ieee-p1363"},Buffer.from(signature,"base64url"));
      } catch { valid=false; }
      if(!valid) return res.status(401).json({success:false,code:"NCC_DEVICE_SIGNATURE_INVALID"});
      const deviceId=crypto.randomUUID();
      const saved=await pool.query(`INSERT INTO ncc_device_bindings(user_id,device_id,public_key_jwk,status)
        VALUES($1,$2,$3::jsonb,'active') ON CONFLICT(user_id) DO NOTHING RETURNING device_id,enrolled_at`,
        [userId,deviceId,JSON.stringify({kty:"EC",crv:"P-256",x:jwk.x,y:jwk.y,ext:true,key_ops:["verify"]})]);
      if(!saved.rows.length) return res.status(409).json({success:false,code:"NCC_DEVICE_ALREADY_BOUND",message:"A device is already enrolled. Verified recovery is required before replacement."});
      return res.status(201).set("Cache-Control","no-store").json({
        success:true,device:{deviceId:saved.rows[0].device_id,status:"active",enrolledAt:saved.rows[0].enrolled_at},
        enforcement:"CARD_API_DEVICE_BOUND",
        message:"NCC card read and issue requests now require this device signature. NCC social and communication endpoints also require the enrolled device signature."
      });
    } catch(error) {
      console.error("[NCC] device enrollment failed:",String(error?.message||error).slice(0,160));
      return res.status(503).json({success:false,code:"NCC_DEVICE_ENROLLMENT_UNAVAILABLE"});
    }
  });

  router.get("/ncc/device/status",authenticateToken,async(req,res)=>{
    const userId=Number(req.user?.id);
    if(!Number.isSafeInteger(userId)||userId<=0) return res.status(401).json({success:false,code:"AUTH_REQUIRED"});
    try {
      const result=await pool.query("SELECT device_id,status,enrolled_at,revoked_at FROM ncc_device_bindings WHERE user_id=$1 LIMIT 1",[userId]);
      res.set("Cache-Control","no-store");
      if(!result.rows.length) return res.json({success:true,bound:false,enforcement:"NOT_ENABLED"});
      const row=result.rows[0];
      return res.json({success:true,bound:row.status==="active",device:{deviceId:row.device_id,status:row.status,enrolledAt:row.enrolled_at,revokedAt:row.revoked_at},enforcement:"CARD_API_DEVICE_BOUND"});
    } catch(error) {
      console.error("[NCC] device status failed:",String(error?.message||error).slice(0,160));
      return res.status(503).json({success:false,code:"NCC_DEVICE_STATUS_UNAVAILABLE"});
    }
  });

  router.get("/ncc/card",authenticateToken,rateLimit("ncc-card-read",60),requireBoundDeviceProof,async(req,res)=>{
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

  router.post("/ncc/card/issue",authenticateToken,rateLimit("ncc-card-issue",5),requireBoundDeviceProof,async(req,res)=>{
    const userId=Number(req.user?.id);
    if(!Number.isSafeInteger(userId)||userId<=0) return res.status(401).json({success:false,code:"AUTH_REQUIRED"});
    try {
      await pool.query("SELECT ncc_issue_member_card($1)",[userId]);
      const existing=await pool.query(`SELECT c.member_number,c.status,c.issued_at,c.valid_until,u.name AS cardholder_name
        FROM ncc_member_cards c JOIN users u ON u.id=c.user_id WHERE c.user_id=$1 LIMIT 1`,[userId]);
      if(!existing.rows.length) return res.status(503).json({success:false,code:"NCC_CARD_ISSUE_UNAVAILABLE"});
      return res.set("Cache-Control","no-store").json({success:true,alreadyIssued:true,card:present(existing.rows[0])});
    } catch(error) {
      console.error("[NCC] idempotent card ensure failed:",String(error?.message||error).slice(0,160));
      return res.status(503).json({success:false,code:"NCC_CARD_ISSUE_UNAVAILABLE"});
    }
  });
  return router;
}
module.exports={ensureNccCardSchema,createNccCardRouter};
) NOT VALID;

    CREATE OR REPLACE FUNCTION ncc_issue_member_card(p_user_id INTEGER)
    RETURNS VOID LANGUAGE plpgsql AS $ncc_issue$
    DECLARE
      candidate TEXT;
      attempt INTEGER;
    BEGIN
      IF EXISTS (SELECT 1 FROM ncc_member_cards WHERE user_id = p_user_id) THEN
        RETURN;
      END IF;
      FOR attempt IN 1..50 LOOP
        candidate := '250' || LPAD(
          (('x' || SUBSTR(MD5(gen_random_uuid()::text), 1, 8))::bit(32)::bigint % 10000000)::text,
          7, '0'
        );
        BEGIN
          INSERT INTO ncc_member_cards(id, user_id, member_number)
          VALUES(gen_random_uuid(), p_user_id, candidate)
          ON CONFLICT (user_id) DO NOTHING;
          IF EXISTS (SELECT 1 FROM ncc_member_cards WHERE user_id = p_user_id) THEN
            RETURN;
          END IF;
        EXCEPTION WHEN unique_violation THEN
          -- Retry only when the globally unique member number collides.
          NULL;
        END;
      END LOOP;
      RAISE EXCEPTION 'NCC member number allocation exhausted for user %', p_user_id;
    END
    $ncc_issue$;

    CREATE OR REPLACE FUNCTION ncc_auto_issue_member_card_trigger()
    RETURNS TRIGGER LANGUAGE plpgsql AS $ncc_trigger$
    BEGIN
      PERFORM ncc_issue_member_card(NEW.id);
      RETURN NEW;
    END
    $ncc_trigger$;

    DROP TRIGGER IF EXISTS users_auto_issue_ncc_card ON users;
    CREATE TRIGGER users_auto_issue_ncc_card
      AFTER INSERT ON users
      FOR EACH ROW EXECUTE FUNCTION ncc_auto_issue_member_card_trigger();

    DO $ncc_backfill$
    DECLARE account_row RECORD;
    BEGIN
      FOR account_row IN
        SELECT u.id FROM users u
        WHERE NOT EXISTS (
          SELECT 1 FROM ncc_member_cards c WHERE c.user_id = u.id
        )
        ORDER BY u.id
      LOOP
        PERFORM ncc_issue_member_card(account_row.id);
      END LOOP;
    END
    $ncc_backfill$;
  `);
  await ensureNccDeviceProofSchema(pool);
}

function createNccCardRouter({ pool, authenticateToken, checkRateLimit } = {}) {
  if (!pool || typeof authenticateToken !== "function") throw new Error("NCC card router requires pool and authentication.");
  const router = express.Router();
  const requireBoundDeviceProof = createNccDeviceProofMiddleware({ pool, allowUnboundForBootstrap: true });
  const limited = (req,res,key,limit) => {
    if (typeof checkRateLimit !== "function") return false;
    const result = checkRateLimit(req,key,limit);
    if (result?.allowed === true) return false;
    res.setHeader("Retry-After",String(Math.max(1,Number(result?.retryAfter)||60)));
    res.setHeader("Cache-Control","no-store");
    res.status(429).json({success:false,code:"NCC_RATE_LIMITED"});
    return true;
  };
  const rateLimit = (key, limit) => (req, res, next) => {
    if (limited(req, res, key, limit)) return;
    return next();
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


  // Device enrollment proves possession of a P-256 private key. The private key
  // remains in the browser/device; only its public JWK is stored by the server.
  router.post("/ncc/device/challenge",authenticateToken,async(req,res)=>{
    if(limited(req,res,"ncc-device-challenge",5)) return;
    const userId=Number(req.user?.id);
    if(!Number.isSafeInteger(userId)||userId<=0) return res.status(401).json({success:false,code:"AUTH_REQUIRED"});
    try {
      const existing=await pool.query("SELECT status FROM ncc_device_bindings WHERE user_id=$1 LIMIT 1",[userId]);
      if(existing.rows.some(row=>row.status==="active")) return res.status(409).json({success:false,code:"NCC_DEVICE_ALREADY_BOUND"});
      const challengeId=crypto.randomUUID();
      const challenge=crypto.randomBytes(32).toString("base64url");
      const challengeHash=crypto.createHash("sha256").update(challenge,"utf8").digest("hex");
      await pool.query(`INSERT INTO ncc_device_challenges(id,user_id,challenge_hash,purpose,expires_at)
        VALUES($1,$2,$3,'enroll',CURRENT_TIMESTAMP + INTERVAL '5 minutes')`,[challengeId,userId,challengeHash]);
      return res.set("Cache-Control","no-store").json({success:true,challengeId,challenge,expiresInSeconds:300,algorithm:"ECDSA-P256-SHA256"});
    } catch(error) {
      console.error("[NCC] device challenge failed:",String(error?.message||error).slice(0,160));
      return res.status(503).json({success:false,code:"NCC_DEVICE_ENROLLMENT_UNAVAILABLE"});
    }
  });

  router.post("/ncc/device/enroll",authenticateToken,async(req,res)=>{
    if(limited(req,res,"ncc-device-enroll",3)) return;
    const userId=Number(req.user?.id);
    if(!Number.isSafeInteger(userId)||userId<=0) return res.status(401).json({success:false,code:"AUTH_REQUIRED"});
    const challengeId=String(req.body?.challengeId||"");
    const challenge=String(req.body?.challenge||"");
    const signature=String(req.body?.signature||"");
    const jwk=req.body?.publicKey;
    if(!/^[0-9a-f-]{36}$/i.test(challengeId)||!challenge||challenge.length>128||
       !/^[A-Za-z0-9_-]{80,100}$/.test(signature)||
       !jwk||jwk.kty!=="EC"||jwk.crv!=="P-256"||
       typeof jwk.x!=="string"||typeof jwk.y!=="string"||
       !/^[A-Za-z0-9_-]{43}$/.test(jwk.x)||!/^[A-Za-z0-9_-]{43}$/.test(jwk.y)||
       Object.keys(jwk).some(key=>!["kty","crv","x","y","ext","key_ops"].includes(key))) {
      return res.status(400).json({success:false,code:"NCC_DEVICE_PROOF_INVALID"});
    }
    try {
      const challengeHash=crypto.createHash("sha256").update(challenge,"utf8").digest("hex");
      const pending=await pool.query(`UPDATE ncc_device_challenges SET consumed_at=CURRENT_TIMESTAMP
        WHERE id=$1 AND user_id=$2 AND purpose='enroll' AND challenge_hash=$3
          AND consumed_at IS NULL AND expires_at>CURRENT_TIMESTAMP
        RETURNING id`,[challengeId,userId,challengeHash]);
      if(!pending.rows.length) return res.status(401).json({success:false,code:"NCC_DEVICE_CHALLENGE_INVALID_OR_EXPIRED"});
      let publicKey;
      try { publicKey=crypto.createPublicKey({key:jwk,format:"jwk"}); }
      catch { return res.status(400).json({success:false,code:"NCC_DEVICE_PUBLIC_KEY_INVALID"}); }
      let valid=false;
      try {
        valid=crypto.verify("sha256",Buffer.from(challenge,"utf8"),
          {key:publicKey,dsaEncoding:"ieee-p1363"},Buffer.from(signature,"base64url"));
      } catch { valid=false; }
      if(!valid) return res.status(401).json({success:false,code:"NCC_DEVICE_SIGNATURE_INVALID"});
      const deviceId=crypto.randomUUID();
      const saved=await pool.query(`INSERT INTO ncc_device_bindings(user_id,device_id,public_key_jwk,status)
        VALUES($1,$2,$3::jsonb,'active') ON CONFLICT(user_id) DO NOTHING RETURNING device_id,enrolled_at`,
        [userId,deviceId,JSON.stringify({kty:"EC",crv:"P-256",x:jwk.x,y:jwk.y,ext:true,key_ops:["verify"]})]);
      if(!saved.rows.length) return res.status(409).json({success:false,code:"NCC_DEVICE_ALREADY_BOUND",message:"A device is already enrolled. Verified recovery is required before replacement."});
      return res.status(201).set("Cache-Control","no-store").json({
        success:true,device:{deviceId:saved.rows[0].device_id,status:"active",enrolledAt:saved.rows[0].enrolled_at},
        enforcement:"CARD_API_DEVICE_BOUND",
        message:"NCC card read and issue requests now require this device signature. NCC social and communication endpoints also require the enrolled device signature."
      });
    } catch(error) {
      console.error("[NCC] device enrollment failed:",String(error?.message||error).slice(0,160));
      return res.status(503).json({success:false,code:"NCC_DEVICE_ENROLLMENT_UNAVAILABLE"});
    }
  });

  router.get("/ncc/device/status",authenticateToken,async(req,res)=>{
    const userId=Number(req.user?.id);
    if(!Number.isSafeInteger(userId)||userId<=0) return res.status(401).json({success:false,code:"AUTH_REQUIRED"});
    try {
      const result=await pool.query("SELECT device_id,status,enrolled_at,revoked_at FROM ncc_device_bindings WHERE user_id=$1 LIMIT 1",[userId]);
      res.set("Cache-Control","no-store");
      if(!result.rows.length) return res.json({success:true,bound:false,enforcement:"NOT_ENABLED"});
      const row=result.rows[0];
      return res.json({success:true,bound:row.status==="active",device:{deviceId:row.device_id,status:row.status,enrolledAt:row.enrolled_at,revokedAt:row.revoked_at},enforcement:"CARD_API_DEVICE_BOUND"});
    } catch(error) {
      console.error("[NCC] device status failed:",String(error?.message||error).slice(0,160));
      return res.status(503).json({success:false,code:"NCC_DEVICE_STATUS_UNAVAILABLE"});
    }
  });

  router.get("/ncc/card",authenticateToken,rateLimit("ncc-card-read",60),requireBoundDeviceProof,async(req,res)=>{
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

  router.post("/ncc/card/issue",authenticateToken,rateLimit("ncc-card-issue",5),requireBoundDeviceProof,async(req,res)=>{
    const userId=Number(req.user?.id);
    if(!Number.isSafeInteger(userId)||userId<=0) return res.status(401).json({success:false,code:"AUTH_REQUIRED"});
    try {
      await pool.query("SELECT ncc_issue_member_card($1)",[userId]);
      const existing=await pool.query(`SELECT c.member_number,c.status,c.issued_at,c.valid_until,u.name AS cardholder_name
        FROM ncc_member_cards c JOIN users u ON u.id=c.user_id WHERE c.user_id=$1 LIMIT 1`,[userId]);
      if(!existing.rows.length) return res.status(503).json({success:false,code:"NCC_CARD_ISSUE_UNAVAILABLE"});
      return res.set("Cache-Control","no-store").json({success:true,alreadyIssued:true,card:present(existing.rows[0])});
    } catch(error) {
      console.error("[NCC] idempotent card ensure failed:",String(error?.message||error).slice(0,160));
      return res.status(503).json({success:false,code:"NCC_CARD_ISSUE_UNAVAILABLE"});
    }
  });
  return router;
}
module.exports={ensureNccCardSchema,createNccCardRouter};
