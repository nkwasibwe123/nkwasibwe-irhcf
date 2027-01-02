"use strict";

const { normalizeArchiveEntryPath } = require("./n-rendering-power-archive-policy");

function sinkError(code, message) {
  return Object.assign(new Error(message), { code });
}

/**
 * Wraps an independently isolated builder's filesystem capability.
 * This adapter deliberately has no host filesystem implementation. The driver
 * must operate inside the attested builder workspace and provide exclusive,
 * no-follow file creation plus atomic workspace promotion.
 */
function createIsolatedArchiveSink({ provider, verifyIsolation } = {}) {
  if (!provider || typeof provider.id !== "string" ||
      provider.isolationVerified !== true ||
      typeof verifyIsolation !== "function" ||
      verifyIsolation(provider, provider.isolationEvidence) !== true) {
    throw sinkError("N_RP_ARCHIVE_SINK_ISOLATION_UNVERIFIED", "Archive sink requires independently verified builder isolation.");
  }
  const methods = ["createStaging", "createDirectory", "createFile", "promote", "discard"];
  if (methods.some(method => typeof provider[method] !== "function")) {
    throw sinkError("N_RP_ARCHIVE_SINK_UNAVAILABLE", "Isolated builder does not implement the confined archive workspace contract.");
  }

  const sessions = new WeakMap();
  let sequence = 0;

  function getSession(token) {
    const session = token && typeof token === "object" ? sessions.get(token) : null;
    if (!session || session.state !== "staging") {
      throw sinkError("N_RP_ARCHIVE_STAGING_INVALID", "Archive staging handle is invalid or no longer writable.");
    }
    return session;
  }

  function reservePath(session, inputPath, type) {
    const path = normalizeArchiveEntryPath(inputPath);
    const folded = path.toLowerCase();
    if (session.paths.has(folded)) {
      throw sinkError("N_RP_ARCHIVE_DUPLICATE_PATH", "Archive sink rejected a duplicate or case-colliding path.");
    }
    const segments = path.split("/");
    for (let index = 1; index < segments.length; index += 1) {
      const ancestor = segments.slice(0, index).join("/").toLowerCase();
      if (session.types.get(ancestor) === "file") {
        throw sinkError("N_RP_ARCHIVE_PATH_CONFLICT", "Archive sink rejected a file used as a parent directory.");
      }
    }
    if (type === "file") {
      const prefix = folded + "/";
      for (const existing of session.paths) {
        if (existing.startsWith(prefix)) {
          throw sinkError("N_RP_ARCHIVE_PATH_CONFLICT", "Archive sink rejected a file path that conflicts with an existing child.");
        }
      }
    }
    session.paths.add(folded);
    session.types.set(folded, type);
    return path;
  }

  return Object.freeze({
    async createStaging({ signal } = {}) {
      if (signal?.aborted) throw sinkError("N_RP_ARCHIVE_EXTRACTION_ABORTED", "Archive staging was aborted.");
      const workspace = await provider.createStaging({ signal, purpose: "validated-archive-extraction" });
      if (!workspace || typeof workspace !== "object") {
        throw sinkError("N_RP_ARCHIVE_STAGING_FAILED", "Isolated builder did not return a workspace capability.");
      }
      if (signal?.aborted) {
        try {
          await provider.discard(workspace, { recursive: true, noFollow: true, confined: true });
        } catch {
          throw sinkError("N_RP_ARCHIVE_CLEANUP_UNCONFIRMED", "Aborted archive staging could not be confirmed as discarded.");
        }
        throw sinkError("N_RP_ARCHIVE_EXTRACTION_ABORTED", "Archive staging was aborted.");
      }
      const token = Object.freeze({ providerId: provider.id, sequence: ++sequence });
      sessions.set(token, {
        workspace,
        state: "staging",
        paths: new Set(),
        types: new Map(),
        activeWriters: 0
      });
      return token;
    },

    async createDirectory(token, inputPath, { signal } = {}) {
      const session = getSession(token);
      if (signal?.aborted) throw sinkError("N_RP_ARCHIVE_EXTRACTION_ABORTED", "Archive directory creation was aborted.");
      const path = reservePath(session, inputPath, "directory");
      try {
        await provider.createDirectory(session.workspace, path, {
          signal, exclusive: true, noFollow: true, confined: true
        });
      } catch (error) {
        session.paths.delete(path.toLowerCase());
        session.types.delete(path.toLowerCase());
        throw error;
      }
    },

    async createFile(token, inputPath, { signal } = {}) {
      const session = getSession(token);
      if (signal?.aborted) throw sinkError("N_RP_ARCHIVE_EXTRACTION_ABORTED", "Archive file creation was aborted.");
      const path = reservePath(session, inputPath, "file");
      let writer;
      try {
        writer = await provider.createFile(session.workspace, path, {
          signal, exclusive: true, noFollow: true, confined: true, mode: "write-new"
        });
        if (!writer || typeof writer.write !== "function" ||
            typeof writer.commit !== "function" || typeof writer.abort !== "function") {
          if (writer && typeof writer.abort === "function") {
            try { await writer.abort(); } catch { /* staging discard remains the final cleanup boundary */ }
          }
          throw sinkError("N_RP_ARCHIVE_SINK_UNAVAILABLE", "Isolated builder returned an invalid confined file writer.");
        }
      } catch (error) {
        session.paths.delete(path.toLowerCase());
        session.types.delete(path.toLowerCase());
        throw error;
      }
      session.activeWriters += 1;
      let state = "open";
      const finish = () => {
        if (state === "open") {
          state = "closed";
          session.activeWriters = Math.max(0, session.activeWriters - 1);
        }
      };
      return Object.freeze({
        async write(chunk) {
          if (state !== "open" || getSession(token) !== session) {
            throw sinkError("N_RP_ARCHIVE_WRITER_CLOSED", "Archive file writer is no longer open.");
          }
          if (signal?.aborted) throw sinkError("N_RP_ARCHIVE_EXTRACTION_ABORTED", "Archive file write was aborted.");
          if (!Buffer.isBuffer(chunk) && !(chunk instanceof Uint8Array)) {
            throw sinkError("N_RP_ARCHIVE_STREAM_INVALID", "Archive sink accepts byte chunks only.");
          }
          await writer.write(Buffer.from(chunk));
        },
        async commit(metadata) {
          if (state !== "open") throw sinkError("N_RP_ARCHIVE_WRITER_CLOSED", "Archive file writer is no longer open.");
          if (signal?.aborted) throw sinkError("N_RP_ARCHIVE_EXTRACTION_ABORTED", "Archive file commit was aborted.");
          await writer.commit(metadata);
          finish();
        },
        async abort() {
          if (state !== "open") return;
          try { await writer.abort(); } finally { finish(); }
        }
      });
    },

    async promote(token, { signal } = {}) {
      const session = getSession(token);
      if (signal?.aborted) throw sinkError("N_RP_ARCHIVE_EXTRACTION_ABORTED", "Archive promotion was aborted.");
      if (session.activeWriters !== 0) {
        throw sinkError("N_RP_ARCHIVE_WRITER_ACTIVE", "Archive staging cannot be promoted while file writers remain open.");
      }
      await provider.promote(session.workspace, {
        signal, atomic: true, noFollow: true, confined: true
      });
      session.state = "promoted";
      sessions.delete(token);
    },

    async discard(token) {
      const session = token && typeof token === "object" ? sessions.get(token) : null;
      if (!session || !["staging", "cleanup-unconfirmed"].includes(session.state)) return;
      session.state = "discarding";
      try {
        await provider.discard(session.workspace, { recursive: true, noFollow: true, confined: true });
      } catch (error) {
        session.state = "cleanup-unconfirmed";
        throw sinkError("N_RP_ARCHIVE_CLEANUP_UNCONFIRMED", "Isolated builder did not confirm archive staging cleanup.");
      } finally {
        if (session.state !== "cleanup-unconfirmed") {
          session.state = "discarded";
          sessions.delete(token);
        }
      }
    }
  });
}

module.exports = { createIsolatedArchiveSink };
