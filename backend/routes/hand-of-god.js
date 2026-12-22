"use strict";

const express = require("express");
const { buildCreatorVenturePlan } = require("../core/creator-business-autopilot");

const MAX_TEXT = 4000;
const STATES = new Set(["great", "good", "okay", "stressed", "sad", "anxious", "angry", "overwhelmed", "unsafe", "other"]);
const AREAS = new Set(["wellbeing", "work", "study", "relationships", "finances", "safety", "health", "daily_life", "other"]);

function cleanText(value, max = MAX_TEXT) {
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function createHandOfGodRouter({ pool, authenticateToken, getTaskEngine } = {}) {
  if (!pool?.query || typeof authenticateToken !== "function") {
    throw new Error("Hand of God requires a database pool and authentication middleware.");
  }

  const router = express.Router();
  let schemaPromise;

  async function ensureSchema() {
    if (!schemaPromise) {
      schemaPromise = (async () => {
        await pool.query(`
          CREATE TABLE IF NOT EXISTS hand_of_god_profiles (
            user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
            goals JSONB NOT NULL DEFAULT '[]'::jsonb,
            preferences JSONB NOT NULL DEFAULT '{}'::jsonb,
            consent JSONB NOT NULL DEFAULT '{}'::jsonb,
            support_notes TEXT NOT NULL DEFAULT '',
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
          )
        `);
        await pool.query(`
          CREATE TABLE IF NOT EXISTS hand_of_god_checkins (
            id BIGSERIAL PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            mood TEXT NOT NULL,
            note TEXT NOT NULL DEFAULT '',
            needs JSONB NOT NULL DEFAULT '[]'::jsonb,
            safety_flag BOOLEAN NOT NULL DEFAULT FALSE,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
          )
        `);
        await pool.query("CREATE INDEX IF NOT EXISTS idx_hog_checkins_user_created ON hand_of_god_checkins(user_id, created_at DESC)");
        await pool.query(`
          CREATE TABLE IF NOT EXISTS hand_of_god_ventures (
            id BIGSERIAL PRIMARY KEY,
            user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
            platform TEXT NOT NULL,
            venture_name TEXT NOT NULL,
            status TEXT NOT NULL,
            plan JSONB NOT NULL,
            created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
            updated_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP
          )
        `);
        await pool.query("CREATE INDEX IF NOT EXISTS idx_hog_ventures_user_created ON hand_of_god_ventures(user_id, created_at DESC)");
      })().catch(error => {
        schemaPromise = null;
        throw error;
      });
    }
    return schemaPromise;
  }

  router.use(authenticateToken, async (req, res, next) => {
    try {
      await ensureSchema();
      next();
    } catch (error) {
      console.error("[HAND_OF_GOD] Schema unavailable:", String(error?.message || error).slice(0, 240));
      res.status(503).json({ success: false, code: "HAND_OF_GOD_STORAGE_UNAVAILABLE", error: "Personal support storage is temporarily unavailable." });
    }
  });

  router.post("/ventures/creator", async (req, res) => {
    try {
      const plan = buildCreatorVenturePlan({
        userId: req.user.id,
        platform: req.body?.platform,
        ventureName: req.body?.ventureName,
        niche: req.body?.niche,
        audience: req.body?.audience,
        language: req.body?.language,
        region: req.body?.region,
        channelIntent: req.body?.channelIntent,
        publishingCadence: req.body?.publishingCadence
      });
      const result = await pool.query(
        `INSERT INTO hand_of_god_ventures (user_id,platform,venture_name,status,plan)
         VALUES ($1,$2,$3,$4,$5::jsonb)
         RETURNING id,platform,venture_name,status,plan,created_at,updated_at`,
        [req.user.id, plan.platform, plan.ventureName, plan.status, JSON.stringify(plan)]
      );
      res.status(201).json({ success: true, venture: result.rows[0] });
    } catch (error) {
      const message = String(error?.message || error);
      const invalid = /required|not enabled|must be/.test(message);
      res.status(invalid ? 400 : 500).json({
        success: false,
        code: invalid ? "INVALID_CREATOR_VENTURE" : "CREATOR_VENTURE_CREATE_FAILED",
        error: invalid ? message : "Could not create this creator venture."
      });
    }
  });

  router.get("/ventures", async (req, res) => {
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit) || 20)));
    try {
      const result = await pool.query(
        `SELECT id,platform,venture_name,status,plan,created_at,updated_at
         FROM hand_of_god_ventures WHERE user_id=$1
         ORDER BY created_at DESC LIMIT $2`,
        [req.user.id, limit]
      );
      res.json({ success: true, ventures: result.rows });
    } catch (error) {
      console.error("[HAND_OF_GOD] Creator ventures list failed:", String(error?.message || error).slice(0, 240));
      res.status(500).json({ success: false, code: "CREATOR_VENTURES_LIST_FAILED", error: "Could not load creator ventures." });
    }
  });

  router.get("/overview", async (req, res) => {
    try {
      const [profile, latest] = await Promise.all([
        pool.query("SELECT goals,preferences,consent,support_notes,updated_at FROM hand_of_god_profiles WHERE user_id=$1", [req.user.id]),
        pool.query("SELECT id,mood,note,needs,safety_flag,created_at FROM hand_of_god_checkins WHERE user_id=$1 ORDER BY created_at DESC LIMIT 1", [req.user.id])
      ]);
      res.json({ success: true, profile: profile.rows[0] || null, latestCheckIn: latest.rows[0] || null,
        capabilities: ["user-directed wellbeing check-ins", "goal and routine support", "work and study planning", "consent-based personal context", "safety guidance and escalation prompts", "user-approved device and account actions", "creator venture planning and multi-agent content workflows"],
        boundaries: { emotionInference: false, covertMonitoring: false, externalContactWithoutApproval: false, financialOrLegalCommitmentsWithoutApproval: false, emergencyDispatch: false }
      });
    } catch (error) {
      console.error("[HAND_OF_GOD] Overview failed:", String(error?.message || error).slice(0, 240));
      res.status(500).json({ success: false, code: "HAND_OF_GOD_OVERVIEW_FAILED", error: "Could not load your personal support overview." });
    }
  });

  router.put("/profile", async (req, res) => {
    const goals = Array.isArray(req.body?.goals) ? req.body.goals.slice(0, 30).map(x => cleanText(x, 300)).filter(Boolean) : [];
    const rawPreferences = req.body?.preferences && typeof req.body.preferences === "object" && !Array.isArray(req.body.preferences) ? req.body.preferences : {};
    const preferences = {
      language: cleanText(rawPreferences.language, 80) || "Auto",
      communicationStyle: ["clear", "encouraging", "detailed", "brief"].includes(rawPreferences.communicationStyle) ? rawPreferences.communicationStyle : "clear",
      routine: cleanText(rawPreferences.routine, 3000)
    };
    const consent = {
      personalization: req.body?.consent?.personalization === true
    };
    const supportNotes = cleanText(req.body?.supportNotes, 4000);
    try {
      const result = await pool.query(`
        INSERT INTO hand_of_god_profiles (user_id,goals,preferences,consent,support_notes)
        VALUES ($1,$2::jsonb,$3::jsonb,$4::jsonb,$5)
        ON CONFLICT (user_id) DO UPDATE SET goals=EXCLUDED.goals,preferences=EXCLUDED.preferences,
          consent=EXCLUDED.consent,support_notes=EXCLUDED.support_notes,updated_at=CURRENT_TIMESTAMP
        RETURNING goals,preferences,consent,support_notes,updated_at
      `, [req.user.id, JSON.stringify(goals), JSON.stringify(preferences), JSON.stringify(consent), supportNotes]);
      res.json({ success: true, profile: result.rows[0] });
    } catch (error) {
      console.error("[HAND_OF_GOD] Profile save failed:", String(error?.message || error).slice(0, 240));
      res.status(500).json({ success: false, code: "HAND_OF_GOD_PROFILE_SAVE_FAILED", error: "Could not save your personal preferences." });
    }
  });

  router.post("/check-ins", async (req, res) => {
    const mood = cleanText(req.body?.mood, 30).toLowerCase();
    const note = cleanText(req.body?.note);
    const needs = Array.isArray(req.body?.needs) ? [...new Set(req.body.needs.map(x => cleanText(x, 40).toLowerCase()).filter(x => AREAS.has(x)))].slice(0, 10) : [];
    if (!STATES.has(mood)) return res.status(400).json({ success: false, code: "INVALID_MOOD", error: "Choose a supported mood value." });
    const safetyFlag = req.body?.safetyFlag === true;
    try {
      const result = await pool.query(
        "INSERT INTO hand_of_god_checkins (user_id,mood,note,needs,safety_flag) VALUES ($1,$2,$3,$4::jsonb,$5) RETURNING id,mood,note,needs,safety_flag,created_at",
        [req.user.id, mood, note, JSON.stringify(needs), safetyFlag]
      );
      res.status(201).json({ success: true, checkIn: result.rows[0],
        safetyGuidance: safetyFlag ? "If you are in immediate danger, move to a safer place if possible and contact local emergency services or a trusted person now. Hand of God cannot dispatch emergency responders." : null
      });
    } catch (error) {
      console.error("[HAND_OF_GOD] Check-in failed:", String(error?.message || error).slice(0, 240));
      res.status(500).json({ success: false, code: "HAND_OF_GOD_CHECKIN_FAILED", error: "Could not save this check-in." });
    }
  });

  router.get("/check-ins", async (req, res) => {
    const limit = Math.min(100, Math.max(1, Math.trunc(Number(req.query.limit) || 20)));
    try {
      const result = await pool.query(
        "SELECT id,mood,note,needs,safety_flag,created_at FROM hand_of_god_checkins WHERE user_id=$1 ORDER BY created_at DESC LIMIT $2",
        [req.user.id, limit]
      );
      res.json({ success: true, checkIns: result.rows });
    } catch (error) {
      console.error("[HAND_OF_GOD] Check-in history failed:", String(error?.message || error).slice(0, 240));
      res.status(500).json({ success: false, code: "HAND_OF_GOD_HISTORY_FAILED", error: "Could not load check-in history." });
    }
  });

  router.post("/support/plan", async (req, res) => {
    const area = cleanText(req.body?.area, 40).toLowerCase();
    const situation = cleanText(req.body?.situation);
    const desiredOutcome = cleanText(req.body?.desiredOutcome, 1500);
    if (!AREAS.has(area) || !situation) return res.status(400).json({ success: false, code: "SUPPORT_CONTEXT_REQUIRED", error: "A valid support area and situation are required." });

    let engine;
    try {
      engine = typeof getTaskEngine === "function" ? getTaskEngine() : null;
    } catch (error) {
      console.error("[HAND_OF_GOD] Task engine lookup failed:", String(error?.message || error).slice(0, 240));
    }
    if (!engine || typeof engine.createTask !== "function") {
      return res.status(503).json({
        success: false,
        code: "SUPPORT_ORCHESTRATION_UNAVAILABLE",
        error: "The IRHCF task engine is not available. Your support request was not queued."
      });
    }

    const task = [
      "HAND OF GOD SUPPORT REQUEST",
      "Create a practical, step-by-step support plan. Treat the user's situation as context, not as permission to take external actions.",
      "Support area: " + area,
      "User situation: " + situation,
      desiredOutcome ? "Desired outcome: " + desiredOutcome : "",
      "Do not contact people, access accounts, change devices, spend money, or make commitments without separate explicit user approval.",
      "If there is immediate danger or urgent medical need, advise the user to contact local emergency services or a trusted person directly."
    ].filter(Boolean).join("\n\n");

    try {
      const created = await engine.createTask({
        userId: req.user.id,
        task,
        metadata: {
          source: "hand_of_god_support",
          supportArea: area,
          requiresUserApprovalForExternalActions: true
        }
      });
      return res.status(202).json({
        success: true,
        queued: true,
        task: {
          id: created.id,
          status: created.status,
          progress: Number(created.progress) || 0
        },
        request: { area, situation, desiredOutcome },
        safety: "For immediate danger or urgent medical needs, contact local emergency services or a trusted person directly."
      });
    } catch (error) {
      console.error("[HAND_OF_GOD] Support task queue failed:", String(error?.message || error).slice(0, 240));
      return res.status(503).json({
        success: false,
        code: error?.code || "SUPPORT_TASK_QUEUE_FAILED",
        error: "The support request could not be queued. No external action was taken."
      });
    }
  });

  return router;
}

module.exports = { createHandOfGodRouter, cleanText, STATES, AREAS };
