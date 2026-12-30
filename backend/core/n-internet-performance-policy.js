"use strict";

const BACKHAULS = new Set(["ethernet","wifi","cellular","satellite","fiber","fixed-wireless"]);
const MODES = new Set(["latency","balanced","throughput","data-saver"]);

function finite(value, min, max) {
  if (typeof value !== "number") return null;
  const n = value;
  return Number.isFinite(n) && n >= min && n <= max ? n : null;
}

function normalizeSample(input, now, maxAgeMs, policy) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const id = String(input.id || "").trim();
  const backhaul = String(input.backhaul || "").trim().toLowerCase();
  const sampledAt = typeof input.sampledAt === "number" ? input.sampledAt : Date.parse(String(input.sampledAt || ""));
  const fresh = Number.isFinite(sampledAt) && sampledAt <= now && now - sampledAt <= maxAgeMs;
  const rttMs = finite(input.rttMs, 0, 60000);
  const jitterMs = finite(input.jitterMs, 0, 60000);
  const lossPct = finite(input.lossPct, 0, 100);
  const downMbps = finite(input.downMbps, 0, 10000000);
  const upMbps = finite(input.upMbps, 0, 10000000);
  const costClass = String(input.costClass || "unknown");
  const approved = input.ownerApproved === true;
  const paidAllowed = costClass === "zero-cost" || (costClass === "paid" && policy.allowPaidBackhaul === true && policy.ownerConfirmedPaidUsage === true);
  const metricsValid = [rttMs,jitterMs,lossPct,downMbps,upMbps].every(value => value !== null);
  if (!metricsValid) return null;
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(id) || !BACKHAULS.has(backhaul) || !["zero-cost","paid","unknown"].includes(costClass)) return null;
  return {
    id,backhaul,costClass,approved,paidAllowed,fresh,metricsValid,
    online:input.probeState === "online" && fresh && metricsValid,
    rttMs,jitterMs,lossPct,downMbps,upMbps,sampledAt:Number.isFinite(sampledAt)?new Date(sampledAt).toISOString():null
  };
}

function scoreLink(link, mode) {
  const rtt = Math.min(1, link.rttMs / 500);
  const jitter = Math.min(1, link.jitterMs / 250);
  const loss = Math.min(1, link.lossPct / 20);
  const down = Math.min(1, Math.log1p(link.downMbps) / Math.log1p(1000));
  const up = Math.min(1, Math.log1p(link.upMbps) / Math.log1p(500));
  const quality = 1 - (0.48 * loss + 0.22 * jitter + 0.30 * rtt);
  if (mode === "latency") return 100 * (1 - (0.55 * rtt + 0.25 * jitter + 0.20 * loss));
  if (mode === "throughput") return 100 * (0.68 * down + 0.17 * up + 0.15 * quality);
  if (mode === "data-saver") return 100 * (0.50 * quality + 0.30 * (1 - loss) + 0.20 * (1 - Math.min(1, link.downMbps / 1000)));
  return 100 * (0.35 * quality + 0.35 * down + 0.15 * up + 0.15 * (1 - rtt));
}

function createNInternetPerformancePolicy(options = {}) {
  const now = options.now || Date.now;
  const maxSampleAgeMs = options.maxSampleAgeMs === undefined ? 30000 : Number(options.maxSampleAgeMs);
  if (!Number.isSafeInteger(maxSampleAgeMs) || maxSampleAgeMs < 1000 || maxSampleAgeMs > 300000) throw new RangeError("maxSampleAgeMs must be between 1000 and 300000.");
  function evaluate(samples, policy = {}) {
    if (!Array.isArray(samples)) throw new TypeError("samples must be an array.");
    if (!policy || typeof policy !== "object" || Array.isArray(policy)) throw new TypeError("policy must be an object.");
    const mode = MODES.has(policy.mode) ? policy.mode : "balanced";
    const timestamp = Number(now());
    const seenIds = new Set();
    const links = samples.map(sample => normalizeSample(sample,timestamp,maxSampleAgeMs,policy))
      .filter(link => {
        if (!link || seenIds.has(link.id)) return false;
        seenIds.add(link.id);
        return true;
      });
    const eligible = links.filter(link => link.approved && link.paidAllowed && link.online)
      .map(link => ({...link,score:Number(scoreLink(link,mode).toFixed(2))}))
      .sort((a,b)=>b.score-a.score || a.id.localeCompare(b.id));
    const selected = eligible[0] || null;
    const aggregateDownMbps = eligible.reduce((sum,link)=>sum+link.downMbps,0);
    const aggregateUpMbps = eligible.reduce((sum,link)=>sum+link.upMbps,0);
    return Object.freeze({
      mode:selected?"UPLINK_PERFORMANCE_CANDIDATE":"LOCAL_ONLY",
      optimizationProfile:mode,
      selectedGatewayId:selected?.id || null,
      rankedGatewayIds:eligible.map(link=>link.id),
      measuredEligibleLinks:eligible.length,
      measuredSumOfEligibleLinkCapacity:{downMbps:Number(aggregateDownMbps.toFixed(3)),upMbps:Number(aggregateUpMbps.toFixed(3))},
      forwardingMayBeEnabled:false,
      multipathMayBeEnabled:false,
      requiresDataPlaneAndEndToEndVerification:true,
      links:links.map(link=>Object.freeze({...link,score:eligible.find(item=>item.id===link.id)?.score ?? null})),
      reason:selected
        ?"Selected the best fresh, owner-approved, cost-authorized measured link. This is a policy recommendation only; no route or multipath session is configured."
        :"No fresh, owner-approved, cost-authorized link has valid measurements. Keep forwarding disabled."
    });
  }
  return Object.freeze({evaluate});
}

module.exports={createNInternetPerformancePolicy};
