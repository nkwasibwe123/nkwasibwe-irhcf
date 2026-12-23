"use strict";

(function attachOfficeTextExtractor(root, factory) {
  const api = factory();
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root) root.IRHCFOfficeTextExtractor = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function createOfficeTextExtractor() {
  const MAX_FILE_BYTES = 10 * 1024 * 1024;
  const MAX_TOTAL_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
  const MAX_ENTRY_BYTES = 8 * 1024 * 1024;
  const MAX_OUTPUT_CHARACTERS = 80000;
  const decoder = new TextDecoder("utf-8");

  const PDFJS_VERSION = "4.10.38";
  let pdfJsPromise = null;

  async function loadPdfJs() {
    if (!pdfJsPromise) {
      pdfJsPromise = import("https://cdnjs.cloudflare.com/ajax/libs/pdf.js/" + PDFJS_VERSION + "/pdf.min.mjs")
        .then(pdfjs => {
          if (!pdfjs || typeof pdfjs.getDocument !== "function") throw fail("PDF reader unavailable.", "PDF_READER_UNAVAILABLE");
          pdfjs.GlobalWorkerOptions.workerSrc = "https://cdnjs.cloudflare.com/ajax/libs/pdf.js/" + PDFJS_VERSION + "/pdf.worker.min.mjs";
          return pdfjs;
        })
        .catch(() => {
          pdfJsPromise = null;
          throw fail("PDF reader ntiyabashije gufunguka. Reba internet wongere ugerageze.", "PDF_READER_UNAVAILABLE");
        });
    }
    return pdfJsPromise;
  }

  async function extractPdfText(file, suppliedPdfjs) {
    if (!file || typeof file.arrayBuffer !== "function" || !String(file.name || "").toLowerCase().endsWith(".pdf")) {
      throw fail("PDF file is invalid.", "PDF_FILE_INVALID");
    }
    if (!Number.isFinite(Number(file.size)) || Number(file.size) <= 0 || Number(file.size) > MAX_FILE_BYTES) {
      throw fail("PDF igomba kuba itarengeje 10 MB.", "PDF_FILE_TOO_LARGE");
    }
    const pdfjs = suppliedPdfjs || await loadPdfJs();
    const bytes = new Uint8Array(await file.arrayBuffer());
    let document;
    try {
      document = await pdfjs.getDocument({ data: bytes, isEvalSupported: false, useWorkerFetch: false }).promise;
      if (!document.numPages || document.numPages > 100) throw fail("PDF igomba kuba ifite impapuro 1 kugeza kuri 100.", "PDF_PAGE_LIMIT");
      const pages = [];
      let total = 0;
      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber++) {
        const page = await document.getPage(pageNumber);
        const content = await page.getTextContent();
        const parts = [];
        for (const item of content.items || []) {
          if (typeof item.str !== "string") continue;
          parts.push(item.str);
          if (item.hasEOL) parts.push("\\n");
        }
        const pageText = parts.join("").replace(/[ \\t]+\\n/g, "\\n").trim();
        if (pageText) pages.push(pageText);
        total += pageText.length;
        if (total > MAX_OUTPUT_CHARACTERS) throw fail("PDF text irenze inyuguti 80,000.", "PDF_TEXT_TOO_LARGE");
        page.cleanup?.();
      }
      const output = pages.join("\\n\\n").trim();
      if (!output) throw fail("Iyi PDF nta nyandiko isomeka irimo. Ishobora kuba ari scan; OCR ntirashyigikirwa.", "PDF_TEXT_MISSING");
      return output;
    } catch (error) {
      if (error && error.code) throw error;
      throw fail("PDF ntiyashoboye gusomwa; ishobora kuba yangiritse cyangwa ifunze.", "PDF_PARSE_FAILED");
    } finally {
      try { await document?.destroy?.(); } catch (_) {}
    }
  }


  function fail(message, code) {
    return Object.assign(new Error(message), { code });
  }

  function parseZipEntries(buffer) {
    const bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    if (bytes.byteLength < 22) throw fail("Office file is not a valid ZIP document.", "OFFICE_ZIP_INVALID");
    const min = Math.max(0, bytes.byteLength - 65557);
    let eocd = -1;
    for (let i = bytes.byteLength - 22; i >= min; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw fail("Office file ZIP directory was not found.", "OFFICE_ZIP_DIRECTORY_MISSING");
    const disk = view.getUint16(eocd + 4, true);
    const centralDisk = view.getUint16(eocd + 6, true);
    const diskEntries = view.getUint16(eocd + 8, true);
    const totalEntries = view.getUint16(eocd + 10, true);
    const centralSize = view.getUint32(eocd + 12, true);
    const centralOffset = view.getUint32(eocd + 16, true);
    if (disk || centralDisk || diskEntries !== totalEntries || totalEntries === 0xffff ||
        centralSize === 0xffffffff || centralOffset === 0xffffffff) {
      throw fail("Multi-disk and ZIP64 Office documents are not supported.", "OFFICE_ZIP64_UNSUPPORTED");
    }
    if (totalEntries > 2000 || centralOffset + centralSize > eocd) {
      throw fail("Office document has an invalid or excessive ZIP directory.", "OFFICE_ZIP_DIRECTORY_INVALID");
    }
    const entries = new Map();
    let offset = centralOffset;
    let totalUncompressed = 0;
    for (let i = 0; i < totalEntries; i++) {
      if (offset + 46 > bytes.byteLength || view.getUint32(offset, true) !== 0x02014b50) {
        throw fail("Office document ZIP directory entry is invalid.", "OFFICE_ZIP_ENTRY_INVALID");
      }
      const flags = view.getUint16(offset + 8, true);
      const method = view.getUint16(offset + 10, true);
      const compressedSize = view.getUint32(offset + 20, true);
      const uncompressedSize = view.getUint32(offset + 24, true);
      const nameLength = view.getUint16(offset + 28, true);
      const extraLength = view.getUint16(offset + 30, true);
      const commentLength = view.getUint16(offset + 32, true);
      const localOffset = view.getUint32(offset + 42, true);
      const end = offset + 46 + nameLength + extraLength + commentLength;
      if (end > bytes.byteLength) throw fail("Office document ZIP entry is truncated.", "OFFICE_ZIP_ENTRY_INVALID");
      const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength)).replace(/\\/g, "/");
      if (name.startsWith("/") || name.split("/").includes("..")) {
        throw fail("Office document contains an unsafe archive path.", "OFFICE_ZIP_PATH_INVALID");
      }
      if (flags & 1) throw fail("Password-protected Office documents are not supported.", "OFFICE_ENCRYPTED_UNSUPPORTED");
      if (method !== 0 && method !== 8) throw fail("Office document uses an unsupported ZIP compression method.", "OFFICE_COMPRESSION_UNSUPPORTED");
      if (uncompressedSize > MAX_ENTRY_BYTES) throw fail("Office document contains an oversized entry.", "OFFICE_ENTRY_TOO_LARGE");
      totalUncompressed += uncompressedSize;
      if (totalUncompressed > MAX_TOTAL_UNCOMPRESSED_BYTES) throw fail("Office document expands beyond the safe size limit.", "OFFICE_EXPANSION_TOO_LARGE");
      if (entries.has(name)) throw fail("Office document contains duplicate archive entries.", "OFFICE_DUPLICATE_ENTRY");
      entries.set(name, { name, method, compressedSize, uncompressedSize, localOffset });
      offset = end;
    }
    return { bytes, view, entries };
  }

  async function readZipEntry(zip, entry) {
    const { bytes, view } = zip;
    const offset = entry.localOffset;
    if (offset + 30 > bytes.byteLength || view.getUint32(offset, true) !== 0x04034b50) {
      throw fail("Office document ZIP data entry is invalid.", "OFFICE_ZIP_ENTRY_INVALID");
    }
    const nameLength = view.getUint16(offset + 26, true);
    const extraLength = view.getUint16(offset + 28, true);
    const start = offset + 30 + nameLength + extraLength;
    const end = start + entry.compressedSize;
    if (end > bytes.byteLength) throw fail("Office document data is truncated.", "OFFICE_ZIP_ENTRY_INVALID");
    const compressed = bytes.subarray(start, end);
    let output;
    if (entry.method === 0) {
      output = compressed.slice();
    } else {
      if (typeof DecompressionStream !== "function") {
        throw fail("This browser cannot safely decompress Office documents. Update Chrome and try again.", "OFFICE_DECOMPRESSION_UNAVAILABLE");
      }
      try {
        const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
        output = new Uint8Array(await new Response(stream).arrayBuffer());
      } catch {
        throw fail("Office document decompression failed.", "OFFICE_DECOMPRESSION_FAILED");
      }
    }
    if (output.byteLength !== entry.uncompressedSize) {
      throw fail("Office document entry size did not match its ZIP directory.", "OFFICE_ENTRY_SIZE_MISMATCH");
    }
    return decoder.decode(output);
  }

  function decodeXmlText(value) {
    return String(value)
      .replace(/&lt;/g, "<")
      .replace(/&gt;/g, ">")
      .replace(/&quot;/g, '"')
      .replace(/&apos;/g, "'")
      .replace(/&amp;/g, "&")
      .replace(/&#(\d+);/g, (_, n) => {
        const code = Number(n);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      })
      .replace(/&#x([0-9a-f]+);/gi, (_, n) => {
        const code = parseInt(n, 16);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : "";
      });
  }

  function extractXmlParagraphText(xml) {
    const paragraphs = [];
    const paragraphPattern = /<(?:w|a):p\b[^>]*>([\s\S]*?)<\/(?:w|a):p>/g;
    let paragraph;
    while ((paragraph = paragraphPattern.exec(String(xml)))) {
      const textParts = [];
      const textPattern = /<(?:w|a):t\b[^>]*>([\s\S]*?)<\/(?:w|a):t>/g;
      let match;
      while ((match = textPattern.exec(paragraph[1]))) textParts.push(decodeXmlText(match[1]));
      if (textParts.length) paragraphs.push(textParts.join(""));
    }
    return paragraphs.join("\n");
  }

  function extractSpreadsheetText(sharedStringsXml, worksheetXmls) {
    const sharedStrings = [];
    const sharedPattern = /<(?:[A-Za-z0-9_]+:)?si\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?si>/g;
    let sharedMatch;
    while ((sharedMatch = sharedPattern.exec(String(sharedStringsXml || "")))) {
      const textParts = [];
      const textPattern = /<(?:[A-Za-z0-9_]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?t>/g;
      let textMatch;
      while ((textMatch = textPattern.exec(sharedMatch[1]))) textParts.push(decodeXmlText(textMatch[1]));
      sharedStrings.push(textParts.join(""));
    }
    const outputRows = [];
    for (const xml of worksheetXmls) {
      const rowPattern = /<(?:[A-Za-z0-9_]+:)?row\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?row>/g;
      let rowMatch;
      while ((rowMatch = rowPattern.exec(String(xml)))) {
        const values = [];
        const cellPattern = /<(?:[A-Za-z0-9_]+:)?c\b([^>]*)>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?c>/g;
        let cellMatch;
        while ((cellMatch = cellPattern.exec(rowMatch[1]))) {
          const cellType = cellMatch[1].match(/\bt=["']([^"']+)["']/)?.[1] || "";
          const value = cellMatch[2].match(/<(?:[A-Za-z0-9_]+:)?v\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?v>/)?.[1];
          if (cellType === "s" && value !== undefined) {
            const index = Number(value.trim());
            values.push(Number.isInteger(index) && index >= 0 ? (sharedStrings[index] || "") : "");
          } else if (cellType === "inlineStr") {
            const textParts = [];
            const textPattern = /<(?:[A-Za-z0-9_]+:)?t\b[^>]*>([\s\S]*?)<\/(?:[A-Za-z0-9_]+:)?t>/g;
            let textMatch;
            while ((textMatch = textPattern.exec(cellMatch[2]))) textParts.push(decodeXmlText(textMatch[1]));
            values.push(textParts.join(""));
          } else {
            values.push(value === undefined ? "" : decodeXmlText(value));
          }
        }
        if (values.some(value => value !== "")) outputRows.push(values.join("\t"));
        if (outputRows.join("\n").length > MAX_OUTPUT_CHARACTERS) {
          throw fail("Extracted spreadsheet text exceeds 80,000 characters.", "OFFICE_TEXT_TOO_LARGE");
        }
      }
    }
    return outputRows.join("\n").trim();
  }

  async function extractOfficeText(file) {
    if (!file || typeof file.arrayBuffer !== "function") throw fail("Office document file is unavailable.", "OFFICE_FILE_INVALID");
    if (Number(file.size) > MAX_FILE_BYTES) throw fail("Word, PowerPoint or Excel file must be 10 MB or smaller.", "OFFICE_FILE_TOO_LARGE");
    const name = String(file.name || "").toLowerCase();
    const type = name.endsWith(".docx") ? "docx" : name.endsWith(".pptx") ? "pptx" : name.endsWith(".xlsx") ? "xlsx" : "";
    if (!type) throw fail("Only DOCX, PPTX and XLSX documents are supported here.", "OFFICE_TYPE_UNSUPPORTED");
    const zip = parseZipEntries(await file.arrayBuffer());
    if (type === "xlsx") {
      const sharedEntry = zip.entries.get("xl/sharedStrings.xml");
      const sharedXml = sharedEntry ? await readZipEntry(zip, sharedEntry) : "";
      const worksheets = [...zip.entries.values()]
        .filter(entry => /^xl\/worksheets\/sheet\d+\.xml$/i.test(entry.name))
        .sort((a, b) => Number(a.name.match(/(\d+)\.xml$/)?.[1] || 0) - Number(b.name.match(/(\d+)\.xml$/)?.[1] || 0));
      if (!worksheets.length) throw fail("No readable worksheet was found in this Excel file.", "OFFICE_TEXT_MISSING");
      const worksheetXmls = [];
      for (const entry of worksheets) worksheetXmls.push(await readZipEntry(zip, entry));
      const spreadsheetText = extractSpreadsheetText(sharedXml, worksheetXmls);
      if (!spreadsheetText) throw fail("No readable cell text was found in this Excel file.", "OFFICE_TEXT_MISSING");
      return spreadsheetText;
    }
    const selected = [...zip.entries.values()].filter(entry => type === "docx"
      ? entry.name === "word/document.xml" || /^word\/(?:header|footer)[^/]*\.xml$/i.test(entry.name)
      : /^ppt\/slides\/slide\d+\.xml$/i.test(entry.name));
    // Natural ordering keeps slide2 before slide10 (lexicographic order does not).
    selected.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    if (!selected.length) throw fail("No readable document text was found in this Office file.", "OFFICE_TEXT_MISSING");
    const sections = [];
    for (const entry of selected) {
      const xml = await readZipEntry(zip, entry);
      const text = extractXmlParagraphText(xml);
      if (text) sections.push(text);
      if (sections.join("\n").length > MAX_OUTPUT_CHARACTERS) {
        throw fail("Extracted Office document text exceeds 80,000 characters.", "OFFICE_TEXT_TOO_LARGE");
      }
    }
    const result = sections.join("\n\n").trim();
    if (!result) throw fail("No readable text was found in this Office document.", "OFFICE_TEXT_MISSING");
    return result;
  }

  return { MAX_FILE_BYTES, MAX_OUTPUT_CHARACTERS, parseZipEntries, decodeXmlText, extractXmlParagraphText, extractSpreadsheetText, extractOfficeText, extractPdfText, loadPdfJs };
});
