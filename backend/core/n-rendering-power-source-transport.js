"use strict";

const https = require("node:https");
const { resolvePinnedHttpsTarget, createPinnedHttpsLookup } = require("./n-rendering-power-source-policy");

const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);
const BLOCKED_HEADERS = new Set(["authorization", "proxy-authorization", "cookie", "cookie2", "host"]);

function transportError(code, message) {
  return Object.assign(new Error(message), { code });
}

function normalizeHeaders(headers) {
  if (headers === undefined) return Object.freeze({});
  if (!headers || typeof headers !== "object" || Array.isArray(headers)) {
    throw transportError("N_RP_SOURCE_HEADERS_INVALID", "Source request headers are invalid.");
  }
  let keys;
  try {
    const prototype = Object.getPrototypeOf(headers);
    if (prototype !== Object.prototype && prototype !== null) throw new Error("invalid prototype");
    if (Object.getOwnPropertySymbols(headers).length) throw new Error("symbol keys are not supported");
    keys = Object.getOwnPropertyNames(headers);
  } catch {
    throw transportError("N_RP_SOURCE_HEADERS_INVALID", "Source request headers must be a plain data record.");
  }
  const output = Object.create(null);
  const seen = new Set();
  for (const name of keys) {
    const descriptor = Object.getOwnPropertyDescriptor(headers, name);
    if (!descriptor || !Object.prototype.hasOwnProperty.call(descriptor, "value")) {
      throw transportError("N_RP_SOURCE_HEADERS_INVALID", "Accessor-backed source headers are not permitted.");
    }
    const key = name.toLowerCase();
    const value = descriptor.value;
    const textValue = value;
    if (seen.has(key) || !/^[!#$%&'*+.^_`|~0-9a-z-]+$/.test(key) ||
        BLOCKED_HEADERS.has(key) || /authorization|cookie|token|secret|credential|api[-_]?key/i.test(key) ||
        typeof value !== "string" || textValue.length > 4096 || /[\\r\\n\\0]/.test(textValue)) {
      throw transportError("N_RP_SOURCE_HEADERS_INVALID", "Source request headers contain unsupported, duplicate or sensitive values.");
    }
    output[key] = value;
    seen.add(key);
  }
  return Object.freeze(output);
}

function resolveTargetBounded(resolveTarget, input, timeoutMs, signal) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", onAbort);
      error ? reject(error) : resolve(value);
    };
    const onAbort = () => finish(
      transportError("N_RP_SOURCE_REQUEST_ABORTED", "Source target resolution was aborted.")
    );
    const timer = setTimeout(() => finish(
      transportError("N_RP_SOURCE_TIMEOUT", "Source target resolution exceeded its time limit.")
    ), timeoutMs);
    if (signal?.aborted) {
      onAbort();
      return;
    }
    signal?.addEventListener?.("abort", onAbort, { once: true });
    Promise.resolve().then(() => resolveTarget(input)).then(
      value => finish(null, value),
      () => finish(transportError("N_RP_SOURCE_RESOLUTION_FAILED", "Source target could not be resolved safely."))
    );
  });
}

function requestOnce(url, target, lookup, options) {
  const { method, headers, signal, timeoutMs, maxBytes, requestImpl } = options;
  return new Promise((resolve, reject) => {
    let settled = false;
    let received = 0;
    let request;
    const chunks = [];
    const absoluteTimer = setTimeout(() => {
      const error = transportError("N_RP_SOURCE_TIMEOUT", "Source request exceeded its absolute time limit.");
      request?.destroy?.(error);
      finish(error);
    }, timeoutMs);
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(absoluteTimer);
      error ? reject(error) : resolve(value);
    };
    try {
      request = requestImpl({
        protocol: "https:",
        hostname: target.hostname,
        servername: target.hostname,
        port: 443,
        path: url.pathname + url.search,
        method,
        headers,
        lookup,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
        signal
      }, response => {
        const statusCode = Number(response.statusCode) || 0;
        if (!Number.isInteger(statusCode) || statusCode < 100 || statusCode > 599) {
          response.resume?.();
          finish(transportError("N_RP_SOURCE_STATUS_INVALID", "Source server returned an invalid HTTP status."));
          return;
        }
        const rawLength = response.headers?.["content-length"];
        if (rawLength !== undefined) {
          const lengthText = rawLength;
          let declaredTooLarge = true;
          if (typeof lengthText === "string" && /^[0-9]+$/.test(lengthText)) {
            try { declaredTooLarge = BigInt(lengthText) > BigInt(maxBytes); } catch { declaredTooLarge = true; }
          }
          if (declaredTooLarge) {
            response.resume?.();
            finish(transportError("N_RP_SOURCE_RESPONSE_TOO_LARGE", "Source response declared an invalid, duplicate or excessive content length."));
            return;
          }
        }
        if (REDIRECT_STATUSES.has(statusCode)) {
          const location = response.headers?.location;
          response.resume?.();
          finish(null, { statusCode, redirect: location || null });
          return;
        }
        response.on("data", chunk => {
          if (settled) return;
          const data = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
          received += data.length;
          if (received > maxBytes) {
            const error = transportError("N_RP_SOURCE_RESPONSE_TOO_LARGE", "Source response exceeded the configured size limit.");
            request.destroy?.(error);
            finish(error);
            return;
          }
          chunks.push(data);
        });
        response.on("end", () => finish(null, {
          statusCode, headers: response.headers || {}, body: Buffer.concat(chunks, received)
        }));
        response.on("aborted", () => finish(transportError("N_RP_SOURCE_RESPONSE_TRUNCATED", "Source response was interrupted before completion.")));
        response.on("close", () => {
          if (!response.complete) finish(transportError("N_RP_SOURCE_RESPONSE_TRUNCATED", "Source response closed before completion."));
        });
        response.on("error", () => finish(transportError("N_RP_SOURCE_TRANSPORT_FAILED", "Source response failed.")));
      });
    } catch {
      finish(transportError("N_RP_SOURCE_TRANSPORT_FAILED", "Source request could not be started."));
      return;
    }
    request.on?.("error", error => finish(
      error?.code === "ABORT_ERR" || signal?.aborted
        ? transportError("N_RP_SOURCE_REQUEST_ABORTED", "Source request was aborted.")
        : error?.code === "N_RP_SOURCE_TIMEOUT" ? error
          : transportError("N_RP_SOURCE_TRANSPORT_FAILED", "Source request failed.")
    ));
    request.setTimeout?.(timeoutMs, () => {
      const error = transportError("N_RP_SOURCE_TIMEOUT", "Source request timed out.");
      request.destroy?.(error);
      finish(error);
    });
    request.end?.();
  });
}

async function fetchPinnedHttpsSource(input, {
  method = "GET", headers, signal, timeoutMs = 30000,
  maxBytes = 10 * 1024 * 1024, maxRedirects = 3,
  resolveTarget = resolvePinnedHttpsTarget, requestImpl = https.request
} = {}) {
  const normalizedMethod = String(method).toUpperCase();
  if (!["GET", "HEAD"].includes(normalizedMethod)) {
    throw transportError("N_RP_SOURCE_METHOD_BLOCKED", "Only GET and HEAD source requests are permitted.");
  }
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 300000 ||
      !Number.isInteger(maxBytes) || maxBytes < 1 || maxBytes > 100 * 1024 * 1024 ||
      !Number.isInteger(maxRedirects) || maxRedirects < 0 || maxRedirects > 3) {
    throw transportError("N_RP_SOURCE_LIMIT_INVALID", "Source transport limits are invalid.");
  }
  if (signal?.aborted) throw transportError("N_RP_SOURCE_REQUEST_ABORTED", "Source request was aborted.");
  const safeHeaders = normalizeHeaders(headers);
  let currentUrl = String(input);
  for (let redirects = 0; ; redirects += 1) {
    if (signal?.aborted) throw transportError("N_RP_SOURCE_REQUEST_ABORTED", "Source request was aborted.");
    const target = await resolveTargetBounded(resolveTarget, currentUrl, timeoutMs, signal);
    if (signal?.aborted) throw transportError("N_RP_SOURCE_REQUEST_ABORTED", "Source request was aborted.");
    const lookup = createPinnedHttpsLookup(target);
    const url = new URL(target.sourceUrl);
    const result = await requestOnce(url, target, lookup, {
      method: normalizedMethod, headers: safeHeaders, signal, timeoutMs, maxBytes, requestImpl
    });
    if (signal?.aborted) throw transportError("N_RP_SOURCE_REQUEST_ABORTED", "Source request was aborted.");
    if (!REDIRECT_STATUSES.has(result.statusCode)) return result;
    if (!result.redirect || redirects >= maxRedirects) {
      throw transportError("N_RP_SOURCE_REDIRECT_LIMIT", "Source redirect limit exceeded or redirect location is missing.");
    }
    try { currentUrl = new URL(result.redirect, url).toString(); }
    catch { throw transportError("N_RP_SOURCE_REDIRECT_INVALID", "Source redirect target is invalid."); }
  }
}

module.exports = { fetchPinnedHttpsSource };
