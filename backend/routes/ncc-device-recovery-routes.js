"use strict";

const express = require("express");

const SAFE_ERRORS = new Map([
  ["NCC_DEVICE_NOT_RECOVERABLE", 409],
  ["NCC_REPLACEMENT_DEVICE_MUST_DIFFER", 400],
  ["NCC_RECOVERY_REQUEST_INVALID", 404],
  ["NCC_RECOVERY_COOLDOWN_ACTIVE", 409],
  ["NCC_RECOVERY_REQUEST_EXPIRED", 410],
  ["NCC_REPLACEMENT_DEVICE_PROOF_INVALID", 401],
  ["NCC_RECOVERY_CODE_INVALID", 401],
  ["NCC_IDENTITY_PROOF_INVALID", 401],
  ["NCC_DEVICE_BINDING_CONFLICT", 409]
]);

function createNccDeviceRecoveryRouter({ recovery, googleProof, authenticateToken, checkRateLimit } = {}) {
  if (!recovery || typeof recovery.begin !== "function" || typeof recovery.complete !== "function") {
    throw new TypeError("NCC device recovery service is required.");
  }
  if (typeof authenticateToken !== "function" || typeof checkRateLimit !== "function") {
    throw new TypeError("Authentication and rate limiting are required.");
  }
  const router = express.Router();

  function limit(key, max) {
    return (req, res, next) => {
      const result = checkRateLimit(req, key, max);
      if (result?.allowed === true) return next();
      res.set("Cache-Control", "no-store");
      res.set("Retry-After", String(Math.max(1, Number(result?.retryAfter) || 60)));
      return res.status(429).json({ success: false, code: "NCC_RATE_LIMITED" });
    };
  }

  function userId(req) {
    const id = Number(req.user?.id);
    return Number.isSafeInteger(id) && id > 0 ? id : null;
  }

  router.post("/begin", authenticateToken, limit("ncc-device-recovery-begin", 3), async (req, res) => {
    const id = userId(req);
    if (!id) return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
    try {
      const result = await recovery.begin({
        userId: id,
        replacementDeviceId: req.body?.replacementDeviceId,
        publicKeyJwk: req.body?.publicKey
      });
      return res.status(202).set("Cache-Control", "no-store").json({ success: true, recovery: result });
    } catch (error) {
      const status = SAFE_ERRORS.get(error?.code);
      if (status) return res.status(status).set("Cache-Control", "no-store").json({ success: false, code: error.code });
      return res.status(503).set("Cache-Control", "no-store").json({ success: false, code: "NCC_DEVICE_RECOVERY_UNAVAILABLE" });
    }
  });

  if (googleProof && typeof googleProof.begin === "function") {
    router.post("/google/begin", authenticateToken, limit("ncc-device-recovery-google-begin", 3), async (req, res) => {
      const id = userId(req);
      if (!id) return res.status(401).set("Cache-Control", "no-store").json({ success: false, code: "AUTH_REQUIRED" });
      const recoveryRequestId = req.body?.requestId;
      if (typeof recoveryRequestId !== "string" || recoveryRequestId.length > 64) {
        return res.status(400).set("Cache-Control", "no-store").json({ success: false, code: "NCC_RECOVERY_INPUT_INVALID" });
      }
      try {
        const result = await googleProof.begin({ userId: id, recoveryRequestId });
        return res.status(200).set("Cache-Control", "no-store").json({ success: true, google: result });
      } catch (error) {
        const status = SAFE_ERRORS.get(error?.code);
        if (status) return res.status(status).set("Cache-Control", "no-store").json({ success: false, code: error.code });
        if (error?.code === "NCC_OAUTH_REQUEST_INVALID") {
          return res.status(404).set("Cache-Control", "no-store").json({ success: false, code: error.code });
        }
        return res.status(503).set("Cache-Control", "no-store").json({ success: false, code: "NCC_GOOGLE_REAUTH_UNAVAILABLE" });
      }
    });
  }

  router.post("/complete", authenticateToken, limit("ncc-device-recovery-complete", 5), async (req, res) => {
    const id = userId(req);
    if (!id) return res.status(401).json({ success: false, code: "AUTH_REQUIRED" });
    const body = req.body || {};
    if (typeof body.requestId !== "string" || typeof body.challenge !== "string" ||
        typeof body.signature !== "string" || typeof body.recoveryCode !== "string" ||
        body.recoveryCode.length > 64 || body.challenge.length > 128 ||
        body.signature.length > 256 || body.requestId.length > 64 ||
        body.identityProof === undefined || body.identityProof === null) {
      return res.status(400).json({ success: false, code: "NCC_RECOVERY_INPUT_INVALID" });
    }
    try {
      const result = await recovery.complete({
        userId: id,
        requestId: body.requestId,
        challenge: body.challenge,
        signature: body.signature,
        recoveryCode: body.recoveryCode,
        identityProof: body.identityProof
      });
      return res.set("Cache-Control", "no-store").json({ success: true, recovery: result });
    } catch (error) {
      const status = SAFE_ERRORS.get(error?.code);
      if (status) return res.status(status).set("Cache-Control", "no-store").json({ success: false, code: error.code });
      return res.status(503).set("Cache-Control", "no-store").json({ success: false, code: "NCC_DEVICE_RECOVERY_UNAVAILABLE" });
    }
  });

  return router;
}

module.exports = { createNccDeviceRecoveryRouter };
