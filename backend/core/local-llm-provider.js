"use strict";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_REQUEST_BYTES = 1024 * 1024;
const MAX_MESSAGE_COUNT = 128;
const MAX_TIMEOUT_MS = 120000;

function isPrivateOrLoopbackHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1" || host === "127.0.0.1") return true;
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 169 && parts[1] === 254);
}

async function readBoundedResponseText(response, maxBytes = MAX_RESPONSE_BYTES) {
  const declaredLength = Number(response?.headers?.get?.("content-length"));
  if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
    try { await response.body?.cancel?.(); } catch {}
    throw Object.assign(new Error("Local LLM response exceeded the size limit."), { code: "LOCAL_LLM_RESPONSE_TOO_LARGE" });
  }

  const reader = response?.body?.getReader?.();
  if (!reader) {
    const raw = await response.text();
    if (Buffer.byteLength(raw, "utf8") > maxBytes) {
      throw Object.assign(new Error("Local LLM response exceeded the size limit."), { code: "LOCAL_LLM_RESPONSE_TOO_LARGE" });
    }
    return raw;
  }

  const decoder = new TextDecoder();
  const chunks = [];
  let totalBytes = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const chunk = value instanceof Uint8Array ? value : new Uint8Array(value);
      totalBytes += chunk.byteLength;
      if (totalBytes > maxBytes) {
        try { await reader.cancel(); } catch {}
        throw Object.assign(new Error("Local LLM response exceeded the size limit."), { code: "LOCAL_LLM_RESPONSE_TOO_LARGE" });
      }
      chunks.push(decoder.decode(chunk, { stream: true }));
    }
    chunks.push(decoder.decode());
    return chunks.join("");
  } finally {
    try { reader.releaseLock(); } catch {}
  }
}

function getLocalModelConfig(env = process.env) {
  const raw = String(env.IRHCF_LOCAL_LLM_BASE_URL || "").trim();
  const model = String(env.IRHCF_LOCAL_LLM_MODEL || "").trim().slice(0, 160);
  const apiKey = String(env.IRHCF_LOCAL_LLM_API_KEY || "").trim();
  if (!raw || !model) return { configured: false, endpoint: null, model: null, hasApiKey: false };
  let parsed;
  try { parsed = new URL(raw); }
  catch { throw Object.assign(new Error("Local LLM base URL is invalid."), { code: "LOCAL_LLM_URL_INVALID" }); }
  if (parsed.username || parsed.password || parsed.hash || parsed.search) {
    throw Object.assign(new Error("Local LLM URL must not contain credentials, query parameters or a fragment."), { code: "LOCAL_LLM_URL_INVALID" });
  }
  if (parsed.protocol !== "https:" && !isPrivateOrLoopbackHost(parsed.hostname)) {
    throw Object.assign(new Error("Remote local-model endpoints must use HTTPS; HTTP is allowed only on private or loopback networks."), { code: "LOCAL_LLM_HTTPS_REQUIRED" });
  }
  return {
    configured: true,
    endpoint: parsed.toString().replace(/\/$/, ""),
    model,
    apiKey: apiKey || null,
    hasApiKey: Boolean(apiKey)
  };
}

function createLocalModelGenerator({
  env = process.env,
  fetchImpl = globalThis.fetch,
  timeoutMs = 120000
} = {}) {
  const config = getLocalModelConfig(env);
  return {
    configured: config.configured,
    model: config.model,
    async generateText(messages, options = {}) {
      if (!config.configured) throw Object.assign(new Error("Local LLM is not configured."), { code: "LOCAL_LLM_NOT_CONFIGURED" });
      if (typeof fetchImpl !== "function") throw Object.assign(new Error("Fetch is unavailable."), { code: "LOCAL_LLM_FETCH_UNAVAILABLE" });
      if (!Array.isArray(messages) || messages.length === 0) throw new Error("At least one chat message is required.");
      if (messages.length > MAX_MESSAGE_COUNT) {
        throw Object.assign(new Error("Local LLM request contains too many messages."), { code: "LOCAL_LLM_REQUEST_TOO_LARGE" });
      }
      const endpoint = config.endpoint.endsWith("/v1")
        ? config.endpoint + "/chat/completions"
        : config.endpoint + "/v1/chat/completions";
      const requestBody = JSON.stringify({
        model: config.model,
        messages,
        temperature: Number.isFinite(Number(options.temperature)) ? Number(options.temperature) : 0.1,
        max_tokens: Math.max(256, Math.min(12000, Math.trunc(Number(options.maxTokens) || 3500)))
      });
      if (Buffer.byteLength(requestBody, "utf8") > MAX_REQUEST_BYTES) {
        throw Object.assign(new Error("Local LLM request exceeded the size limit."), { code: "LOCAL_LLM_REQUEST_TOO_LARGE" });
      }
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || 120000)));
      if (typeof timer.unref === "function") timer.unref();
      try {
        const headers = { "content-type": "application/json", accept: "application/json" };
        if (config.apiKey) headers.authorization = "Bearer " + config.apiKey;
        const response = await fetchImpl(endpoint, {
          method: "POST",
          headers,
          redirect: "error",
          signal: controller.signal,
          body: requestBody
        });
        if (!response.ok) {
          try { await response.body?.cancel?.(); } catch {}
          throw Object.assign(new Error("Local LLM returned HTTP " + (response.status || "unknown") + "."), { code: "LOCAL_LLM_HTTP_ERROR", status: response.status || null });
        }
        const raw = await readBoundedResponseText(response);
        let payload;
        try { payload = JSON.parse(raw); }
        catch { throw Object.assign(new Error("Local LLM returned invalid JSON."), { code: "LOCAL_LLM_INVALID_RESPONSE" }); }
        const content = payload?.choices?.[0]?.message?.content;
        if (typeof content !== "string" || !content.trim()) {
          throw Object.assign(new Error("Local LLM response did not contain assistant text."), { code: "LOCAL_LLM_EMPTY_RESPONSE" });
        }
        return { choices: [{ message: { content } }], provider: "local", model: config.model };
      } catch (error) {
        if (error?.name === "AbortError") {
          throw Object.assign(new Error("Local LLM request exceeded its deadline."), { code: "LOCAL_LLM_TIMEOUT" });
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

module.exports = { MAX_RESPONSE_BYTES, MAX_REQUEST_BYTES, MAX_MESSAGE_COUNT, MAX_TIMEOUT_MS, isPrivateOrLoopbackHost, readBoundedResponseText, getLocalModelConfig, createLocalModelGenerator };
