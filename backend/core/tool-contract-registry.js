"use strict";

/**
 * Typed tool-contract registry for Central Intelligence.
 *
 * Tool execution is deny-by-default. A tool must be registered, enabled,
 * pass its input schema, and receive a positive authorization decision from
 * the caller's per-user permission/consent resolver. This module does not
 * infer permissions from agent role or task text.
 */

const TOOL_NAME = /^[a-z][a-z0-9_.:-]{1,99}$/;

function safeString(value, max = 200) {
  return String(value ?? "").replace(/\u0000/g, "").trim().slice(0, max);
}

function validateValue(value, schema, path = "$", depth = 0) {
  const errors = [];
  if (!schema || typeof schema !== "object" || depth > 12) {
    return [{ path, code: "INVALID_SCHEMA", message: "Schema must be an object and nesting must be bounded." }];
  }

  const type = schema.type;
  const actual = value === null ? "null" : Array.isArray(value) ? "array" : Number.isInteger(value) ? "integer" : typeof value;
  const allowed = Array.isArray(type) ? type : [type];
  const matches = allowed.some(expected => {
    if (expected === "number") return typeof value === "number" && Number.isFinite(value);
    if (expected === "integer") return Number.isInteger(value);
    if (expected === "object") return value !== null && typeof value === "object" && !Array.isArray(value);
    if (expected === "array") return Array.isArray(value);
    if (expected === "null") return value === null;
    return actual === expected;
  });
  if (type && !matches) {
    return [{ path, code: "TYPE_MISMATCH", message: "Expected " + allowed.join("|") + "." }];
  }

  if (typeof value === "string") {
    if (Number.isFinite(schema.maxLength) && value.length > schema.maxLength) errors.push({ path, code: "MAX_LENGTH", message: "String exceeds maximum length." });
    if (Number.isFinite(schema.minLength) && value.length < schema.minLength) errors.push({ path, code: "MIN_LENGTH", message: "String is shorter than minimum length." });
    if (schema.enum && !schema.enum.includes(value)) errors.push({ path, code: "ENUM", message: "Value is not in the allowed set." });
    if (schema.pattern) {
      try { if (!new RegExp(schema.pattern).test(value)) errors.push({ path, code: "PATTERN", message: "String does not match the required pattern." }); }
      catch { errors.push({ path, code: "INVALID_SCHEMA_PATTERN", message: "Registered schema pattern is invalid." }); }
    }
  }

  if (typeof value === "number") {
    if (Number.isFinite(schema.minimum) && value < schema.minimum) errors.push({ path, code: "MINIMUM", message: "Number is below minimum." });
    if (Number.isFinite(schema.maximum) && value > schema.maximum) errors.push({ path, code: "MAXIMUM", message: "Number exceeds maximum." });
  }

  if (Array.isArray(value)) {
    if (Number.isFinite(schema.maxItems) && value.length > schema.maxItems) errors.push({ path, code: "MAX_ITEMS", message: "Array exceeds maximum item count." });
    if (Number.isFinite(schema.minItems) && value.length < schema.minItems) errors.push({ path, code: "MIN_ITEMS", message: "Array has too few items." });
    if (schema.items) value.slice(0, schema.maxItems || 100).forEach((item, index) => errors.push(...validateValue(item, schema.items, path + "[" + index + "]", depth + 1)));
  }

  if (value && typeof value === "object" && !Array.isArray(value)) {
    const properties = schema.properties && typeof schema.properties === "object" ? schema.properties : {};
    for (const key of schema.required || []) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) errors.push({ path: path + "." + key, code: "REQUIRED", message: "Required property is missing." });
    }
    for (const [key, child] of Object.entries(value)) {
      if (!Object.prototype.hasOwnProperty.call(properties, key)) {
        if (schema.additionalProperties === false) errors.push({ path: path + "." + key, code: "UNKNOWN_PROPERTY", message: "Property is not allowed." });
        else if (schema.additionalProperties && typeof schema.additionalProperties === "object") errors.push(...validateValue(child, schema.additionalProperties, path + "." + key, depth + 1));
        continue;
      }
      errors.push(...validateValue(child, properties[key], path + "." + key, depth + 1));
    }
  }

  return errors;
}

class ToolContractRegistry {
  constructor({ authorize = null, clock = () => Date.now() } = {}) {
    this.tools = new Map();
    this.authorize = typeof authorize === "function" ? authorize : null;
    this.clock = clock;
  }

  register({ name, description, inputSchema, execute, enabled = true, risk = "read_only", version = "1.0.0", timeoutMs = 30000 } = {}) {
    const id = safeString(name, 100).toLowerCase();
    if (!TOOL_NAME.test(id)) throw new Error("Tool name must be a stable lowercase identifier.");
    if (!inputSchema || inputSchema.type !== "object") throw new Error("Tool inputSchema must declare type=object.");
    if (typeof execute !== "function") throw new Error("Tool executor function is required.");
    if (!["read_only", "internal_write", "external_side_effect"].includes(risk)) throw new Error("Unsupported tool risk class.");

    this.tools.set(id, {
      name: id,
      description: safeString(description, 500),
      inputSchema: JSON.parse(JSON.stringify(inputSchema)),
      execute,
      enabled: Boolean(enabled),
      risk,
      version: safeString(version, 40) || "1.0.0",
      timeoutMs: Number.isFinite(Number(timeoutMs)) ? Math.max(1000, Math.min(120000, Math.trunc(Number(timeoutMs)))) : 30000
    });
    return this.describe(id);
  }

  unregister(name) { return this.tools.delete(safeString(name, 100).toLowerCase()); }

  describe(name) {
    const tool = this.tools.get(safeString(name, 100).toLowerCase());
    if (!tool) return null;
    return { name: tool.name, description: tool.description, inputSchema: JSON.parse(JSON.stringify(tool.inputSchema)), enabled: tool.enabled, risk: tool.risk, version: tool.version, timeoutMs: tool.timeoutMs };
  }

  list() { return [...this.tools.keys()].sort().map(name => this.describe(name)); }

  validate(name, input) {
    const tool = this.tools.get(safeString(name, 100).toLowerCase());
    if (!tool) return { valid: false, code: "UNKNOWN_TOOL", errors: [] };
    if (!tool.enabled) return { valid: false, code: "TOOL_DISABLED", errors: [] };
    const errors = validateValue(input, tool.inputSchema);
    return { valid: errors.length === 0, code: errors.length ? "INVALID_TOOL_INPUT" : "TOOL_INPUT_VALID", errors };
  }

  async execute({ name, input, userId, taskId = null, consent = null, signal = null, metadata = {} } = {}) {
    const id = safeString(name, 100).toLowerCase();
    const tool = this.tools.get(id);
    if (!tool || !tool.enabled) {
      const error = new Error("Tool is not registered or enabled.");
      error.code = tool ? "TOOL_DISABLED" : "UNKNOWN_TOOL";
      throw error;
    }
    if (!userId) {
      const error = new Error("Authenticated user is required for tool execution.");
      error.code = "AUTHENTICATION_REQUIRED";
      throw error;
    }
    const validation = this.validate(id, input);
    if (!validation.valid) {
      const error = new Error("Tool input did not satisfy its registered schema.");
      error.code = validation.code;
      error.details = validation;
      throw error;
    }
    if (tool.risk === "external_side_effect" && !consent) {
      const error = new Error("Explicit, current consent is required for external side effects.");
      error.code = "EXPLICIT_CONSENT_REQUIRED";
      throw error;
    }
    if (!this.authorize) {
      const error = new Error("No per-user tool permission resolver is configured; execution is denied.");
      error.code = "TOOL_PERMISSION_RESOLVER_UNAVAILABLE";
      throw error;
    }
    const decision = await this.authorize({
      userId,
      tool: this.describe(id),
      taskId,
      consent,
      metadata
    });
    if (decision !== true && decision?.allowed !== true) {
      const error = new Error(safeString(decision?.reason, 300) || "User is not authorized to execute this tool.");
      error.code = "TOOL_PERMISSION_DENIED";
      throw error;
    }

    const startedAt = this.clock();
    const controller = new AbortController();
    let timer = null;
    const abortFromCaller = () => controller.abort(signal?.reason || new Error("Tool execution was cancelled."));
    if (signal?.aborted) abortFromCaller();
    else signal?.addEventListener?.("abort", abortFromCaller, { once: true });
    if (controller.signal.aborted) {
      const error = new Error("Tool execution was cancelled before it started.");
      error.code = "TOOL_EXECUTION_CANCELLED";
      signal?.removeEventListener?.("abort", abortFromCaller);
      throw error;
    }

    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error("Tool execution exceeded its configured deadline.");
        error.code = "TOOL_EXECUTION_TIMEOUT";
        controller.abort(error);
        reject(error);
      }, tool.timeoutMs);
      if (typeof timer.unref === "function") timer.unref();
    });

    try {
      const result = await Promise.race([
        Promise.resolve().then(() => tool.execute({
          input: JSON.parse(JSON.stringify(input)),
          context: { userId, taskId, tool: id, risk: tool.risk, signal: controller.signal, metadata: { ...metadata } }
        })),
        timeout
      ]);
      return {
        tool: id,
        version: tool.version,
        risk: tool.risk,
        result,
        execution: { startedAt, completedAt: this.clock(), durationMs: Math.max(0, this.clock() - startedAt), timeoutMs: tool.timeoutMs }
      };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener?.("abort", abortFromCaller);
    }
  }
}

module.exports = { TOOL_NAME, validateValue, ToolContractRegistry };
