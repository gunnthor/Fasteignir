// Mínar eignir records and documents (0015): file type from the bytes,
// safe file names, validation of records and corrections, totals.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  detectDocumentType,
  recordTotals,
  safeFileName,
  validateCorrections,
  validateRecord,
  type PropertyRecordRow,
} from "../lib/app/records";

const bytes = (...parts: (string | number[])[]) =>
  new Uint8Array(
    parts.flatMap((p) =>
      typeof p === "string" ? [...Buffer.from(p, "latin1")] : p,
    ),
  );

test("document type comes from the file's bytes, not its name", () => {
  assert.equal(
    detectDocumentType(bytes("%PDF-1.7\n..."), "skyrsla.pdf"),
    "application/pdf",
  );
  // A PDF renamed .png is still a PDF; HTML named .pdf is refused.
  assert.equal(
    detectDocumentType(bytes("%PDF-1.4"), "mynd.png"),
    "application/pdf",
  );
  assert.equal(
    detectDocumentType(bytes("<html><script>alert(1)</script>"), "x.pdf"),
    null,
  );
  assert.equal(
    detectDocumentType(bytes([0xff, 0xd8, 0xff, 0xe0, 0, 0x10]), "a.jpg"),
    "image/jpeg",
  );
  assert.equal(
    detectDocumentType(
      bytes([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]),
      "a.png",
    ),
    "image/png",
  );
  assert.equal(
    detectDocumentType(bytes("RIFF", [1, 2, 3, 4], "WEBPVP8 "), "a.webp"),
    "image/webp",
  );
  // SVG (script-capable) is not an allowed image.
  assert.equal(detectDocumentType(bytes("<svg xmlns="), "a.svg"), null);
});

test("spreadsheets: zip needs xl/ parts and .xlsx, OLE needs .xls, CSV must be text", () => {
  const xlsx = bytes(
    [0x50, 0x4b, 0x03, 0x04],
    "....[Content_Types].xml....xl/workbook.xml",
  );
  assert.equal(
    detectDocumentType(xlsx, "kostnadur.xlsx"),
    "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  );
  // A Word document (word/ parts) or any zip named .xlsx is refused.
  assert.equal(
    detectDocumentType(
      bytes([0x50, 0x4b, 0x03, 0x04], "word/document.xml"),
      "a.xlsx",
    ),
    null,
  );
  assert.equal(detectDocumentType(xlsx, "a.zip"), null);
  const ole = bytes([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0]);
  assert.equal(
    detectDocumentType(ole, "gamalt.xls"),
    "application/vnd.ms-excel",
  );
  assert.equal(detectDocumentType(ole, "gamalt.doc"), null);
  assert.equal(
    detectDocumentType(bytes("Verk;Upphæð\r\nÞak;3200000\r\n"), "verk.csv"),
    "text/csv",
  );
  assert.equal(detectDocumentType(bytes("a,b", [0], "c"), "x.csv"), null);
  assert.equal(detectDocumentType(bytes("a,b\n"), "x.txt"), null);
});

test("file names keep Icelandic letters and lose paths and odd characters", () => {
  assert.equal(
    safeFileName("Ástandsskýrsla þak 2026.pdf"),
    "Ástandsskýrsla þak 2026.pdf",
  );
  assert.equal(safeFileName("C:\\Users\\x\\..\\tilboð.pdf"), "tilboð.pdf");
  assert.equal(safeFileName("../../etc/passwd"), "passwd");
  assert.equal(safeFileName('a"b<c>.pdf'), "a_b_c_.pdf");
  assert.equal(safeFileName("..."), "skjal");
  assert.equal(safeFileName(".hidden.pdf"), "hidden.pdf");
});

test("records: required title, kinds, amounts, dates (future only for plans)", () => {
  const base = {
    kind: "renovation" as const,
    title: "  Nýtt bað ",
    component: null,
    happenedOn: "2024-05-01",
    amount: 3_200_000,
    status: "done" as const,
    contractor: null,
    notes: null,
  };
  assert.equal(validateRecord(base).title, "Nýtt bað");
  assert.throws(() => validateRecord({ ...base, title: " " }), /Lýsing/u);
  assert.throws(
    () => validateRecord({ ...base, kind: "x" as never }),
    /tegund/u,
  );
  assert.throws(() => validateRecord({ ...base, amount: -1 }), /Upphæð/u);
  assert.throws(() => validateRecord({ ...base, amount: 1.5 }), /Upphæð/u);
  assert.throws(
    () => validateRecord({ ...base, happenedOn: "2099-01-01" }),
    /dagsetning/u,
  );
  assert.doesNotThrow(() =>
    validateRecord({ ...base, kind: "project", happenedOn: "2030-06-01" }),
  );
  assert.throws(
    () => validateRecord({ ...base, happenedOn: "2024-02-30x" }),
    /dagsetning/u,
  );
});

test("totals: completed work vs planned projects; declined and quotes excluded", () => {
  const row = (r: Partial<PropertyRecordRow>): PropertyRecordRow => ({
    record_id: 1,
    user_property_id: 1,
    kind: "renovation",
    title: "x",
    component: null,
    happened_on: null,
    amount_isk: null,
    status: null,
    contractor: null,
    notes: null,
    ...r,
  });
  assert.deepEqual(
    recordTotals([
      row({ amount_isk: 1_000_000 }),
      row({ kind: "expense", amount_isk: 250_000, status: "done" }),
      row({ kind: "renovation", amount_isk: 9, status: "declined" }),
      row({ kind: "quote", amount_isk: 5_000_000, status: "planned" }),
      row({ kind: "project", amount_isk: 2_000_000, status: "planned" }),
      row({ kind: "project", amount_isk: 7, status: "done" }),
    ]),
    { spent: 1_250_000, planned: 2_000_000 },
  );
});

test("corrections: ranges, rounding, empty note dropped", () => {
  assert.deepEqual(
    validateCorrections({ area_m2: 82.44, rooms: 3, note: " " }),
    { area_m2: 82.4, rooms: 3 },
  );
  assert.throws(() => validateCorrections({ area_m2: 2 }), /Stærð/u);
  assert.throws(() => validateCorrections({ rooms: 2.5 }), /Herbergi/u);
  assert.throws(
    () => validateCorrections({ built_year: 1700 }),
    /Byggingarár/u,
  );
  assert.throws(
    () => validateCorrections({ property_type: "castle" as never }),
    /tegund/u,
  );
  assert.deepEqual(validateCorrections({}), {});
});
