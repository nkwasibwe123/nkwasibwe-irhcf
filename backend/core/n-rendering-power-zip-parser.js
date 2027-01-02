"use strict";

const { Readable } = require("node:stream");
const { createInflateRaw } = require("node:zlib");
const { TextDecoder } = require("node:util");
const { validateArchiveEntries } = require("./n-rendering-power-archive-policy");

const LOCAL = 0x04034b50;
const CENTRAL = 0x02014b50;
const END = 0x06054b50;
const DEFAULT_MAX_ARCHIVE_BYTES = 600 * 1024 * 1024;
const CRC_TABLE = new Uint32Array(256);
for (let n = 0; n < 256; n += 1) {
  let value = n;
  for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
  CRC_TABLE[n] = value >>> 0;
}

function zipError(code, message) {
  return Object.assign(new Error(message), { code });
}

function crc32Update(crc, bytes) {
  let value = crc;
  for (const byte of bytes) value = CRC_TABLE[(value ^ byte) & 0xff] ^ (value >>> 8);
  return value >>> 0;
}

function parseZipArchive(archive, options = {}) {
  if (!Buffer.isBuffer(archive) && !(archive instanceof Uint8Array)) {
    throw zipError("N_RP_ARCHIVE_ZIP_INPUT_INVALID", "ZIP archive must be supplied as bytes.");
  }
  const maxArchiveBytes = options.maxArchiveBytes ?? DEFAULT_MAX_ARCHIVE_BYTES;
  if (!Number.isSafeInteger(maxArchiveBytes) || maxArchiveBytes < 22 || archive.byteLength > maxArchiveBytes) {
    throw zipError("N_RP_ARCHIVE_LIMIT_EXCEEDED", "ZIP archive exceeds its configured input size limit.");
  }
  const bytes = Buffer.from(archive);
  const minimumEnd = Math.max(0, bytes.length - 65557);
  let endOffset = -1;
  for (let offset = bytes.length - 22; offset >= minimumEnd; offset -= 1) {
    if (bytes.readUInt32LE(offset) === END) {
      const commentLength = bytes.readUInt16LE(offset + 20);
      if (offset + 22 + commentLength === bytes.length) { endOffset = offset; break; }
    }
  }
  if (endOffset < 0) throw zipError("N_RP_ARCHIVE_ZIP_DIRECTORY_INVALID", "ZIP end-of-central-directory record is missing or malformed.");
  const disk = bytes.readUInt16LE(endOffset + 4);
  const centralDisk = bytes.readUInt16LE(endOffset + 6);
  const diskEntries = bytes.readUInt16LE(endOffset + 8);
  const totalEntries = bytes.readUInt16LE(endOffset + 10);
  const centralSize = bytes.readUInt32LE(endOffset + 12);
  const centralOffset = bytes.readUInt32LE(endOffset + 16);
  if (disk || centralDisk || diskEntries !== totalEntries || totalEntries === 0xffff ||
      centralSize === 0xffffffff || centralOffset === 0xffffffff ||
      centralOffset + centralSize !== endOffset) {
    throw zipError("N_RP_ARCHIVE_ZIP_FORMAT_UNSUPPORTED", "Multi-disk, ZIP64 and malformed ZIP directory layouts are not supported.");
  }
  if (totalEntries > (options.limits?.maxEntries ?? 20000)) {
    throw zipError("N_RP_ARCHIVE_LIMIT_EXCEEDED", "ZIP entry count exceeds its configured limit.");
  }
  const rawEntries = [];
  const manifestEntries = [];
  const localRanges = [];
  const utf8 = new TextDecoder("utf-8", { fatal: true });
  let cursor = centralOffset;
  for (let index = 0; index < totalEntries; index += 1) {
    if (cursor + 46 > endOffset || bytes.readUInt32LE(cursor) !== CENTRAL) {
      throw zipError("N_RP_ARCHIVE_ZIP_DIRECTORY_INVALID", "ZIP central directory entry is malformed.");
    }
    const madeBy = bytes.readUInt16LE(cursor + 4);
    const flags = bytes.readUInt16LE(cursor + 8);
    const method = bytes.readUInt16LE(cursor + 10);
    const crc = bytes.readUInt32LE(cursor + 16);
    const compressedSize = bytes.readUInt32LE(cursor + 20);
    const uncompressedSize = bytes.readUInt32LE(cursor + 24);
    const nameLength = bytes.readUInt16LE(cursor + 28);
    const extraLength = bytes.readUInt16LE(cursor + 30);
    const commentLength = bytes.readUInt16LE(cursor + 32);
    const startDisk = bytes.readUInt16LE(cursor + 34);
    const externalAttributes = bytes.readUInt32LE(cursor + 38);
    const localOffset = bytes.readUInt32LE(cursor + 42);
    const recordEnd = cursor + 46 + nameLength + extraLength + commentLength;
    if (recordEnd > endOffset || startDisk !== 0 || localOffset === 0xffffffff ||
        compressedSize === 0xffffffff || uncompressedSize === 0xffffffff) {
      throw zipError("N_RP_ARCHIVE_ZIP_DIRECTORY_INVALID", "ZIP entry metadata is truncated or uses unsupported ZIP64 values.");
    }
    if ((flags & 0x0001) || (flags & 0x0040) || (flags & 0x2000)) {
      throw zipError("N_RP_ARCHIVE_ZIP_ENCRYPTION_BLOCKED", "Encrypted ZIP entries are not permitted.");
    }
    if (flags & 0x0008) {
      throw zipError("N_RP_ARCHIVE_ZIP_FLAGS_UNSUPPORTED", "ZIP data-descriptor entries are not supported.");
    }
    if (flags & ~0x0806) {
      throw zipError("N_RP_ARCHIVE_ZIP_FLAGS_UNSUPPORTED", "ZIP entry uses unsupported general-purpose flags.");
    }
    if (![0, 8].includes(method) || (method === 0 && (flags & 0x0006))) {
      throw zipError("N_RP_ARCHIVE_ZIP_METHOD_UNSUPPORTED", "Only stored and DEFLATE ZIP entries are supported.");
    }
    const nameBytes = bytes.subarray(cursor + 46, cursor + 46 + nameLength);
    let path;
    try { path = utf8.decode(nameBytes); }
    catch { throw zipError("N_RP_ARCHIVE_ZIP_NAME_INVALID", "ZIP entry name is not valid UTF-8."); }
    const isDirectory = path.endsWith("/");
    const unixMode = madeBy >> 8 === 3 ? (externalAttributes >>> 16) & 0xffff : 0;
    const fileType = unixMode & 0xf000;
    if (fileType && fileType !== 0x8000 && fileType !== 0x4000) {
      throw zipError("N_RP_ARCHIVE_LINK_BLOCKED", "ZIP links and special filesystem entries are not permitted.");
    }
    const type = isDirectory || fileType === 0x4000 ? "directory" : "file";
    if (type === "directory" && (uncompressedSize !== 0 || compressedSize !== 0)) {
      throw zipError("N_RP_ARCHIVE_ZIP_DIRECTORY_INVALID", "ZIP directory entries cannot contain file data.");
    }
    if (localOffset + 30 > centralOffset || bytes.readUInt32LE(localOffset) !== LOCAL) {
      throw zipError("N_RP_ARCHIVE_ZIP_LOCAL_HEADER_INVALID", "ZIP local file header is missing or outside the data area.");
    }
    const localFlags = bytes.readUInt16LE(localOffset + 6);
    const localMethod = bytes.readUInt16LE(localOffset + 8);
    const localNameLength = bytes.readUInt16LE(localOffset + 26);
    const localExtraLength = bytes.readUInt16LE(localOffset + 28);
    const localNameStart = localOffset + 30;
    const dataOffset = localNameStart + localNameLength + localExtraLength;
    if (localFlags !== flags || localMethod !== method || dataOffset + compressedSize > centralOffset ||
        !bytes.subarray(localNameStart, localNameStart + localNameLength).equals(nameBytes)) {
      throw zipError("N_RP_ARCHIVE_ZIP_LOCAL_HEADER_INVALID", "ZIP local and central entry metadata do not match.");
    }
    if (bytes.readUInt32LE(localOffset + 14) !== crc ||
         bytes.readUInt32LE(localOffset + 18) !== compressedSize ||
        bytes.readUInt32LE(localOffset + 22) !== uncompressedSize) {
      throw zipError("N_RP_ARCHIVE_ZIP_LOCAL_HEADER_INVALID", "ZIP local size or checksum fields do not match the central directory.");
    }
    localRanges.push([localOffset, dataOffset + compressedSize]);
    rawEntries.push(Object.freeze({
      path, type, uncompressedSize, compressedSize, crc, method, dataOffset,
      flags, localOffset
    }));
    manifestEntries.push({ path, type, uncompressedSize, compressedSize });
    cursor = recordEnd;
  }
  if (cursor !== endOffset) throw zipError("N_RP_ARCHIVE_ZIP_DIRECTORY_INVALID", "ZIP central directory size does not match its entries.");
  localRanges.sort((a, b) => a[0] - b[0]);
  for (let index = 1; index < localRanges.length; index += 1) {
    if (localRanges[index][0] < localRanges[index - 1][1]) {
      throw zipError("N_RP_ARCHIVE_ZIP_LOCAL_HEADER_INVALID", "ZIP local entry records overlap.");
    }
  }
  const manifest = validateArchiveEntries(manifestEntries, options.limits);
  return Object.freeze({ bytes, rawEntries: Object.freeze(rawEntries), manifest });
}

function createZipParser(options = {}) {
  const inspectedEntries = new WeakMap();
  return Object.freeze({
    async inspect(archive) {
      const parsed = parseZipArchive(archive, options);
      for (const entry of parsed.rawEntries) inspectedEntries.set(entry, parsed.bytes);
      return parsed.rawEntries;
    },
    async openEntry(_archive, entry) {
      const bytes = entry && inspectedEntries.get(entry);
      if (!bytes || entry.type !== "file") {
        throw zipError("N_RP_ARCHIVE_ZIP_ENTRY_NOT_FOUND", "ZIP entry was not returned by this parser inspection.");
      }
      const compressed = bytes.subarray(entry.dataOffset, entry.dataOffset + entry.compressedSize);
      const source = Readable.from([compressed]);
      const stream = entry.method === 8 ? source.pipe(createInflateRaw()) : source;
      const expectedCrc = entry.crc;
      const expectedBytes = entry.uncompressedSize;
      return (async function* () {
        let crc = 0xffffffff;
        let total = 0;
        try {
          for await (const chunk of stream) {
            const data = Buffer.from(chunk);
            total += data.length;
            if (!Number.isSafeInteger(total) || total > expectedBytes) {
              throw zipError("N_RP_ARCHIVE_STREAM_SIZE_MISMATCH", "ZIP entry expanded beyond its declared size.");
            }
            crc = crc32Update(crc, data);
            yield data;
          }
          if (total !== expectedBytes || ((crc ^ 0xffffffff) >>> 0) !== expectedCrc) {
            throw zipError("N_RP_ARCHIVE_ZIP_CRC_INVALID", "ZIP entry size or CRC-32 verification failed.");
          }
        } catch (error) {
          stream.destroy();
          throw error;
        }
      })();
    }
  });
}

module.exports = { DEFAULT_MAX_ARCHIVE_BYTES, parseZipArchive, createZipParser };
