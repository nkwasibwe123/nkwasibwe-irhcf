"use strict";

const express = require("express");
const { CAPABILITIES, SERVICE_TYPES, RUNTIMES, validateServiceSpec, classifyOperationCost } = require("../core/n-rendering-power-contracts");

function createNativeNRenderingPowerRouter({ authenticateToken, ownerDbUserId = "" } = {}) {
  if (typeof authenticateToken !== "function") throw new Error("Native N-RP requires authentication middleware.");
  const router = express.Router();
  router.use(authenticateToken, (req, res, next) => {
    res.set("Cache-Control", "no-store, max-age=0");
    if (!ownerDbUserId || String(req.user?.id || "") !== String(ownerDbUserId)) {
      return res.status(403).json({ success: false, code: "N_RP_OWNER_ONLY", error: "Native N-RP administration is restricted to the configured platform owner." });
    }
    return next();
  });
  router.get("/capabilities", (_req, res) => {
    const counts = CAPABILITIES.reduce((acc, item) => { acc[item.state] = (acc[item.state] || 0) + 1; return acc; }, {});
    return res.json({ success: true, platform: "NKWASIBWE N Rendering Power", mode: "native-control-plane-foundation", providerIndependent: true, renderComCompatibility: "separate-optional-adapter", counts, capabilities: CAPABILITIES });
  });
  router.get("/service-types", (_req, res) => res.json({ success: true, serviceTypes: SERVICE_TYPES, runtimes: RUNTIMES }));
  router.post("/services/validate", (req, res) => {
    const result = validateServiceSpec(req.body?.spec);
    return res.status(result.valid ? 200 : 400).json({ success: result.valid, ...result });
  });
  router.post("/cost-policy/check", (req, res) => {
    const result = classifyOperationCost({ costClass: req.body?.costClass, explicitlyApproved: false });
    return res.status(result.allowed ? 200 : 403).json({ success: result.allowed, ...result, policy: "zero-cost-by-default" });
  });
  return router;
}

module.exports = { createNativeNRenderingPowerRouter };