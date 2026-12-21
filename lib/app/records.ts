// Mínar eignir records (§18): completed renovations, expenses, inspection
// reports, contractor quotes and maintenance projects, uploaded documents and
// personal corrections of register facts. Private: every function takes the
// user id from the verified session and filters by it, and anything tied to a
// property checks that the property is on that user's own list (0015, D23).
import { createHash } from "node:crypto";
import type pg from "pg";

export const RECORD_KINDS = {
  renovation: "Framkvæmd",
  expense: "Kostnaður",
  inspection: "Ástandsskoðun",
  quote: "Tilboð verktaka",
  project: "Viðhaldsverkefni",
} as const;
export type RecordKind = keyof typeof RECORD_KINDS;
export const RECORD_STATUS = {
  planned: "Fyrirhugað",
  in_progress: "Í vinnslu",
  done: "Lokið",
  declined: "Hafnað",
} as const;
export type RecordStatus = keyof typeof RECORD_STATUS;

export type RecordInput = {
  kind: RecordKind;
  title: string;
  component: string | null;
  happenedOn: string | null; // YYYY-MM-DD
  amount: number | null; // kr.
  status: RecordStatus | null;
  contractor: string | null;
  notes: string | null;
};

export type PropertyRecordRow = {
  record_id: number;
  user_property_id: number;
  kind: RecordKind;
  title: string;
  component: string | null;
  happened_on: string | null;
  amount_isk: number | null;
  status: RecordStatus | null;
  contractor: string | null;
  notes: string | null;
};

export type DocumentRow = {
  document_id: number;
  user_property_id: number;
  record_id: number | null;
  file_name: string;
  content_type: string;
  size_bytes: number;
  description: string | null;
  created_at: string;
};

const MAX_RECORDS_PER_USER = 2000;
export const MAX_DOCUMENT_BYTES = 10 * 1024 * 1024;
const MAX_DOCUMENTS_PER_USER = 500;

function validDate(s: string | null, label: string, future = false) {
  if (s === null) return;
  const t = Date.parse(s);
  if (
    !/^\d{4}-\d{2}-\d{2}$/u.test(s) ||
    Number.isNaN(t) ||
    t < Date.parse("1900-01-01") ||
    (!future && t > Date.now() + 86_400_000) ||
    t > Date.parse("2100-01-01")
  )
    throw Error(`Ógild dagsetning í „${label}“.`);
}

export function validateRecord(r: RecordInput): RecordInput {
  if (!(r.kind in RECORD_KINDS)) throw Error("Óþekkt tegund færslu.");
  const title = r.title.trim();
  if (!title || title.length > 120)
    throw Error("Lýsing er nauðsynleg (mest 120 stafir).");
  // Quotes and projects may lie in the future; completed work may not.
  validDate(
    r.happenedOn,
    "Dagsetning",
    r.kind === "quote" || r.kind === "project",
  );
  if (
    r.amount !== null &&
    !(Number.isSafeInteger(r.amount) && r.amount >= 0 && r.amount < 1e11)
  )
    throw Error("Upphæð verður að vera heil tala í krónum.");
  if (r.status !== null && !(r.status in RECORD_STATUS))
    throw Error("Óþekkt staða.");
  if (r.component !== null && r.component.length > 60)
    throw Error("Byggingarhluti má vera í mesta lagi 60 stafir.");
  if (r.contractor !== null && r.contractor.length > 120)
    throw Error("Nafn verktaka má vera í mesta lagi 120 stafir.");
  if (r.notes !== null && r.notes.length > 5000)
    throw Error("Athugasemdir mega vera í mesta lagi 5000 stafir.");
  return {
    ...r,
    title,
    component: r.component?.trim() || null,
    contractor: r.contractor?.trim() || null,
    notes: r.notes?.trim() || null,
  };
}

async function ownProperty(
  db: pg.Pool | pg.ClientBase,
  userId: number,
  userPropertyId: number,
) {
  const r = await db.query(
    "SELECT 1 FROM app.user_properties WHERE user_property_id = $1 AND user_id = $2",
    [userPropertyId, userId],
  );
  if (!r.rowCount) throw Error("Eignin fannst ekki á þínum lista.");
}

export async function addRecord(
  db: pg.Pool,
  userId: number,
  userPropertyId: number,
  input: RecordInput,
) {
  const r = validateRecord(input);
  await ownProperty(db, userId, userPropertyId);
  const n = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM app.user_property_records WHERE user_id = $1",
    [userId],
  );
  if (n.rows[0].n >= MAX_RECORDS_PER_USER)
    throw Error(`Hámark ${MAX_RECORDS_PER_USER} færslur á aðgang.`);
  const ins = await db.query<{ record_id: number }>(
    `INSERT INTO app.user_property_records (user_id, user_property_id, kind, title, component, happened_on, amount_isk, status, contractor, notes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING record_id`,
    [
      userId,
      userPropertyId,
      r.kind,
      r.title,
      r.component,
      r.happenedOn,
      r.amount,
      r.status,
      r.contractor,
      r.notes,
    ],
  );
  return ins.rows[0].record_id;
}

export async function deleteRecord(
  db: pg.Pool,
  userId: number,
  recordId: number,
) {
  await db.query(
    "DELETE FROM app.user_property_records WHERE record_id = $1 AND user_id = $2",
    [recordId, userId],
  );
}

export async function listRecords(db: pg.Pool, userId: number) {
  const [records, documents] = await Promise.all([
    db.query<PropertyRecordRow>(
      `SELECT record_id, user_property_id, kind, title, component, happened_on::text, amount_isk, status, contractor, notes
       FROM app.user_property_records WHERE user_id = $1
       ORDER BY happened_on DESC NULLS LAST, record_id DESC`,
      [userId],
    ),
    db.query<DocumentRow>(
      `SELECT document_id, user_property_id, record_id, file_name, content_type, size_bytes, description, created_at
       FROM app.user_documents WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    ),
  ]);
  return { records: records.rows, documents: documents.rows };
}

// Sums for one property: what the user has spent on completed work, and the
// planned projects and open quotes still ahead.
export function recordTotals(rows: PropertyRecordRow[]) {
  let spent = 0,
    planned = 0;
  for (const r of rows) {
    if (r.amount_isk === null) continue;
    if (
      (r.kind === "renovation" || r.kind === "expense") &&
      r.status !== "planned" &&
      r.status !== "declined"
    )
      spent += r.amount_isk;
    else if (
      r.kind === "project" &&
      (r.status === "planned" || r.status === "in_progress")
    )
      planned += r.amount_isk;
  }
  return { spent, planned };
}

// Contractor quotes for the same work side by side (§13, §18): quotes are
// grouped by component, or by title when no component was chosen; only
// groups with two or more quotes are compared. Declined quotes are listed but
// never the cheapest. Differences are from the cheapest open quote.
export type QuoteGroup = {
  key: string;
  label: string;
  lowest: number | null;
  quotes: {
    row: PropertyRecordRow;
    diff: number | null;
    diffPct: number | null;
  }[];
};
export function compareQuotes(rows: PropertyRecordRow[]): QuoteGroup[] {
  const groups = new Map<string, PropertyRecordRow[]>();
  for (const r of rows) {
    if (r.kind !== "quote") continue;
    const label = (r.component ?? r.title).trim();
    const key = label.toLocaleLowerCase("is").replace(/\s+/gu, " ");
    groups.set(key, [...(groups.get(key) ?? []), r]);
  }
  const out: QuoteGroup[] = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const open = list
      .filter((r) => r.status !== "declined" && r.amount_isk !== null)
      .map((r) => r.amount_isk!);
    const lowest = open.length ? Math.min(...open) : null;
    const sorted = [...list].sort(
      (a, b) =>
        Number(a.status === "declined") - Number(b.status === "declined") ||
        (a.amount_isk ?? Infinity) - (b.amount_isk ?? Infinity) ||
        a.record_id - b.record_id,
    );
    out.push({
      key,
      label: (list[0].component ?? list[0].title).trim(),
      lowest,
      quotes: sorted.map((row) => {
        const diff =
          lowest !== null && row.amount_isk !== null
            ? row.amount_isk - lowest
            : null;
        return {
          row,
          diff,
          diffPct: diff !== null && lowest ? (diff / lowest) * 100 : null,
        };
      }),
    });
  }
  return out.sort((a, b) => a.label.localeCompare(b.label, "is"));
}

// --- Documents -------------------------------------------------------------

export const DOCUMENT_TYPES: Record<string, string> = {
  "application/pdf": "PDF",
  "image/jpeg": "JPEG-mynd",
  "image/png": "PNG-mynd",
  "image/webp": "WebP-mynd",
  "text/csv": "CSV",
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet": "Excel",
  "application/vnd.ms-excel": "Excel (eldra snið)",
};

const starts = (b: Uint8Array, sig: number[], at = 0) =>
  b.length >= at + sig.length && sig.every((x, i) => b[at + i] === x);
const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));

// The type is decided from the file's own bytes; the name only separates the
// formats that share a container (zip/OLE) and plain text (CSV).
export function detectDocumentType(
  bytes: Uint8Array,
  fileName: string,
): string | null {
  const ext = fileName.toLowerCase().match(/\.([a-z0-9]+)$/u)?.[1] ?? "";
  if (starts(bytes, ascii("%PDF-"))) return "application/pdf";
  if (starts(bytes, [0xff, 0xd8, 0xff])) return "image/jpeg";
  if (starts(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
    return "image/png";
  if (starts(bytes, ascii("RIFF")) && starts(bytes, ascii("WEBP"), 8))
    return "image/webp";
  if (starts(bytes, [0x50, 0x4b, 0x03, 0x04]) && ext === "xlsx") {
    // An Office Open XML workbook has its parts under xl/ in the zip.
    const head = Buffer.from(
      bytes.subarray(0, Math.min(bytes.length, 1 << 20)),
    );
    return head.includes("xl/") ? XLSX_TYPE : null;
  }
  if (
    starts(bytes, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]) &&
    ext === "xls"
  )
    return "application/vnd.ms-excel";
  if (ext === "csv" && looksLikeText(bytes)) return "text/csv";
  return null;
}
const XLSX_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";

function looksLikeText(bytes: Uint8Array) {
  const n = Math.min(bytes.length, 65536);
  for (let i = 0; i < n; i++) {
    const c = bytes[i];
    if (c === 0) return false;
    if (c < 0x20 && c !== 0x09 && c !== 0x0a && c !== 0x0d) return false;
  }
  return true;
}

// Keeps letters (Icelandic too), digits and a few separators; never a path.
export function safeFileName(name: string) {
  const base = name.split(/[\\/]/u).pop() ?? "";
  const clean = base
    .normalize("NFC")
    .replace(/[^\p{L}\p{N} ._()-]/gu, "_")
    .replace(/\s+/gu, " ")
    .replace(/^[.\s]+/u, "")
    .trim()
    .slice(-160);
  return clean || "skjal";
}

async function userQuota(db: pg.Pool) {
  const r = await db.query<{ v: number }>(
    "SELECT value::text::bigint AS v FROM ops.system_settings WHERE key = 'documents.max_bytes_per_user'",
  );
  const v = Number(r.rows[0]?.v);
  return Number.isFinite(v) && v > 0 ? v : 50 * 1024 * 1024;
}

export async function addDocument(
  db: pg.Pool,
  userId: number,
  userPropertyId: number,
  file: {
    name: string;
    bytes: Uint8Array;
    description: string | null;
    recordId: number | null;
  },
) {
  if (!file.bytes.length) throw Error("Skráin er tóm.");
  if (file.bytes.length > MAX_DOCUMENT_BYTES)
    throw Error("Skrá má vera í mesta lagi 10 MB.");
  const name = safeFileName(file.name);
  const type = detectDocumentType(file.bytes, name);
  if (!type)
    throw Error(
      "Aðeins PDF, myndir (JPEG, PNG, WebP), CSV og Excel-skrár eru leyfðar.",
    );
  const description = file.description?.trim().slice(0, 200) || null;
  await ownProperty(db, userId, userPropertyId);
  if (file.recordId !== null) {
    const r = await db.query(
      "SELECT 1 FROM app.user_property_records WHERE record_id = $1 AND user_id = $2 AND user_property_id = $3",
      [file.recordId, userId, userPropertyId],
    );
    if (!r.rowCount) throw Error("Færslan fannst ekki.");
  }
  const quota = await userQuota(db);
  const used = await db.query<{ bytes: number; n: number }>(
    "SELECT coalesce(sum(size_bytes), 0)::bigint AS bytes, count(*)::int AS n FROM app.user_documents WHERE user_id = $1",
    [userId],
  );
  if (used.rows[0].n >= MAX_DOCUMENTS_PER_USER)
    throw Error(`Hámark ${MAX_DOCUMENTS_PER_USER} skjöl á aðgang.`);
  if (Number(used.rows[0].bytes) + file.bytes.length > quota)
    throw Error(
      `Skjalageymslan þín er full (${Math.round(quota / 1024 / 1024)} MB). Eyddu eldri skjölum fyrst.`,
    );
  const sha = createHash("sha256").update(file.bytes).digest("hex");
  const r = await db.query<{ document_id: number }>(
    `INSERT INTO app.user_documents (user_id, user_property_id, record_id, file_name, content_type, size_bytes, sha256, content, description)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING document_id`,
    [
      userId,
      userPropertyId,
      file.recordId,
      name,
      type,
      file.bytes.length,
      sha,
      Buffer.from(file.bytes),
      description,
    ],
  );
  return r.rows[0].document_id;
}

export async function getDocument(
  db: pg.Pool,
  userId: number,
  documentId: number,
) {
  const r = await db.query<{
    file_name: string;
    content_type: string;
    content: Buffer;
    sha256: string;
  }>(
    "SELECT file_name, content_type, content, sha256 FROM app.user_documents WHERE document_id = $1 AND user_id = $2",
    [documentId, userId],
  );
  return r.rows[0] ?? null;
}

export async function deleteDocument(
  db: pg.Pool,
  userId: number,
  documentId: number,
) {
  await db.query(
    "DELETE FROM app.user_documents WHERE document_id = $1 AND user_id = $2",
    [documentId, userId],
  );
}

// --- Personal corrections --------------------------------------------------

export type Corrections = {
  area_m2?: number;
  rooms?: number;
  built_year?: number;
  property_type?: "apartment" | "house" | "other";
  note?: string;
};
export const CORRECTION_LABEL: Record<keyof Corrections, string> = {
  area_m2: "Stærð (m²)",
  rooms: "Herbergi",
  built_year: "Byggingarár",
  property_type: "Tegund",
  note: "Skýring",
};

export function validateCorrections(c: Corrections): Corrections {
  const out: Corrections = {};
  if (c.area_m2 !== undefined) {
    if (!(c.area_m2 >= 5 && c.area_m2 <= 5000))
      throw Error("Stærð er á bilinu 5–5000 m².");
    out.area_m2 = Math.round(c.area_m2 * 10) / 10;
  }
  if (c.rooms !== undefined) {
    if (!(Number.isInteger(c.rooms) && c.rooms >= 1 && c.rooms <= 30))
      throw Error("Herbergi eru heil tala, 1–30.");
    out.rooms = c.rooms;
  }
  if (c.built_year !== undefined) {
    const now = new Date().getUTCFullYear();
    if (!(
      Number.isInteger(c.built_year) &&
      c.built_year >= 1800 &&
      c.built_year <= now + 3
    ))
      throw Error(`Byggingarár er á bilinu 1800–${now + 3}.`);
    out.built_year = c.built_year;
  }
  if (c.property_type !== undefined) {
    if (!["apartment", "house", "other"].includes(c.property_type))
      throw Error("Óþekkt tegund eignar.");
    out.property_type = c.property_type;
  }
  if (c.note !== undefined && c.note.trim()) {
    if (c.note.length > 300) throw Error("Skýring má vera mest 300 stafir.");
    out.note = c.note.trim();
  }
  return out;
}

export async function updateCorrections(
  db: pg.Pool,
  userId: number,
  userPropertyId: number,
  c: Corrections,
) {
  const v = validateCorrections(c);
  const r = await db.query(
    "UPDATE app.user_properties SET corrections = $3::jsonb, updated_at = now() WHERE user_property_id = $1 AND user_id = $2",
    [userPropertyId, userId, JSON.stringify(v)],
  );
  if (!r.rowCount) throw Error("Eignin fannst ekki á þínum lista.");
}
