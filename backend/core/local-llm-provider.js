"use strict";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_TIMEOUT_MS = 120000;

function isPrivateOrLoopbackHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "::1" || host === "127.0.0.1") return true;
  // Local/self-hosted service names are permitted; public DNS names are not.
  if (host.endsWith(".internal") || host.endsWith(".local")) return true;
  if (/^(fc|fd)[0-9a-f:]+$/i.test(host) || /^fe[89ab][0-9a-f:]+$/i.test(host)) return true;
  const parts = host.split(".").map(Number);
  if (parts.length !== 4 || parts.some(part => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  return parts[0] === 10 ||
    (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
    (parts[0] === 192 && parts[1] === 168) ||
    (parts[0] === 169 && parts[1] === 254);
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
  if (!isPrivateOrLoopbackHost(parsed.hostname)) {
    throw Object.assign(new Error("Local AI endpoints must resolve to a private, loopback, or explicitly local service hostname; public provider endpoints are blocked in zero-cost mode."), { code: "LOCAL_LLM_PUBLIC_ENDPOINT_BLOCKED" });
  }
  if (parsed.protocol !== "https:" && !isPrivateOrLoopbackHost(parsed.hostname)) {
    throw Object.assign(new Error("Remote local-model endpoints must use HTTPS."), { code: "LOCAL_LLM_HTTPS_REQUIRED" });
  }
  return {
    configured: true,
    endpoint: parsed.toString().replace(/\/$/, ""),
    model,
    apiKey: apiKey || null,
    hasApiKey: Boolean(apiKey)
  };
}

async function readStreamingChatCompletion(stream, onToken) {
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let content = "";
  let totalBytes = 0;
  let finished = false;

  const processEvent = (eventText) => {
    const data = eventText.split(/\r?\n/)
      .filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).trimStart())
      .join("\n");
    if (!data) return;
    if (data === "[DONE]") {
      finished = true;
      return;
    }
    let payload;
    try { payload = JSON.parse(data); }
    catch {
      throw Object.assign(new Error("Local LLM returned an invalid streaming event."), {
        code: "LOCAL_LLM_INVALID_STREAM_EVENT"
      });
    }
    const delta = payload?.choices?.[0]?.delta?.content;
    if (typeof delta === "string" && delta) {
      content += delta;
      onToken(delta);
    }
    const finishReason = payload?.choices?.[0]?.finish_reason;
    if (finishReason) finished = true;
    if (payload?.error) {
      throw Object.assign(new Error("Local LLM reported a streaming error."), {
        code: "LOCAL_LLM_STREAM_ERROR"
      });
    }
  };

  try {
    while (!finished) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > MAX_RESPONSE_BYTES) {
        throw Object.assign(new Error("Local LLM response exceeded the size limit."), {
          code: "LOCAL_LLM_RESPONSE_TOO_LARGE"
        });
      }
      buffer += decoder.decode(value, { stream: true });
      let boundary;
      while ((boundary = buffer.search(/\r?\n\r?\n/)) !== -1) {
        const separator = buffer.slice(boundary).match(/^\r?\n\r?\n/)[0];
        const eventText = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + separator.length);
        processEvent(eventText);
        if (finished) break;
      }
    }
    buffer += decoder.decode();
    if (!finished && buffer.trim()) processEvent(buffer);
    if (!content.trim()) {
      throw Object.assign(new Error("Local LLM stream did not contain assistant text."), {
        code: "LOCAL_LLM_EMPTY_RESPONSE"
      });
    }
    return content;
  } catch (error) {
    try { await reader.cancel(); } catch {}
    throw error;
  } finally {
    try { reader.releaseLock(); } catch {}
  }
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
      const endpoint = config.endpoint.endsWith("/v1")
        ? config.endpoint + "/chat/completions"
        : config.endpoint + "/v1/chat/completions";
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || 120000)));
      if (typeof timer.unref === "function") timer.unref();
      try {
        const onToken = typeof options.onToken === "function" ? options.onToken : null;
        const shouldDisableThinking = options.noThink !== undefined
          ? options.noThink === true
          : String(env.IRHCF_LOCAL_LLM_NO_THINK || "").toLowerCase() === "true" ||
            /qwen3|nkwasibwe-local/i.test(config.model);
        const requestMessages = messages.map(message => ({ ...message }));
        if (shouldDisableThinking) {
          const lastUserIndex = requestMessages.map(message => message.role).lastIndexOf("user");
          if (lastUserIndex >= 0 && typeof requestMessages[lastUserIndex].content === "string") {
            const content = requestMessages[lastUserIndex].content;
            if (!/\/no_think\s*$/.test(content)) {
              requestMessages[lastUserIndex].content = content.trimEnd() + "\n/no_think";
            }
          }
        }
        const headers = {
          "content-type": "application/json",
          accept: onToken ? "text/event-stream" : "application/json"
        };
        if (config.apiKey) headers.authorization = "Bearer " + config.apiKey;
        const response = await fetchImpl(endpoint, {
          method: "POST",
          headers,
          redirect: "error",
          signal: controller.signal,
          body: JSON.stringify({
            model: config.model,
            messages: requestMessages,
            temperature: Number.isFinite(Number(options.temperature)) ? Number(options.temperature) : 0.1,
            max_tokens: Math.max(256, Math.min(12000, Math.trunc(Number(options.maxTokens) || 3500))),
            ...(onToken ? { stream: true } : {})
          })
        });
        if (!response.ok) {
          const detail = typeof response.text === "function" ? await response.text() : "";
          throw Object.assign(new Error("Local LLM returned HTTP " + (response.status || "unknown") + "."), {
            code: "LOCAL_LLM_HTTP_ERROR",
            status: response.status || null,
            detail: String(detail || "").slice(0, 500)
          });
        }

        let content;
        if (onToken && response.body && typeof response.body.getReader === "function") {
          content = await readStreamingChatCompletion(response.body, onToken);
        } else {
          const raw = await response.text();
          if (Buffer.byteLength(raw, "utf8") > MAX_RESPONSE_BYTES) {
            throw Object.assign(new Error("Local LLM response exceeded the size limit."), { code: "LOCAL_LLM_RESPONSE_TOO_LARGE" });
          }
          let payload;
          try { payload = JSON.parse(raw); }
          catch { throw Object.assign(new Error("Local LLM returned invalid JSON."), { code: "LOCAL_LLM_INVALID_RESPONSE" }); }
          content = payload?.choices?.[0]?.message?.content;
        }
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

module.exports = { MAX_RESPONSE_BYTES, MAX_TIMEOUT_MS, isPrivateOrLoopbackHost, getLocalModelConfig, readStreamingChatCompletion, createLocalModelGenerator };
