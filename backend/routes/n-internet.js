"use strict";

const express = require("express");
const net = require("node:net");
const path = require("node:path");
const { createNInternetNodeRegistry } = require("../core/n-internet-node-registry");
const { createNInternetDailyQuotaLedger } = require("../core/n-internet-daily-quota-ledger");
const { simulateNetwork } = require("../core/n-internet-network-simulator");
const { getSatelliteDetectorStatus, getSatelliteConnectorStatus } = require("../core/n-internet-satellite-adapters");
const { fetchSatelliteEphemeris } = require("../core/n-internet-satellite-ephemeris-source");
const { createSatellitePassPredictor } = require("../core/n-internet-satellite-pass-predictor");
const { evaluateGatewayReadiness } = require("../core/n-internet-gateway-readiness");

const TRANSPORT_ENV = [
  ["wireguard", "N_INTERNET_WIREGUARD_ENABLED"],
  ["quic", "N_INTERNET_QUIC_ENABLED"],
  ["mesh", "N_INTERNET_MESH_ENABLED"]
];

function flag(value) {
  return /^(1|true|yes|on)$/i.test(String(value || "").trim());
}

function configuredTransport(name, env = process.env) {
  const key = TRANSPORT_ENV.find(([transport]) => transport === name)?.[1];
  return Boolean(key && flag(env[key]));
}

function inspectGatewayUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return { configured:false, valid:false };
  try {
    const url = new URL(raw);
    const valid = url.protocol === "https:" && Boolean(url.hostname) &&
      !url.username && !url.password && !url.search && !url.hash;
    return { configured:true, valid };
  } catch {
    return { configured:true, valid:false };
  }
}

function inspectDnsResolver(value) {
  const raw = String(value || "").trim();
  if (!raw) return { configured:false, valid:false };
  if (/[\s/@?#]/.test(raw)) return { configured:true, valid:false };
  if (net.isIP(raw)) return { configured:true, valid:true };
  const bracketedIpv6 = raw.match(/^\[([0-9a-f:]+)\](?::(\d{1,5}))?$/i);
  if (bracketedIpv6) {
    const portValid = bracketedIpv6[2] === undefined ||
      (Number(bracketedIpv6[2]) >= 1 && Number(bracketedIpv6[2]) <= 65535);
    return { configured:true, valid:net.isIP(bracketedIpv6[1]) === 6 && portValid };
  }
  const match = raw.match(/^([a-z0-9.-]+)(?::(\d{1,5}))?$/i);
  if (!match) return { configured:true, valid:false };
  const host = match[1];
  const labels = host.split(".");
  const hostValid = labels.every(label => label.length >= 1 && label.length <= 63 &&
    /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/i.test(label));
  const portValid = match[2] === undefined ||
    (Number(match[2]) >= 1 && Number(match[2]) <= 65535);
  return { configured:true, valid:hostValid && portValid };
}

function inspectCacheDirectory(value) {
  const raw = String(value || "").trim();
  if (!raw) return { configured:false, valid:false };
  const segments = raw.split(/[\\/]+/);
  const valid = path.posix.isAbsolute(raw) && !segments.includes("..") && !raw.includes("\0");
  return { configured:true, valid };
}

function configurationState(result) {
  if (!result.configured) return "not_configured";
  return result.valid ? "configured_unverified" : "invalid_configuration";
}

function getNInternetStatus({ env = process.env, now = () => new Date(), workerSupervisorState = null } = {}) {
  const transports = Object.fromEntries(
    TRANSPORT_ENV.map(([name]) => [name, {
      enabled: configuredTransport(name, env),
      state: configuredTransport(name, env) ? "configured_unverified" : "not_configured",
      verified: false
    }])
  );
  const gateway = inspectGatewayUrl(env.N_INTERNET_GATEWAY_URL);
  const dns = inspectDnsResolver(env.N_INTERNET_DNS_RESOLVER);
  const cache = inspectCacheDirectory(env.N_INTERNET_CACHE_DIR);

  return {
    success: true,
    product: "Nkwasibwe N-Internet",
    schemaVersion: "1.0.0",
    checkedAt: now().toISOString(),
    overallState: "foundation_only",
    networkForwardingActive: false,
    publicInternetGateway: {
      configured: gateway.configured,
      valid: gateway.valid,
      state: configurationState(gateway),
      verified: false
    },
    privateDns: {
      configured: dns.configured,
      valid: dns.valid,
      state: configurationState(dns),
      verified: false
    },
    edgeCache: {
      configured: cache.configured,
      valid: cache.valid,
      state: configurationState(cache),
      verified: false
    },
    transports,
    processWorkers: {
      supervisorRunning: workerSupervisorState?.running === true,
      lastCheckAt: workerSupervisorState?.lastCheckAt || null,
      workers: Array.isArray(workerSupervisorState?.workers)
        ? workerSupervisorState.workers.map(worker => ({
            name: String(worker.name || ""),
            failures: Number(worker.failures) || 0,
            restarts: Number(worker.restarts) || 0,
            lastStartedAt: worker.lastStartedAt || null,
            running: worker.workerState?.running === true
          }))
        : []
    },
    phoneOffExecution: {
      durableWorkerRequired: true,
      independentlyVerified: false,
      state: "not_verified",
      reason: "The current worker supervisor runs inside the web-service process and is not proof of independent phone-off execution."
    },
    limitations: [
      "Configuration flags do not prove that a network transport is running.",
      "Worldwide connectivity requires reachable physical network infrastructure and lawful backhaul.",
      "This endpoint does not enable forwarding, create tunnels, enroll peers, or expose a public relay."
    ]
  };
}

function createNInternetRouter({
  authenticateToken,
  getStatus = getNInternetStatus,
  getWorkerSupervisorState = () => null,
  pool = null,
  ownerDbUserId = "",
  wireGuardCidr = process.env.N_INTERNET_WIREGUARD_CIDR || "",
  wireGuardServerPublicKey = process.env.N_INTERNET_WIREGUARD_SERVER_PUBLIC_KEY || "",
  wireGuardEndpoint = process.env.N_INTERNET_WIREGUARD_ENDPOINT || "",
  edgeCache = null,
  syncQueue = null,
  syncWorker = null,
  gatewayAgentStore = null,
  getGatewayReadinessEvidence = () => null
} = {}) {
  if (typeof authenticateToken !== "function") {
    throw new TypeError("N-Internet routes require authentication.");
  }
  if (typeof getStatus !== "function") {
    throw new TypeError("N-Internet status provider is required.");
  }

  const router = express.Router();
  const configuredOwnerDbUserId = /^[1-9][0-9]{0,9}$/.test(String(ownerDbUserId || "").trim())
    ? String(ownerDbUserId).trim() : "";
  const nodeRegistry = pool && configuredOwnerDbUserId
    ? createNInternetNodeRegistry(pool, { ownerUserId:configuredOwnerDbUserId, overlayCidr:wireGuardCidr, wireGuardServerPublicKey, wireGuardEndpoint })
    : null;
  const dailyQuotaLedger = pool ? createNInternetDailyQuotaLedger(pool) : null;

  function ownerOnly(req, res, next) {
    if (!configuredOwnerDbUserId || String(req.user?.id || "") !== configuredOwnerDbUserId) {
      return res.status(403).json({ success:false, code:"N_INTERNET_OWNER_REQUIRED", error:"Only the verified platform owner may manage network nodes." });
    }
    return next();
  }

  function registryOrUnavailable(res) {
    if (!nodeRegistry) {
      res.status(503).json({ success:false, code:"N_INTERNET_NODE_REGISTRY_UNAVAILABLE", error:"Verified owner identity and PostgreSQL storage are required." });
      return null;
    }
    return nodeRegistry;
  }

  function sendRegistryError(res, error) {
    const status = error?.code === "N_INTERNET_OWNER_REQUIRED" ? 403 :
      error instanceof TypeError || error instanceof RangeError ? 400 :
      error?.code === "N_INTERNET_ENROLLMENT_TOKEN_INVALID" ? 409 :
      error?.code === "N_INTERNET_NODE_KEY_ALREADY_REGISTERED" ? 409 :
      error?.code === "N_INTERNET_NODE_NOT_ACTIVE" || error?.code === "N_INTERNET_OVERLAY_SUBNET_EXHAUSTED" ? 409 : 503;
    return res.status(status).json({
      success:false,
      code:error?.code || "N_INTERNET_NODE_OPERATION_FAILED",
      error:String(error?.message || "N-Internet node operation failed.").slice(0,200)
    });
  }

  // Authenticated gateway agents may submit raw counters only; provider reconciliation
  // and quota activation remain separate, disabled operations.
  router.post("/gateway-agents/:nodeId/meters", async (req,res) => {
    const registry = registryOrUnavailable(res);
    if (!registry) return;
    const authorization = String(req.get("authorization") || "");
    const match = authorization.match(/^Bearer ([A-Za-z0-9_-]{40,60})$/);
    if (!match || !gatewayAgentStore) return res.status(401).json({ success:false, code:"N_INTERNET_GATEWAY_AGENT_AUTH_REQUIRED", error:"An approved gateway agent credential is required." });
    try {
      const node = await registry.authenticateNodeCredential(req.params.nodeId,match[1]);
      if (!node) return res.status(401).json({ success:false, code:"N_INTERNET_GATEWAY_AGENT_AUTH_INVALID", error:"Gateway agent is not approved or its credential was revoked." });
      const result = await gatewayAgentStore.record({
        gatewayId:node.node_id,
        sessionId:req.body?.sessionId,
        sequence:req.body?.sequence,
        capturedAt:req.body?.capturedAt,
        rxBytes:req.body?.rxBytes,
        txBytes:req.body?.txBytes
      });
      return res.status(202).json({ success:true, gatewayId:node.node_id, meter:result, providerReconciled:false, quotaGrantActivated:false, networkForwardingActive:false });
    } catch (error) {
      const status = error?.code === "N_INTERNET_GATEWAY_METER_REPLAY" ? 409 :
        error instanceof TypeError || error instanceof RangeError ? 400 : 503;
      return res.status(status).json({ success:false, code:error?.code || "N_INTERNET_GATEWAY_METER_REJECTED", error:String(error?.message || error).slice(0,200) });
    }
  });

  // Node heartbeats use the one-time credential issued when the owner approves a node.
  // This route intentionally precedes the user-session middleware.
  router.post("/nodes/:nodeId/heartbeat", async (req,res) => {
    const registry = registryOrUnavailable(res);
    if (!registry) return;
    const authorization = String(req.get("authorization") || "");
    const match = authorization.match(/^Bearer ([A-Za-z0-9_-]{40,60})$/);
    if (!match) return res.status(401).json({ success:false, code:"N_INTERNET_NODE_AUTH_REQUIRED", error:"A valid node heartbeat credential is required." });
    try {
      const node = await registry.heartbeatNode(req.params.nodeId,match[1]);
      if (!node) return res.status(401).json({ success:false, code:"N_INTERNET_NODE_AUTH_INVALID", error:"Node credential is invalid or the node is not active." });
      return res.json({
        success:true,nodeId:node.node_id,state:node.state,lastSeenAt:node.last_seen_at,
        networkForwardingActive:false
      });
    } catch (error) {
      return sendRegistryError(res,error);
    }
  });

  router.use(authenticateToken);

  // Owner-only software simulation. Synthetic inputs can never activate a real network.
  router.post("/lab/simulation", ownerOnly, (req,res) => {
    const body = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : {};
    const allowed = new Set(["uplink","core","ran","safety","requestedQuotaBytes"]);
    if (Object.keys(body).some(key => !allowed.has(key))) {
      return res.status(400).json({ success:false, code:"N_INTERNET_SIMULATION_INVALID_INPUT", error:"Only documented simulation fields are accepted." });
    }
    try {
      const result = simulateNetwork(body);
      return res.json({
        success:true,
        mode:"LAB_SIMULATION",
        notice:"Synthetic simulation only. This endpoint does not test live internet, transmit radio, forward packets, or grant quota.",
        result
      });
    } catch (error) {
      return res.status(400).json({ success:false, code:"N_INTERNET_SIMULATION_FAILED", error:String(error?.message || error).slice(0,200) });
    }
  });

  // Owner-only ephemeris retrieval and orbital visibility prediction.
  // The configured hostname must be explicitly allowlisted; redirects are rejected.
  // This predicts geometry only and never claims RF lock or internet service.
  router.post("/satellite/ephemeris/predict", ownerOnly, async (req,res) => {
    res.set("Cache-Control","private, no-store");
    const sourceUrl = String(process.env.N_INTERNET_SATELLITE_EPHEMERIS_SOURCE_URL || "");
    const allowedHosts = String(process.env.N_INTERNET_SATELLITE_EPHEMERIS_ALLOWED_HOSTS || "")
      .split(",").map(value => value.trim()).filter(Boolean);
    const latitudeDeg = Number(process.env.N_INTERNET_SATELLITE_OBSERVER_LAT);
    const longitudeDeg = Number(process.env.N_INTERNET_SATELLITE_OBSERVER_LON);
    if (!Number.isFinite(latitudeDeg) || !Number.isFinite(longitudeDeg)) {
      return res.status(503).json({success:false,code:"N_INTERNET_SATELLITE_OBSERVER_NOT_CONFIGURED",signalLock:false,internetLive:false});
    }
    if (latitudeDeg < -90 || latitudeDeg > 90 || longitudeDeg < -180 || longitudeDeg > 180) {
      return res.status(503).json({success:false,code:"N_INTERNET_SATELLITE_OBSERVER_INVALID",signalLock:false,internetLive:false});
    }
    try {
      const now = Date.now();
      const ephemeris = await fetchSatelliteEphemeris({
        url:sourceUrl, allowedHosts, now
      });
      if (!ephemeris.fetched || ephemeris.freshCount < 1) {
        return res.status(503).json({
          success:false,code:"N_INTERNET_SATELLITE_EPHEMERIS_UNAVAILABLE",
          ephemerisState:ephemeris.state,signalLock:false,internetLive:false
        });
      }
      const predictor = createSatellitePassPredictor({now});
      const prediction = predictor({
        records:ephemeris.records,
        observer:{latitudeDeg,longitudeDeg}
      });
      return res.json({
        success:true,
        ephemeris:{state:ephemeris.state,freshCount:ephemeris.freshCount,fetchedAt:ephemeris.fetchedAt},
        prediction,
        signalLock:false,internetLive:false,networkForwardingActive:false,
        note:"Predicted orbital visibility is not receiver detection, RF lock, satellite terminal connectivity, or live internet."
      });
    } catch (error) {
      return res.status(503).json({
        success:false,code:"N_INTERNET_SATELLITE_PREDICTION_FAILED",
        error:String(error?.message||error).slice(0,160),
        signalLock:false,internetLive:false
      });
    }
  });

  // Owner-only gateway readiness report. Evidence must come from trusted server-side telemetry.
  // This route never changes routes, starts forwarding, or activates a quota.
  router.get("/gateway/readiness", ownerOnly, (req,res) => {
    res.set("Cache-Control","private, no-store");
    try {
      const evidence = typeof getGatewayReadinessEvidence === "function" ? getGatewayReadinessEvidence() : null;
      const report = evaluateGatewayReadiness(evidence);
      return res.json({ success:true, gatewayReadiness:report });
    } catch (error) {
      return res.status(503).json({ success:false, code:"N_INTERNET_GATEWAY_READINESS_UNAVAILABLE", error:String(error?.message || error).slice(0,160), networkForwardingActive:false });
    }
  });

  // Read-only satellite integration status. No RF scan, provider login,
  // terminal control, packet forwarding or quota activation occurs here.
  router.get("/satellite/status", (req,res) => {
    res.set("Cache-Control","private, no-store");
    try {
      return res.json({
        success:true,
        detector:getSatelliteDetectorStatus(),
        connector:getSatelliteConnectorStatus(),
        internetLive:false,
        networkForwardingActive:false,
        quotaGrantActivated:false
      });
    } catch (error) {
      return res.status(503).json({success:false,code:"N_INTERNET_SATELLITE_STATUS_UNAVAILABLE",error:String(error?.message||error).slice(0,200)});
    }
  });

  router.get("/status", (req, res) => {
    try {
      return res.json(getStatus({ workerSupervisorState: getWorkerSupervisorState() }));
    } catch (error) {
      return res.status(503).json({
        success: false,
        code: "N_INTERNET_STATUS_UNAVAILABLE",
        error: String(error?.message || error).slice(0, 200)
      });
    }
  });


  router.get("/quota/me", async (req,res) => {
    if (!dailyQuotaLedger) {
      return res.status(503).json({ success:false, code:"N_INTERNET_QUOTA_LEDGER_UNAVAILABLE", error:"PostgreSQL quota ledger is unavailable." });
    }
    try {
      const quota = await dailyQuotaLedger.getAccountDailyQuota(String(req.user?.id || ""));
      return res.json({ success:true, quota });
    } catch (error) {
      return res.status(503).json({ success:false, code:"N_INTERNET_QUOTA_LOOKUP_FAILED", error:String(error?.message || error).slice(0,200) });
    }
  });

  router.get("/quota/status", ownerOnly, async (req,res) => {
    if (!dailyQuotaLedger) {
      return res.status(503).json({ success:false, code:"N_INTERNET_QUOTA_LEDGER_UNAVAILABLE", error:"PostgreSQL quota ledger is unavailable." });
    }
    try {
      return res.json({ success:true, ledger:await dailyQuotaLedger.getStatus() });
    } catch (error) {
      return res.status(503).json({ success:false, code:"N_INTERNET_QUOTA_STATUS_FAILED", error:String(error?.message || error).slice(0,200) });
    }
  });

  router.get("/sync/status", ownerOnly, async (req,res) => {
    if (!syncQueue || typeof syncQueue.status !== "function") {
      return res.status(503).json({ success:false, code:"N_INTERNET_SYNC_QUEUE_UNAVAILABLE", error:"PostgreSQL sync queue requires a valid owner identity and database connection." });
    }
    try {
      const [queueStatus, workerStatus] = await Promise.all([
        syncQueue.status(),
        Promise.resolve(syncWorker?.status?.() || { running:false, allowedOperationTypes:[] })
      ]);
      return res.json({
        success:true,
        queue:queueStatus,
        worker:workerStatus,
        executionEnabled:Array.isArray(workerStatus.allowedOperationTypes) && workerStatus.allowedOperationTypes.length > 0,
        note:"Durable queue polling is supervised. No sync business operation is enabled until an explicitly reviewed idempotent handler is registered."
      });
    } catch (error) {
      return res.status(503).json({ success:false, code:"N_INTERNET_SYNC_STATUS_FAILED", error:String(error?.message || error).slice(0,200) });
    }
  });

  router.get("/cache/health", ownerOnly, async (req, res) => {
    if (!edgeCache || typeof edgeCache.checkHealth !== "function") {
      return res.status(503).json({ success:false, code:"N_INTERNET_CACHE_UNAVAILABLE", error:"The local edge cache is not configured." });
    }
    try {
      const report = await edgeCache.checkHealth();
      return res.json({ success:true, report, destructiveRepairsPerformed:0 });
    } catch (error) {
      return res.status(503).json({ success:false, code:"N_INTERNET_CACHE_HEALTH_FAILED", error:String(error?.message || error).slice(0,200) });
    }
  });

  router.get("/cache/stats", ownerOnly, async (req, res) => {
    if (!edgeCache || typeof edgeCache.stats !== "function") {
      return res.status(503).json({ success:false, code:"N_INTERNET_CACHE_UNAVAILABLE", error:"The local edge cache is not configured." });
    }
    try {
      return res.json({ success:true, stats:await edgeCache.stats() });
    } catch (error) {
      return res.status(503).json({ success:false, code:"N_INTERNET_CACHE_STATS_FAILED", error:String(error?.message || error).slice(0,200) });
    }
  });

  router.post("/enrollment-tokens", ownerOnly, async (req,res) => {
    const registry = registryOrUnavailable(res);
    if (!registry) return;
    if (req.body?.confirmation !== "CREATE N-INTERNET ENROLLMENT TOKEN") {
      return res.status(400).json({ success:false, code:"N_INTERNET_CONFIRMATION_REQUIRED", error:"Exact owner confirmation is required." });
    }
    try {
      const result = await registry.issueEnrollmentToken({ ttlMinutes:req.body?.ttlMinutes }, String(req.user.id));
      return res.status(201).json({ success:true, ...result, oneTimeSecret:true });
    } catch (error) {
      return sendRegistryError(res,error);
    }
  });

  router.post("/nodes/enroll", ownerOnly, async (req,res) => {
    const registry = registryOrUnavailable(res);
    if (!registry) return;
    try {
      const node = await registry.enrollNode(req.body || {}, String(req.user.id));
      return res.status(201).json({ success:true, node });
    } catch (error) {
      return sendRegistryError(res,error);
    }
  });

  router.get("/wireguard/plan", ownerOnly, async (req,res) => {
    const registry = registryOrUnavailable(res);
    if (!registry) return;
    try {
      const plan = await registry.getWireGuardPlan(String(req.user.id));
      return res.json({ success:true, plan });
    } catch (error) {
      return sendRegistryError(res,error);
    }
  });

  router.get("/nodes", ownerOnly, async (req,res) => {
    const registry = registryOrUnavailable(res);
    if (!registry) return;
    try {
      const nodes = await registry.listNodes(String(req.user.id));
      return res.json({ success:true, nodes, networkForwardingActive:false });
    } catch (error) {
      return sendRegistryError(res,error);
    }
  });

  router.get("/node-events", ownerOnly, async (req,res) => {
    const registry = registryOrUnavailable(res);
    if (!registry) return;
    const rawLimit = req.query?.limit;
    const limit = rawLimit === undefined ? 50 :
      typeof rawLimit === "string" && /^\d+$/.test(rawLimit) ? Number(rawLimit) : NaN;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
      return res.status(400).json({ success:false, code:"N_INTERNET_INVALID_LIMIT", error:"limit must be an integer between 1 and 100." });
    }
    try {
      const events = await registry.listEvents(String(req.user.id),limit);
      return res.json({ success:true, events, limit });
    } catch (error) {
      return sendRegistryError(res,error);
    }
  });

  router.post("/nodes/:nodeId/assign-address", ownerOnly, async (req,res) => {
    const registry = registryOrUnavailable(res);
    if (!registry) return;
    if (req.body?.confirmation !== "ASSIGN N-INTERNET OVERLAY ADDRESS " + req.params.nodeId) {
      return res.status(400).json({ success:false, code:"N_INTERNET_CONFIRMATION_REQUIRED", error:"Exact overlay address assignment confirmation is required." });
    }
    try {
      const node = await registry.assignOverlayAddress(req.params.nodeId,String(req.user.id));
      if (!node) return res.status(404).json({ success:false, code:"N_INTERNET_NODE_NOT_FOUND", error:"The node was not found." });
      return res.json({ success:true,node,networkForwardingActive:false,configurationApplied:false });
    } catch (error) {
      return sendRegistryError(res,error);
    }
  });

  router.post("/nodes/:nodeId/approve", ownerOnly, async (req,res) => {
    const registry = registryOrUnavailable(res);
    if (!registry) return;
    if (req.body?.confirmation !== "APPROVE N-INTERNET NODE " + req.params.nodeId) {
      return res.status(400).json({ success:false, code:"N_INTERNET_CONFIRMATION_REQUIRED", error:"Exact node approval confirmation is required." });
    }
    try {
      const result = await registry.approveNode(req.params.nodeId,String(req.user.id));
      if (!result) return res.status(404).json({ success:false, code:"N_INTERNET_NODE_NOT_PENDING", error:"The node is missing or is not pending approval." });
      return res.json({ success:true, node:result.node, nodeAuthToken:result.nodeAuthToken, oneTimeSecret:true, networkForwardingActive:false });
    } catch (error) {
      return sendRegistryError(res,error);
    }
  });

  router.post("/nodes/:nodeId/revoke", ownerOnly, async (req,res) => {
    const registry = registryOrUnavailable(res);
    if (!registry) return;
    if (req.body?.confirmation !== "REVOKE N-INTERNET NODE " + req.params.nodeId) {
      return res.status(400).json({ success:false, code:"N_INTERNET_CONFIRMATION_REQUIRED", error:"Exact node revocation confirmation is required." });
    }
    try {
      const result = await registry.revokeNode(req.params.nodeId,String(req.user.id));
      if (!result) return res.status(404).json({ success:false, code:"N_INTERNET_NODE_NOT_FOUND", error:"The node is missing or already revoked." });
      return res.json({ success:true, node:result.node, networkForwardingActive:false });
    } catch (error) {
      return sendRegistryError(res,error);
    }
  });

  return router;
}

module.exports = { createNInternetRouter, getNInternetStatus, configuredTransport, inspectGatewayUrl, inspectDnsResolver, inspectCacheDirectory };
