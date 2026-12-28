"use strict";

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_TIMEOUT_MS = 120000;

function createOpenAICompatibleGenerator({
  name,
  baseURL,
  apiKey,
  model,
  fetchImpl = globalThis.fetch,
  timeoutMs = 60000,
  headers = {}
} = {}) {
  const provider = String(name || "cloud").trim().toLowerCase();
  const key = String(apiKey || "").trim();
  const selectedModel = String(model || "").trim();
  const rawBase = String(baseURL || "").trim();
  let endpoint = null;

  if (rawBase) {
    try {
      const parsed = new URL(rawBase);
      if (parsed.protocol !== "https:" || parsed.username || parsed.password || parsed.search || parsed.hash) {
        throw new Error("Provider endpoint must be a clean HTTPS URL.");
      }
      endpoint = parsed.toString().replace(/\/$/, "") + "/chat/completions";
    } catch (error) {
      throw Object.assign(new Error(provider + " endpoint configuration is invalid."), {
        code: provider.toUpperCase() + "_CONFIG_INVALID"
      });
    }
  }

  const configured = Boolean(endpoint && key && selectedModel);

  return {
    configured,
    model: selectedModel || null,
    async generateText(messages, options = {}) {
      if (!configured) {
        throw Object.assign(new Error(provider + " is not fully configured."), {
          code: provider.toUpperCase() + "_NOT_CONFIGURED"
        });
      }
      if (typeof fetchImpl !== "function") {
        throw Object.assign(new Error("Fetch is unavailable."), {
          code: provider.toUpperCase() + "_FETCH_UNAVAILABLE"
        });
      }
      if (!Array.isArray(messages) || messages.length === 0) {
        throw new Error("At least one chat message is required.");
      }

      const controller = new AbortController();
      const timer = setTimeout(
        () => controller.abort(),
        Math.max(1000, Math.min(MAX_TIMEOUT_MS, Number(timeoutMs) || 60000))
      );
      if (typeof timer.unref === "function") timer.unref();

      try {
        const response = await fetchImpl(endpoint, {
          method: "POST",
          redirect: "error",
          signal: controller.signal,
          headers: {
            "content-type": "application/json",
            accept: "application/json",
            authorization: "Bearer " + key,
            ...headers
          },
          body: JSON.stringify({
            model: selectedModel,
            messages: messages.map(message => ({ role: message.role, content: message.content })),
            temperature: Number.isFinite(Number(options.temperature)) ? Number(options.temperature) : 0.2,
            max_tokens: Math.max(64, Math.min(12000, Math.trunc(Number(options.maxTokens) || 2500)))
          })
        });

        const raw = await response.text();
        if (Buffer.byteLength(raw, "utf8") > MAX_RESPONSE_BYTES) {
          throw Object.assign(new Error(provider + " response exceeded the size limit."), {
            code: provider.toUpperCase() + "_RESPONSE_TOO_LARGE"
          });
        }
        if (!response.ok) {
          const retryAfterHeader = response.headers?.get?.("retry-after");
          const retryAfterSeconds = retryAfterHeader && /^\\d+(?:\\.\\d+)?$/.test(retryAfterHeader)
            ? Number(retryAfterHeader)
            : retryAfterHeader
              ? Math.max(0, Math.ceil((Date.parse(retryAfterHeader) - Date.now()) / 1000))
              : null;
          throw Object.assign(new Error(provider + " returned HTTP " + response.status + "."), {
            code: provider.toUpperCase() + "_HTTP_ERROR",
            status: response.status,
            retryAfterSeconds: Number.isFinite(retryAfterSeconds) ? retryAfterSeconds : null,
            retryable: response.status === 408 || response.status === 409 ||
              response.status === 425 || response.status === 429 || response.status >= 500
          });
        }

        let payload;
        try { payload = JSON.parse(raw); }
        catch {
          throw Object.assign(new Error(provider + " returned invalid JSON."), {
            code: provider.toUpperCase() + "_INVALID_RESPONSE"
          });
        }

        const content = payload?.choices?.[0]?.message?.content;
        if (typeof content !== "string" || !content.trim()) {
          throw Object.assign(new Error(provider + " returned no assistant text."), {
            code: provider.toUpperCase() + "_EMPTY_RESPONSE"
          });
        }

        if (typeof options.onToken === "function") options.onToken(content);
        return {
          choices: [{ message: { role: "assistant", content } }],
          provider,
          model: payload.model || selectedModel
        };
      } catch (error) {
        if (error?.name === "AbortError") {
          throw Object.assign(new Error(provider + " request timed out."), {
            code: provider.toUpperCase() + "_TIMEOUT"
          });
        }
        throw error;
      } finally {
        clearTimeout(timer);
      }
    }
  };
}

module.exports = { MAX_RESPONSE_BYTES, MAX_TIMEOUT_MS, createOpenAICompatibleGenerator };
