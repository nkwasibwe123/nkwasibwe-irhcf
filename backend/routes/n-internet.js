"use strict";

const express = require("express");
const net = require("node:net");
const path = require("node:path");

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
  if (/[\\s/@?#]/.test(raw)) return { configured:true, valid:false };
  if (net.isIP(raw)) return { configured:true, valid:true };
  const bracketedIpv6 = raw.match(/^\\[([0-9a-f:]+)\\](?::(\\d{1,5}))?$/i);
  if (bracketedIpv6) {
    const portValid = bracketedIpv6[2] === undefined ||
      (Number(bracketedIpv6[2]) >= 1 && Number(bracketedIpv6[2]) <= 65535);
    return { configured:true, valid:net.isIP(bracketedIpv6[1]) === 6 && portValid };
  }
  const match = raw.match(/^([a-z0-9.-]+)(?::(\\d{1,5}))?$/i);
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
  const valid = path.posix.isAbsolute(raw) && !segments.includes("..") && !raw.includes("\\0");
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

function createNInternetRouter({ authenticateToken, getStatus = getNInternetStatus, getWorkerSupervisorState = () => null } = {}) {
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
      return res.json(getStatus({ workerSupervisorState: getWorkerSupervisorState() }));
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

module.exports = { createNInternetRouter, getNInternetStatus, configuredTransport, inspectGatewayUrl, inspectDnsResolver, inspectCacheDirectory };
