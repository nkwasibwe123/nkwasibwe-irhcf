"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseZipEntries,
  decodeXmlText,
  extractXmlParagraphText,
  extractSpreadsheetText,
  extractOfficeText,
  extractPdfText,
  MAX_FILE_BYTES
} = require("../../office-text-extractor");

function makeStoredZip(entries) {
  const encoder = new TextEncoder();
  const localParts = [];
  const centralParts = [];
  let localOffset = 0;
  for (const [name, value] of entries) {
    const nameBytes = encoder.encode(name);
    const data = encoder.encode(value);
    const local = new Uint8Array(30 + nameBytes.length + data.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(8, 0, true);
    lv.setUint32(18, data.length, true);
    lv.setUint32(22, data.length, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    local.set(data, 30 + nameBytes.length);
    localParts.push(local);

    const central = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(central.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, data.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, localOffset, true);
    central.set(nameBytes, 46);
    centralParts.push(central);
    localOffset += local.byteLength;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.byteLength, 0);
  const end = new Uint8Array(22);
  const ev = new DataView(end.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, entries.length, true);
  ev.setUint16(10, entries.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, localOffset, true);
  const all = [...localParts, ...centralParts, end];
  const output = new Uint8Array(all.reduce((sum, part) => sum + part.byteLength, 0));
  let cursor = 0;
  for (const part of all) { output.set(part, cursor); cursor += part.byteLength; }
  return output.buffer;
}

test("Office XML extraction decodes entities and preserves paragraph boundaries", () => {
  assert.equal(decodeXmlText("A &amp; B &#x1F30D;"), "A & B 🌍");
  const xml = "<w:document><w:p><w:r><w:t>Muraho</w:t></w:r></w:p><w:p><w:r><w:t>Isi &amp; abantu</w:t></w:r></w:p></w:document>";
  assert.equal(extractXmlParagraphText(xml), "Muraho\nIsi & abantu");
});

test("ZIP reader rejects non-ZIP and unsafe archive paths", () => {
  assert.throws(() => parseZipEntries(new Uint8Array([1, 2, 3])), error => error.code === "OFFICE_ZIP_INVALID");
  const unsafe = makeStoredZip([["../outside.xml", "<w:p><w:t>bad</w:t></w:p>"]]);
  assert.throws(() => parseZipEntries(unsafe), error => error.code === "OFFICE_ZIP_PATH_INVALID");
});

test("DOCX extraction reads bounded document XML without a third-party dependency", async () => {
  const buffer = makeStoredZip([
    ["word/document.xml", "<w:document><w:p><w:r><w:t>General Chat</w:t></w:r></w:p><w:p><w:r><w:t>Irakora neza</w:t></w:r></w:p></w:document>"]
  ]);
  const file = { name: "notes.docx", size: buffer.byteLength, arrayBuffer: async () => buffer };
  assert.equal(await extractOfficeText(file), "General Chat\nIrakora neza");
});

test("PPTX extraction orders slide text numerically", async () => {
  const buffer = makeStoredZip([
    ["ppt/slides/slide10.xml", "<a:p><a:r><a:t>Ten</a:t></a:r></a:p>"],
    ["ppt/slides/slide2.xml", "<a:p><a:r><a:t>Two</a:t></a:r></a:p>"]
  ]);
  const file = { name: "slides.pptx", size: buffer.byteLength, arrayBuffer: async () => buffer };
  assert.equal(await extractOfficeText(file), "Two\n\nTen");
});

test("XLSX extraction resolves shared strings and inline cell text into rows", () => {
  const shared = "<sst><si><t>Revenue</t></si><si><r><t>Net </t></r><r><t>income</t></r></si></sst>";
  const sheet = "<worksheet><sheetData><row r=\"1\"><c r=\"A1\" t=\"s\"><v>0</v></c><c r=\"B1\" t=\"n\"><v>42</v></c></row><row r=\"2\"><c r=\"A2\" t=\"inlineStr\"><is><t>Net &amp; tax</t></is></c><c r=\"B2\" t=\"s\"><v>1</v></c></row></sheetData></worksheet>";
  assert.equal(extractSpreadsheetText(shared, [sheet]), "Revenue\t42\nNet & tax\tNet income");
});

test("XLSX extraction reads worksheet XML from an Office ZIP container", async () => {
  const buffer = makeStoredZip([
    ["xl/sharedStrings.xml", "<sst><si><t>Item</t></si></sst>"],
    ["xl/worksheets/sheet1.xml", "<worksheet><sheetData><row r=\"1\"><c r=\"A1\" t=\"s\"><v>0</v></c></row></sheetData></worksheet>"]
  ]);
  const file = { name: "data.xlsx", size: buffer.byteLength, arrayBuffer: async () => buffer };
  assert.equal(await extractOfficeText(file), "Item");
});


test("PDF extraction reads text and releases the PDF document", async () => {
  let destroyed = false;
  const pdfjs = { getDocument: () => ({ promise: Promise.resolve({
    numPages: 2,
    getPage: async n => ({
      getTextContent: async () => ({ items: n === 1 ? [{str:"Muraho",hasEOL:true},{str:"Isi"}] : [{str:"Nkwasibwe IRHCF"}] }),
      cleanup() {}
    }),
    destroy: async () => { destroyed = true; }
  }) }) };
  const file = { name:"test.pdf", size:4, arrayBuffer:async()=>new ArrayBuffer(4) };
  assert.equal(await extractPdfText(file,pdfjs), "Muraho\nIsi\n\nNkwasibwe IRHCF");
  assert.equal(destroyed,true);
});

test("PDF extraction identifies scanned documents without a text layer", async () => {
  const pdfjs = { getDocument: () => ({ promise: Promise.resolve({
    numPages:1, getPage:async()=>({getTextContent:async()=>({items:[]}),cleanup(){}}), destroy:async()=>{}
  }) }) };
  const file = {name:"scan.pdf",size:4,arrayBuffer:async()=>new ArrayBuffer(4)};
  await assert.rejects(extractPdfText(file,pdfjs,{ocr:false}), error=>error.code==="PDF_TEXT_MISSING");
});

test("scanned PDF OCR reuses the parsed document and returns page-labelled text", async () => {
  const originalDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0, height: 0,
      getContext: () => ({})
    })
  };
  let destroyed = false;
  let rendered = false;
  const pdfjs = { getDocument: () => ({ promise: Promise.resolve({
    numPages: 1,
    getPage: async () => ({
      getTextContent: async () => ({ items: [] }),
      getViewport: () => ({ width: 120, height: 160 }),
      render: () => { rendered = true; return { promise: Promise.resolve() }; },
      cleanup() {}
    }),
    destroy: async () => { destroyed = true; }
  }) }) };
  const file = { name: "scan.pdf", size: 4, arrayBuffer: async () => new ArrayBuffer(4) };
  try {
    const result = await extractPdfText(file, pdfjs, {
      worker: { recognize: async () => ({ data: { text: "Scanned document text" } }) }
    });
    assert.equal(result, "[Page 1]\nScanned document text");
    assert.equal(rendered, true);
    assert.equal(destroyed, true);
  } finally {
    globalThis.document = originalDocument;
  }
});

test("mixed PDFs OCR only scanned pages and preserve existing text-layer pages", async () => {
  const originalDocument = globalThis.document;
  globalThis.document = {
    createElement: () => ({
      width: 0, height: 0,
      getContext: () => ({})
    })
  };
  let destroyed = false;
  const pdfjs = { getDocument: () => ({ promise: Promise.resolve({
    numPages: 2,
    getPage: async pageNumber => ({
      getTextContent: async () => ({
        items: pageNumber === 1 ? [{ str: "Typed page text" }] : []
      }),
      getViewport: () => ({ width: 120, height: 160 }),
      render: () => ({ promise: Promise.resolve() }),
      cleanup() {}
    }),
    destroy: async () => { destroyed = true; }
  }) }) };
  const file = { name: "mixed.pdf", size: 4, arrayBuffer: async () => new ArrayBuffer(4) };
  try {
    const result = await extractPdfText(file, pdfjs, {
      worker: { recognize: async () => ({ data: { text: "Scanned page text" } }) }
    });
    assert.equal(result, "Typed page text\n\n[Page 2]\nScanned page text");
    assert.equal(destroyed, true);
  } finally {
    globalThis.document = originalDocument;
  }
});

test("mixed scanned PDFs enforce the OCR page budget", async () => {
  const pdfjs = { getDocument: () => ({ promise: Promise.resolve({
    numPages: 21,
    getPage: async () => ({
      getTextContent: async () => ({ items: [] }),
      cleanup() {}
    }),
    destroy: async () => {}
  }) }) };
  const file = { name: "many-scans.pdf", size: 4, arrayBuffer: async () => new ArrayBuffer(4) };
  await assert.rejects(
    extractPdfText(file, pdfjs, { worker: { recognize: async () => ({ data: { text: "page" } }) } }),
    error => error.code === "OCR_PDF_PAGE_LIMIT"
  );
});

test("image OCR extracts text with a supplied worker and closes the bitmap", async () => {
  const originalDocument = globalThis.document;
  const originalBitmap = globalThis.createImageBitmap;
  let closed = false;
  globalThis.document = {
    createElement: () => ({
      width: 0, height: 0,
      getContext: () => ({ drawImage() {} })
    })
  };
  globalThis.createImageBitmap = async () => ({
    width: 20, height: 30, close: () => { closed = true; }
  });
  const file = { name: "note.png", type: "image/png", size: 20, arrayBuffer: async () => new ArrayBuffer(20) };
  try {
    const result = await require("../../office-text-extractor").extractImageText(file, {
      worker: { recognize: async () => ({ data: { text: "  Muraho Isi  " } }) }
    });
    assert.equal(result, "Muraho Isi");
    assert.equal(closed, true);
  } finally {
    globalThis.document = originalDocument;
    if (originalBitmap === undefined) delete globalThis.createImageBitmap;
    else globalThis.createImageBitmap = originalBitmap;
  }
});

test("PDF extraction enforces file and page limits", async () => {
  const oversized = {name:"large.pdf",size:MAX_FILE_BYTES+1,arrayBuffer:async()=>new ArrayBuffer(0)};
  await assert.rejects(extractPdfText(oversized,{}), error=>error.code==="PDF_FILE_TOO_LARGE");
  const pdfjs = {getDocument:()=>({promise:Promise.resolve({numPages:101,destroy:async()=>{}})})};
  const file = {name:"many.pdf",size:4,arrayBuffer:async()=>new ArrayBuffer(4)};
  await assert.rejects(extractPdfText(file,pdfjs), error=>error.code==="PDF_PAGE_LIMIT");
});

test("OCR language policy exposes only configured trained-data languages", () => {
  const { OCR_LANGUAGES } = require("../../office-text-extractor");
  assert.deepEqual(OCR_LANGUAGES, ["eng", "fra", "swa"]);
  assert.equal(OCR_LANGUAGES.includes("kin"), false, "do not claim Kinyarwanda OCR without a trained model");
});

test("Office extractor enforces the compressed file size limit", async () => {
  const file = { name: "large.docx", size: MAX_FILE_BYTES + 1, arrayBuffer: async () => new ArrayBuffer(0) };
  await assert.rejects(extractOfficeText(file), error => error.code === "OFFICE_FILE_TOO_LARGE");
});
