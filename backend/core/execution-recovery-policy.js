"use strict";

/**
 * Bounded execution recovery policy.
 * It recommends a next step from classified failures; it never authorizes
 * a side effect, changes provider cost eligibility, or retries indefinitely.
 */

function classifyFailure(error) {
  const code = String(error?.code || "").toUpperCase();
  const status = Number(error?.status || error?.statusCode || 0);
  if (code === "TASK_INTERRUPTED" || code === "ABORT_ERR") return "interrupted";
  if (code.includes("VERIFICATION")) return "verification";
  if (code.includes("AUTH") || code.includes("PERMISSION") || code.includes("CREDENTIAL")) return "authorization";
  if (code.includes("POLICY") || code.includes("COST") || code.includes("BUDGET")) return "policy";
  if (code.includes("VALIDATION") || code.includes("INVALID") || status === 400 || status === 422) return "invalid_request";
  if (code.includes("QUOTA") || code.includes("RATE_LIMIT") || status === 429) return "quota";
  if (code.includes("TIMEOUT") || status === 408 || status === 504) return "timeout";
  if (status >= 500 || code.includes("UNAVAILABLE") || code.includes("NETWORK")) return "provider_unavailable";
  return "unknown";
}

const MESSAGES = Object.freeze({
  en: {
    interrupted: "The task was interrupted. No further automatic action was taken.",
    verification: "The result did not pass verification. It has not been marked complete.",
    authorization: "This action is not authorized. Check the required account permissions.",
    policy: "The request is blocked by the current safety, privacy, or cost policy.",
    invalid_request: "The request could not be processed because its input is invalid or incomplete.",
    quota: "The provider is rate-limited or out of quota. Another eligible provider may be tried if available.",
    timeout: "The provider did not respond before the execution deadline. Another eligible provider may be tried if available.",
    provider_unavailable: "The provider is temporarily unavailable. Another eligible provider may be tried if available.",
    unknown: "Execution stopped because the failure could not be safely classified."
  },
  rw: {
    interrupted: "Igikorwa cyahagaritswe. Nta kindi gikorwa cyikoreweho mu buryo bwikora.",
    verification: "Ibisubizo ntibyanyuze mu igenzura. Ntibyashyizweho ko akazi karangiye.",
    authorization: "Iki gikorwa nticyemerewe. Reba uburenganzira bukenewe kuri konti.",
    policy: "Iki cyifuzo gihagaritswe n'amabwiriza y'umutekano, ubuzima bwite cyangwa ikiguzi.",
    invalid_request: "Icyifuzo nticyashoboye gukorwa kuko amakuru yatanzwe atuzuye cyangwa atari yo.",
    quota: "Serivisi igeze ku gipimo ntarengwa cyangwa quota yarangiye. Hashobora kugeragezwa indi yemewe niba iboneka.",
    timeout: "Serivisi ntiyasubije mu gihe cyagenwe. Hashobora kugeragezwa indi yemewe niba iboneka.",
    provider_unavailable: "Serivisi ntiboneka by'agateganyo. Hashobora kugeragezwa indi yemewe niba iboneka.",
    unknown: "Igikorwa cyahagaritswe kuko ikibazo kitashoboye gushyirwa mu cyiciro gifite umutekano."
  }
});

function decideExecutionRecovery(error, {
  language = "en",
  failoverAllowed = false,
  attemptsRemaining = 0,
  transient = false
} = {}) {
  const category = classifyFailure(error);
  const mayContinue = transient === true && failoverAllowed === true && Number(attemptsRemaining) > 0 &&
    !["interrupted", "verification", "authorization", "policy", "invalid_request"].includes(category);
  const messages = MESSAGES[language] || MESSAGES.en;
  return {
    category,
    action: mayContinue ? "try_next_eligible_provider" : "stop_and_explain",
    retryAllowed: mayContinue,
    attemptsRemaining: Math.max(0, Math.trunc(Number(attemptsRemaining) || 0)),
    userMessage: messages[category] || messages.unknown,
    preservesCostPolicy: true,
    preservesAuthorizationBoundary: true
  };
}

module.exports = { classifyFailure, decideExecutionRecovery, MESSAGES };
