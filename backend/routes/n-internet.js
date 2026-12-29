"use strict";

const express = require("express");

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

function getNInternetStatus({ env = process.env, now = () => new Date() } = {}) {
  const transports = Object.fromEntries(
    TRANSPORT_ENV.map(([name]) => [name, {
      enabled: configuredTransport(name, env),
      state: configuredTransport(name, env) ? "configured_unverified" : "not_configured",
      verified: false
    }])
  );
  const gatewayConfigured = Boolean(String(env.N_INTERNET_GATEWAY_URL || "").trim());
  const dnsConfigured = Boolean(String(env.N_INTERNET_DNS_RESOLVER || "").trim());
  const cacheConfigured = Boolean(String(env.N_INTERNET_CACHE_DIR || "").trim());

  return {
    success: true,
    product: "Nkwasibwe N-Internet",
    schemaVersion: "1.0.0",
    checkedAt: now().toISOString(),
    overallState: "foundation_only",
    networkForwardingActive: false,
    publicInternetGateway: {
      configured: gatewayConfigured,
      state: gatewayConfigured ? "configured_unverified" : "not_configured",
      verified: false
    },
    privateDns: {
      configured: dnsConfigured,
      state: dnsConfigured ? "configured_unverified" : "not_configured",
      verified: false
    },
    edgeCache: {
      configured: cacheConfigured,
      state: cacheConfigured ? "configured_unverified" : "not_configured",
      verified: false
    },
    transports,
    phoneOffExecution: {
      durableWorkerRequired: true,
      independentlyVerified: false,
      state: "not_verified"
    },
    limitations: [
      "Configuration flags do not prove that a network transport is running.",
      "Worldwide connectivity requires reachable physical network infrastructure and lawful backhaul.",
      "This endpoint does not enable forwarding, create tunnels, enroll peers, or expose a public relay."
    ]
  };
}

function createNInternetRouter({ authenticateToken, getStatus = getNInternetStatus } = {}) {
  if (typeof authenticateToken !== "function") {
    throw new TypeError("N-Internet routes require authentication.");
  }
  if (typeof getStatus !== "function") {
    throw new TypeError("N-Internet status provider is required.");
  }

  const router = express.Router();
  router.use(authenticateToken);

  router.get("/status", (req, res) => {
    try {
      return res.json(getStatus());
    } catch (error) {
      return res.status(503).json({
        success: false,
        code: "N_INTERNET_STATUS_UNAVAILABLE",
        error: String(error?.message || error).slice(0, 200)
      });
    }
  });

  return router;
}

module.exports = { createNInternetRouter, getNInternetStatus, configuredTransport };
