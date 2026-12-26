"use strict";

function providerStreamError(code, message) {
  return Object.assign(new Error(message), { code });
}

async function* readSSEEvents(stream, options = {}) {
  if (!stream || typeof stream.getReader !== "function") {
    throw providerStreamError("PROVIDER_STREAM_UNAVAILABLE", "Provider response did not include a readable stream.");
  }
  const reader = stream.getReader();
  const decoder = new TextDecoder();
  const maxBytes = Number(options.maxBytes) > 0 ? Math.min(Number(options.maxBytes), 8 * 1024 * 1024) : 8 * 1024 * 1024;
  let buffer = "";
  let eventLines = [];
  let totalBytes = 0;
  const dispatch = () => {
    const data = eventLines.filter(line => line.startsWith("data:"))
      .map(line => line.slice(5).replace(/^ /, "")).join("\n");
    eventLines = [];
    if (!data || data === "[DONE]") return data === "[DONE]" ? { done: true } : null;
    return { data };
  };
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      totalBytes += value.byteLength;
      if (totalBytes > maxBytes) throw providerStreamError("PROVIDER_STREAM_TOO_LARGE", "Provider stream exceeded the response size limit.");
      buffer += decoder.decode(value, { stream: true });
      let newline;
      while ((newline = buffer.indexOf("\n")) >= 0) {
        const line = buffer.slice(0, newline).replace(/\r$/, "");
        buffer = buffer.slice(newline + 1);
        if (!line) {
          const event = dispatch();
          if (event) {
            yield event;
            if (event.done) return;
          }
        } else if (!line.startsWith(":")) {
          eventLines.push(line);
        }
      }
    }
    buffer += decoder.decode();
    if (buffer) eventLines.push(buffer.replace(/\r$/, ""));
    const finalEvent = dispatch();
    if (finalEvent) yield finalEvent;
  } finally {
    try { reader.releaseLock(); } catch {}
  }
}

async function readOpenAICompatibleSSE(response, onToken) {
  if (!response?.ok) {
    throw providerStreamError("PROVIDER_STREAM_HTTP_ERROR", "Provider streaming request failed with HTTP " + Number(response?.status || 0) + ".");
  }
  let content = "";
  const toolCalls = new Map();
  let finishReason = null;
  let usage = null;
  for await (const event of readSSEEvents(response.body)) {
    if (event.done) break;
    let chunk;
    try { chunk = JSON.parse(event.data); }
    catch { throw providerStreamError("PROVIDER_STREAM_INVALID_EVENT", "Provider returned an invalid streaming event."); }
    if (chunk?.error) throw providerStreamError("PROVIDER_STREAM_ERROR", String(chunk.error.message || "Provider stream failed."));
    if (chunk?.usage && typeof chunk.usage === "object") usage = chunk.usage;
    const choice = chunk?.choices?.[0];
    const delta = choice?.delta || {};
    if (typeof delta.content === "string" && delta.content) {
      content += delta.content;
      if (typeof onToken === "function") onToken(delta.content);
    }
    for (const item of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const index = Number.isInteger(item.index) ? item.index : toolCalls.size;
      const current = toolCalls.get(index) || { id: "", type: "function", function: { name: "", arguments: "" } };
      if (item.id) current.id = item.id;
      if (item.type) current.type = item.type;
      if (item.function?.name) current.function.name += item.function.name;
      if (item.function?.arguments) current.function.arguments += item.function.arguments;
      toolCalls.set(index, current);
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
  }
  const calls = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value);
  if (!content.trim() && calls.length === 0) {
    throw providerStreamError("PROVIDER_STREAM_EMPTY", "Provider stream completed without a response.");
  }
  return {
    choices: [{
      message: {
        role: "assistant",
        content,
        ...(calls.length ? { tool_calls: calls } : {})
      },
      finish_reason: finishReason
    }],
    ...(usage ? { usage } : {})
  };
}

async function readGeminiSSE(response, onToken) {
  if (!response?.ok) {
    throw providerStreamError("PROVIDER_STREAM_HTTP_ERROR", "Gemini streaming request failed with HTTP " + Number(response?.status || 0) + ".");
  }
  const parts = [];
  let groundingMetadata = null;
  let usageMetadata = null;
  let text = "";
  for await (const event of readSSEEvents(response.body)) {
    if (event.done) break;
    let chunk;
    try { chunk = JSON.parse(event.data); }
    catch { throw providerStreamError("PROVIDER_STREAM_INVALID_EVENT", "Gemini returned an invalid streaming event."); }
    if (chunk?.usageMetadata && typeof chunk.usageMetadata === "object") usageMetadata = chunk.usageMetadata;
    const candidate = chunk?.candidates?.[0];
    if (!candidate) continue;
    if (candidate.groundingMetadata) groundingMetadata = candidate.groundingMetadata;
    for (const part of Array.isArray(candidate.content?.parts) ? candidate.content.parts : []) {
      if (typeof part.text === "string" && part.text) {
        text += part.text;
        parts.push({ text: part.text });
        if (typeof onToken === "function") onToken(part.text);
      }
      if (part.functionCall?.name) parts.push({ functionCall: part.functionCall });
    }
  }
  if (!text.trim() && !parts.some(part => part.functionCall)) {
    throw providerStreamError("PROVIDER_STREAM_EMPTY", "Gemini stream completed without a response.");
  }
  return {
    candidates: [{
      content: { role: "model", parts },
      ...(groundingMetadata ? { groundingMetadata } : {})
    }],
    ...(usageMetadata ? { usageMetadata } : {})
  };
}

async function readOpenAIAsyncIterable(stream, onToken) {
  if (!stream || typeof stream[Symbol.asyncIterator] !== "function") {
    throw providerStreamError("PROVIDER_STREAM_UNAVAILABLE", "OpenAI did not return a streaming iterator.");
  }
  let content = "";
  const toolCalls = new Map();
  let finishReason = null;
  let usage = null;
  for await (const chunk of stream) {
    if (chunk?.usage && typeof chunk.usage === "object") usage = chunk.usage;
    const choice = chunk?.choices?.[0];
    const delta = choice?.delta || {};
    if (typeof delta.content === "string" && delta.content) {
      content += delta.content;
      if (typeof onToken === "function") onToken(delta.content);
    }
    for (const item of Array.isArray(delta.tool_calls) ? delta.tool_calls : []) {
      const index = Number.isInteger(item.index) ? item.index : toolCalls.size;
      const current = toolCalls.get(index) || { id: "", type: "function", function: { name: "", arguments: "" } };
      if (item.id) current.id = item.id;
      if (item.type) current.type = item.type;
      if (item.function?.name) current.function.name += item.function.name;
      if (item.function?.arguments) current.function.arguments += item.function.arguments;
      toolCalls.set(index, current);
    }
    if (choice?.finish_reason) finishReason = choice.finish_reason;
  }
  const calls = [...toolCalls.entries()].sort((a, b) => a[0] - b[0]).map(([, value]) => value);
  if (!content.trim() && calls.length === 0) {
    throw providerStreamError("PROVIDER_STREAM_EMPTY", "OpenAI stream completed without a response.");
  }
  return {
    choices: [{
      message: { role: "assistant", content, ...(calls.length ? { tool_calls: calls } : {}) },
      finish_reason: finishReason
    }],
    ...(usage ? { usage } : {})
  };
}

module.exports = { readSSEEvents, readOpenAICompatibleSSE, readGeminiSSE, readOpenAIAsyncIterable };
