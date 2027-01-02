"use strict";

const { validateArchiveEntries } = require("./n-rendering-power-archive-policy");
const { createHash } = require("node:crypto");
const { createTarParser } = require("./n-rendering-power-tar-parser");
const { createZipParser } = require("./n-rendering-power-zip-parser");

function extractionError(code, message) {
  return Object.assign(new Error(message), { code });
}

function assertSignal(signal) {
  if (signal?.aborted) {
    throw extractionError("N_RP_ARCHIVE_EXTRACTION_ABORTED", "Archive extraction was aborted.");
  }
}

function validateContracts(parser, sink) {
  if (!parser || typeof parser.inspect !== "function" || typeof parser.openEntry !== "function") {
    throw extractionError("N_RP_ARCHIVE_PARSER_UNAVAILABLE", "A trusted archive parser adapter is required.");
  }
  const methods = ["createStaging", "createDirectory", "createFile", "promote", "discard"];
  if (!sink || methods.some(method => typeof sink[method] !== "function")) {
    throw extractionError("N_RP_ARCHIVE_SINK_UNAVAILABLE", "A staging archive sink with atomic promotion is required.");
  }
}

/**
 * Extracts a parser-verified archive into an isolated staging destination.
 * Parser.inspect must reject malformed/truncated archives and verify format
 * checksums. Sink writes must be exclusive, link-safe and confined to staging.
 * The sink must atomically promote the completed staging tree.
 *
 * This module accepts no host filesystem paths and does not implement a parser
 * or filesystem sink. Those adapters must run inside an independently attested
 * isolated builder; this policy layer does not enable build execution.
 */
async function extractValidatedArchive(archive, { parser, sink, signal, limits } = {}) {
  validateContracts(parser, sink);
  assertSignal(signal);
  let staging = null;
  let promoted = false;
  try {
    const rawEntries = await parser.inspect(archive, { signal });
    assertSignal(signal);
    const manifest = validateArchiveEntries(rawEntries, limits);
    staging = await sink.createStaging({ signal });
    if (staging === undefined || staging === null) {
      throw extractionError("N_RP_ARCHIVE_STAGING_FAILED", "Archive staging destination could not be created.");
    }

    for (let index = 0; index < manifest.entries.length; index += 1) {
      assertSignal(signal);
      const entry = manifest.entries[index];
      if (entry.type === "directory") {
        await sink.createDirectory(staging, entry.path, { signal });
        continue;
      }
      const source = await parser.openEntry(archive, rawEntries[index], { signal });
      if (!source || typeof source[Symbol.asyncIterator] !== "function") {
        throw extractionError("N_RP_ARCHIVE_STREAM_INVALID", "Archive parser did not provide a byte stream.");
      }
      const writer = await sink.createFile(staging, entry.path, { signal });
      if (!writer || typeof writer.write !== "function" ||
          typeof writer.commit !== "function" || typeof writer.abort !== "function") {
        throw extractionError("N_RP_ARCHIVE_SINK_UNAVAILABLE", "Archive sink returned an invalid file writer.");
      }
      const hash = createHash("sha256");
      let bytes = 0;
      let committed = false;
      try {
        for await (const chunk of source) {
          assertSignal(signal);
          if (!(Buffer.isBuffer(chunk) || chunk instanceof Uint8Array)) {
            throw extractionError("N_RP_ARCHIVE_STREAM_INVALID", "Archive parser yielded a non-byte stream chunk.");
          }
          const data = Buffer.from(chunk);
          bytes += data.length;
          if (!Number.isSafeInteger(bytes) || bytes > entry.uncompressedSize ||
              bytes > (limits?.maxEntryUncompressedBytes ?? 128 * 1024 * 1024)) {
            throw extractionError("N_RP_ARCHIVE_STREAM_SIZE_MISMATCH", "Archive entry exceeded its declared or configured size.");
          }
          hash.update(data);
          await writer.write(data);
        }
        assertSignal(signal);
        if (bytes !== entry.uncompressedSize) {
          throw extractionError("N_RP_ARCHIVE_STREAM_SIZE_MISMATCH", "Archive entry did not match its declared size.");
        }
        await writer.commit({ bytes, sha256: hash.digest("hex") });
        committed = true;
      } finally {
        if (!committed) {
          try { await writer.abort(); } catch { /* Preserve the original extraction error. */ }
        }
      }
    }
    assertSignal(signal);
    await sink.promote(staging, { signal });
    promoted = true;
    return Object.freeze({
      entryCount: manifest.entryCount,
      totalUncompressedBytes: manifest.totalUncompressedBytes,
      promoted: true
    });
  } catch (error) {
    if (staging !== null && !promoted) {
      let cleanupError = null;
      // One bounded retry lets the sink's retained cleanup capability recover
      // from a transient agent/transport failure without hiding an orphaned stage.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try {
          await sink.discard(staging);
          cleanupError = null;
          break;
        } catch (failure) {
          cleanupError = failure;
        }
      }
      if (cleanupError) {
        throw extractionError(
          "N_RP_ARCHIVE_CLEANUP_UNCONFIRMED",
          "Archive extraction failed and isolated staging cleanup could not be confirmed."
        );
      }
    }
    throw error;
  }
}

async function extractTarArchive(archive, { sink, signal, limits, chunkSize, maxArchiveBytes } = {}) {
  return extractValidatedArchive(archive, {
    parser: createTarParser({ limits, chunkSize, maxArchiveBytes }), sink, signal, limits
  });
}

async function extractZipArchive(archive, { sink, signal, limits, maxArchiveBytes } = {}) {
  return extractValidatedArchive(archive, {
    parser: createZipParser({ limits, maxArchiveBytes }), sink, signal, limits
  });
}

module.exports = { extractValidatedArchive, extractTarArchive, extractZipArchive };
