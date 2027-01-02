"use strict";

const { validateArchiveEntries } = require("./n-rendering-power-archive-policy");

const BLOCK = 512;
const DEFAULT_MAX_ARCHIVE_BYTES = 600 * 1024 * 1024;
const ZERO_BLOCK = Buffer.alloc(BLOCK);

function tarError(code, message) {
  return Object.assign(new Error(message), { code });
}

function readString(block, start, length) {
  const value = block.subarray(start, start + length);
  const nul = value.indexOf(0);
  return value.subarray(0, nul < 0 ? value.length : nul).toString("utf8");
}

function readOctal(block, start, length, field) {
  const raw = block.subarray(start, start + length).toString("ascii").replace(/\0.*$/, "").trim();
  if (!raw) return 0;
  if (!/^[0-7]+$/.test(raw)) {
    throw tarError("N_RP_ARCHIVE_TAR_HEADER_INVALID", "TAR " + field + " field is not valid octal.");
  }
  const value = Number.parseInt(raw, 8);
  if (!Number.isSafeInteger(value) || value < 0) {
    throw tarError("N_RP_ARCHIVE_TAR_HEADER_INVALID", "TAR " + field + " field is outside safe integer bounds.");
  }
  return value;
}

function verifyHeaderChecksum(header) {
  const expected = readOctal(header, 148, 8, "checksum");
  let unsigned = 0;
  let signed = 0;
  for (let index = 0; index < BLOCK; index += 1) {
    const byte = index >= 148 && index < 156 ? 32 : header[index];
    unsigned += byte;
    signed += byte > 127 ? byte - 256 : byte;
  }
  if (expected !== unsigned && expected !== signed) {
    throw tarError("N_RP_ARCHIVE_TAR_CHECKSUM_INVALID", "TAR header checksum does not match.");
  }
}

function isZeroBlock(block) {
  return block.equals(ZERO_BLOCK);
}

function parseTarArchive(archive, options = {}) {
  if (!Buffer.isBuffer(archive) && !(archive instanceof Uint8Array)) {
    throw tarError("N_RP_ARCHIVE_TAR_INPUT_INVALID", "TAR archive must be supplied as bytes.");
  }
  const maxArchiveBytes = options.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES;
  if (!Number.isSafeInteger(maxArchiveBytes) || maxArchiveBytes < BLOCK * 2 || archive.byteLength > maxArchiveBytes) {
    throw tarError("N_RP_ARCHIVE_LIMIT_EXCEEDED", "TAR archive exceeds its configured input size limit.");
  }
  const bytes = Buffer.from(archive);
  if (bytes.length < BLOCK * 2 || bytes.length % BLOCK !== 0) {
    throw tarError("N_RP_ARCHIVE_TAR_TRUNCATED", "TAR archive must contain complete 512-byte blocks and an end marker.");
  }
  const rawEntries = [];
  const manifestEntries = [];
  let offset = 0;
  let sawEnd = false;
  while (offset + BLOCK <= bytes.length) {
    const header = bytes.subarray(offset, offset + BLOCK);
    if (isZeroBlock(header)) {
      if (offset + BLOCK * 2 > bytes.length || !isZeroBlock(bytes.subarray(offset + BLOCK, offset + BLOCK * 2))) {
        throw tarError("N_RP_ARCHIVE_TAR_END_MARKER_INVALID", "TAR archive must end with two zero blocks.");
      }
      for (let tail = offset + BLOCK * 2; tail < bytes.length; tail += 1) {
        if (bytes[tail] !== 0) throw tarError("N_RP_ARCHIVE_TAR_TRAILING_DATA", "TAR archive contains non-zero data after its end marker.");
      }
      sawEnd = true;
      break;
    }
    verifyHeaderChecksum(header);
    const magic = readString(header, 257, 6);
    if (magic !== "ustar" && magic !== "") {
      throw tarError("N_RP_ARCHIVE_TAR_FORMAT_UNSUPPORTED", "Only POSIX ustar and basic legacy TAR headers are supported.");
    }
    const typeFlag = header[156] === 0 ? "0" : String.fromCharCode(header[156]);
    if (!["0", "5"].includes(typeFlag)) {
      throw tarError("N_RP_ARCHIVE_LINK_BLOCKED", "TAR links, extended headers and special entries are not permitted.");
    }
    const name = readString(header, 0, 100);
    const prefix = magic === "ustar" ? readString(header, 345, 155) : "";
    const path = prefix ? prefix + "/" + name : name;
    if (!path) throw tarError("N_RP_ARCHIVE_TAR_HEADER_INVALID", "TAR entry path is empty.");
    const size = readOctal(header, 124, 12, "size");
    const dataOffset = offset + BLOCK;
    const paddedSize = Math.ceil(size / BLOCK) * BLOCK;
    if (!Number.isSafeInteger(dataOffset + paddedSize) || dataOffset + paddedSize > bytes.length) {
      throw tarError("N_RP_ARCHIVE_TAR_TRUNCATED", "TAR entry data is truncated.");
    }
    if (typeFlag === "5" && size !== 0) {
      throw tarError("N_RP_ARCHIVE_TAR_HEADER_INVALID", "TAR directory entry cannot contain file data.");
    }
    const entry = Object.freeze({
      path,
      type: typeFlag === "5" ? "directory" : "file",
      uncompressedSize: size,
      compressedSize: size,
      dataOffset
    });
    rawEntries.push(entry);
    manifestEntries.push({
      path: entry.path,
      type: entry.type,
      uncompressedSize: entry.uncompressedSize,
      compressedSize: entry.compressedSize
    });
    offset = dataOffset + paddedSize;
  }
  if (!sawEnd) throw tarError("N_RP_ARCHIVE_TAR_END_MARKER_INVALID", "TAR archive is missing its two-block end marker.");
  const manifest = validateArchiveEntries(manifestEntries, options.limits);
  return Object.freeze({ bytes, rawEntries: Object.freeze(rawEntries), manifest });
}

function createTarParser(options = {}) {
  const inspectedEntries = new WeakMap();
  return Object.freeze({
    async inspect(archive) {
      const parsed = parseTarArchive(archive, options);
      for (const entry of parsed.rawEntries) inspectedEntries.set(entry, parsed.bytes);
      return parsed.rawEntries;
    },
    async openEntry(_archive, entry) {
      const bytes = entry && inspectedEntries.get(entry);
      if (!bytes || entry.type !== "file") {
        throw tarError("N_RP_ARCHIVE_TAR_ENTRY_NOT_FOUND", "TAR entry was not returned by this parser inspection.");
      }
      const start = entry.dataOffset;
      const end = start + entry.uncompressedSize;
      const chunkSize = options.chunkSize ?? 64 * 1024;
      if (!Number.isSafeInteger(chunkSize) || chunkSize < 1 || chunkSize > 4 * 1024 * 1024) {
        throw tarError("N_RP_ARCHIVE_TAR_CONFIGURATION_INVALID", "TAR parser chunk size is invalid.");
      }
      return (async function* () {
        for (let offset = start; offset < end; offset += chunkSize) {
          yield bytes.subarray(offset, Math.min(end, offset + chunkSize));
        }
      })();
    }
  });
}

module.exports = { BLOCK, DEFAULT_MAX_ARCHIVE_BYTES, parseTarArchive, createTarParser };
