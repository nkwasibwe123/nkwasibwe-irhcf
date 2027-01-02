"use strict";

const { createHash, randomUUID } = require("node:crypto");
const { normalizeArchiveEntryPath } = require("./n-rendering-power-archive-policy");

function providerError(code, message) {
  return Object.assign(new Error(message), { code });
}

const REQUIRED_OPERATIONS = Object.freeze([
  "workspace.create",
  "workspace.mkdir",
  "workspace.file.open",
  "workspace.file.write",
  "workspace.file.commit",
  "workspace.file.abort",
  "workspace.promote",
  "workspace.discard"
]);

/**
 * Creates the control-plane adapter for a separately running isolated builder
 * agent. The transport is deliberately an injected capability, not a shell,
 * Docker socket, host path or arbitrary command interface.
 *
 * The agent must implement the documented RPC contract and enforce all
 * filesystem confinement/no-follow guarantees inside its own microVM/gVisor/
 * Kata boundary. This adapter does not create that boundary itself.
 */
function createIsolatedBuilderWorkspaceProvider({
  agent,
  verifyIsolation,
  maxChunkBytes = 4 * 1024 * 1024,
  maxFileBytes = 512 * 1024 * 1024
} = {}) {
  if (!agent || typeof agent.request !== "function" ||
      typeof agent.id !== "string" ||
      agent.isolationVerified !== true ||
      typeof verifyIsolation !== "function" ||
      verifyIsolation(agent, agent.isolationEvidence) !== true) {
    throw providerError("N_RP_BUILDER_AGENT_UNVERIFIED", "An independently attested isolated builder agent is required.");
  }
  if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes < 1 || maxChunkBytes > 4 * 1024 * 1024) {
    throw providerError("N_RP_BUILDER_AGENT_CONFIGURATION_INVALID", "Builder agent chunk bound is invalid.");
  }
  if (!Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 || maxFileBytes > 2 * 1024 * 1024 * 1024) {
    throw providerError("N_RP_BUILDER_AGENT_CONFIGURATION_INVALID", "Builder agent file bound is invalid.");
  }
  if (!Array.isArray(agent.operations) ||
      REQUIRED_OPERATIONS.some(operation => !agent.operations.includes(operation))) {
    throw providerError("N_RP_BUILDER_AGENT_CAPABILITY_MISSING", "Builder agent does not advertise the complete confined workspace protocol.");
  }

  const workspaces = new WeakMap();
  const writers = new WeakMap();

  async function request(operation, payload, signal) {
    if (signal?.aborted) throw providerError("N_RP_BUILDER_AGENT_ABORTED", "Builder workspace request was aborted.");
    const result = await agent.request(Object.freeze({
      requestId: randomUUID(),
      operation,
      payload: Object.freeze(payload),
      deadlineMs: 30000
    }), { signal });
    // A transport may resolve concurrently with cancellation. Never treat a
    // late success as permission to continue a cancelled workspace operation.
    if (signal?.aborted) {
      throw providerError("N_RP_BUILDER_AGENT_ABORTED", "Builder workspace request was aborted.");
    }
    if (!result || typeof result !== "object" || result.ok !== true) {
      const code = typeof result?.code === "string" && /^[A-Z0-9_]{3,100}$/.test(result.code)
        ? result.code : "N_RP_BUILDER_AGENT_REQUEST_FAILED";
      throw providerError(code, "Isolated builder agent rejected the workspace operation.");
    }
    return result.data;
  }

  function workspaceId(token) {
    const id = token && typeof token === "object" ? workspaces.get(token) : null;
    if (typeof id !== "string") throw providerError("N_RP_BUILDER_AGENT_WORKSPACE_INVALID", "Workspace capability is invalid or expired.");
    return id;
  }

  return Object.freeze({
    id: agent.id,
    isolationVerified: true,
    isolationEvidence: agent.isolationEvidence,
    costClass: "zero-cost-local",
    async createStaging({ signal } = {}) {
      const data = await request("workspace.create", {
        purpose: "validated-archive-extraction",
        ephemeral: true,
        networkPolicy: "deny-by-default"
      }, signal);
      if (!data || typeof data.workspaceId !== "string" ||
          !/^[A-Za-z0-9_-]{16,128}$/.test(data.workspaceId)) {
        throw providerError("N_RP_BUILDER_AGENT_RESPONSE_INVALID", "Builder agent returned an invalid workspace capability.");
      }
      const token = Object.freeze({ capability: "isolated-builder-workspace" });
      workspaces.set(token, data.workspaceId);
      return token;
    },
    async createDirectory(token, path, options = {}) {
      const normalized = normalizeArchiveEntryPath(path);
      if (options.exclusive !== true || options.noFollow !== true || options.confined !== true) {
        throw providerError("N_RP_BUILDER_AGENT_POLICY_REQUIRED", "Directory creation requires exclusive no-follow confinement.");
      }
      await request("workspace.mkdir", {
        workspaceId: workspaceId(token), path: normalized,
        exclusive: true, noFollow: true, confined: true
      }, options.signal);
    },
    async createFile(token, path, options = {}) {
      const normalized = normalizeArchiveEntryPath(path);
      if (options.exclusive !== true || options.noFollow !== true ||
          options.confined !== true || options.mode !== "write-new") {
        throw providerError("N_RP_BUILDER_AGENT_POLICY_REQUIRED", "File creation requires exclusive no-follow write-new confinement.");
      }
      const data = await request("workspace.file.open", {
        workspaceId: workspaceId(token), path: normalized,
        exclusive: true, noFollow: true, confined: true, mode: "write-new"
      }, options.signal);
      if (!data || typeof data.writerId !== "string" ||
          !/^[A-Za-z0-9_-]{16,128}$/.test(data.writerId)) {
        throw providerError("N_RP_BUILDER_AGENT_RESPONSE_INVALID", "Builder agent returned an invalid file-writer capability.");
      }
      const writer = Object.freeze({});
      writers.set(writer, {
        workspaceId: workspaceId(token), writerId: data.writerId, state: "open",
        bytes: 0, queuedBytes: 0, hash: createHash("sha256"),
        pending: Promise.resolve(), writeError: null, commitRequested: false
      });
      return {
        write(chunk) {
          const state = writers.get(writer);
          if (!state || state.state !== "open" || state.commitRequested) {
            throw providerError("N_RP_BUILDER_AGENT_WRITER_CLOSED", "File writer is no longer open for writes.");
          }
          if (!Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array)) {
            throw providerError("N_RP_BUILDER_AGENT_CHUNK_INVALID", "File writer accepts byte chunks only.");
          }
          const bytes = Buffer.from(chunk);
          if (bytes.length > maxChunkBytes) throw providerError("N_RP_BUILDER_AGENT_CHUNK_LIMIT", "File chunk exceeds the configured bound.");
          if (state.queuedBytes + bytes.length > maxFileBytes) throw providerError("N_RP_BUILDER_AGENT_FILE_LIMIT", "File exceeds the configured uncompressed byte bound.");
          state.queuedBytes += bytes.length;
          const operation = state.pending.then(async () => {
            if (state.writeError) throw state.writeError;
            await request("workspace.file.write", {
              workspaceId: state.workspaceId, writerId: state.writerId,
              bytesBase64: bytes.toString("base64")
            }, options.signal);
            state.hash.update(bytes);
            state.bytes += bytes.length;
          });
          state.pending = operation.catch(error => {
            state.writeError = error;
            throw error;
          });
          return operation;
        },
        async commit(metadata) {
          const state = writers.get(writer);
          if (!state || state.state !== "open" || state.commitRequested) {
            throw providerError("N_RP_BUILDER_AGENT_WRITER_CLOSED", "File writer is no longer open.");
          }
          state.commitRequested = true;
          try {
            await state.pending;
            if (state.writeError) throw state.writeError;
            if (!metadata || !Number.isSafeInteger(metadata.bytes) ||
                !/^[a-f0-9]{64}$/.test(String(metadata.sha256 || "")) ||
                metadata.bytes !== state.bytes || metadata.sha256 !== state.hash.copy().digest("hex")) {
              throw providerError("N_RP_BUILDER_AGENT_METADATA_INVALID", "File commit metadata does not match the bytes streamed through this writer.");
            }
            await request("workspace.file.commit", {
              workspaceId: state.workspaceId, writerId: state.writerId,
              bytes: metadata.bytes, sha256: metadata.sha256
            }, options.signal);
            state.state = "committed";
          } catch (error) {
            state.commitRequested = false;
            throw error;
          }
        },
        async abort() {
          const state = writers.get(writer);
          if (!state || state.state !== "open") return;
          state.commitRequested = true;
          try {
            await state.pending.catch(() => {});
            await request("workspace.file.abort", {
              workspaceId: state.workspaceId, writerId: state.writerId
            });
          } finally { state.state = "aborted"; }
        }
      };
    },
    async promote(token, options = {}) {
      if (options.atomic !== true || options.noFollow !== true || options.confined !== true) {
        throw providerError("N_RP_BUILDER_AGENT_POLICY_REQUIRED", "Workspace promotion requires atomic no-follow confinement.");
      }
      const id = workspaceId(token);
      await request("workspace.promote", {
        workspaceId: id, atomic: true, noFollow: true, confined: true
      }, options.signal);
      workspaces.delete(token);
    },
    async discard(token, options = {}) {
      const id = workspaceId(token);
      await request("workspace.discard", {
        workspaceId: id, recursive: options.recursive === true,
        noFollow: true, confined: true
      }, options.signal);
      workspaces.delete(token);
    }
  });
}

module.exports = { REQUIRED_OPERATIONS, createIsolatedBuilderWorkspaceProvider };
