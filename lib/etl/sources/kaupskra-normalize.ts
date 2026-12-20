// HMS Kaupskrá row → typed staging row. Pure; shares its rules with the file
// pipeline (lib/data.ts normalizeSale) so both agree on prices and flags.
import { createHash } from "node:crypto";
import {
  isoDate,
  normalizeText,
  numberValue,
  MUNICIPALITIES,
} from "../../data";

// Columns that describe the registered contract. The *_GILDANDI and
// FYRIRHUGAD_* columns are current-register values that HMS revises for all
// rows each year; they are versioned per property instead.
export const REGISTER_FIELDS = [
  "fasteignamat_gildandi",
  "fyrirhugad_fasteignamat",
  "brunabotamat_gildandi",
] as const;

export const REQUIRED_HEADERS = [
  "faerslunumer",
  "emnr",
  "skjalanumer",
  "fastnum",
  "heimilisfang",
  "postnr",
  "heinum",
  "svfn",
  "utgdag",
  "thinglystdags",
  "kaupverd",
  "fasteignamat",
  "byggar",
  "einflm",
  "tegund",
  "fullbuid",
  "onothaefur_samningur",
] as const;

export const rowKey = (r: Record<string, string>) =>
  `${(r.faerslunumer ?? "").trim()}|${(r.fastnum ?? "").trim()}`;

// Payload kept in raw: every column except the register ones, values verbatim.
export function rawPayload(r: Record<string, string>) {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(r))
    if (!(REGISTER_FIELDS as readonly string[]).includes(k)) out[k] = v;
  return out;
}

export function rowHash(payload: Record<string, string>) {
  const keys = Object.keys(payload).sort();
  return createHash("sha256")
    .update(keys.map((k) => `${k}=${(payload[k] ?? "").trim()}`).join("\u001f"))
    .digest("hex")
    .slice(0, 32);
}

export type StagingRow = {
  rowKey: string;
  faerslunumer: string | null;
  fastnum: string | null;
  emnr: string | null;
  skjalanumer: string | null;
  heinum: string | null;
  addressText: string | null;
  postcode: string | null;
  municipalityCode: string | null;
  municipalityName: string | null;
  contractDate: string | null;
  registeredAt: string | null;
  priceIsk: number | null;
  assessmentIsk: number | null;
  builtYear: number | null;
  fepilog: string | null;
  areaM2: number | null;
  lotArea: number | null;
  lotUnit: string | null;
  rooms: number | null;
  propertyTypeSource: string | null;
  propertyType: "apartment" | "house" | "other";
  complete: boolean | null;
  hmsSuitability: string | null;
  valid: boolean;
  reasons: string[];
  warnings: string[];
};

const blank = (v: string | undefined) => {
  const t = (v ?? "").trim();
  return t ? t : null;
};

function timestamp(v: string | undefined) {
  const t = blank(v);
  if (!t) return null;
  const m = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.\d+)?$/u.exec(t);
  if (!m || !isoDate(m[1])) return null;
  return `${m[1]} ${m[2]}`;
}

// Structural problems reject a row (kept in ops.rejected_records). Business
// exclusions (bundle, unsuitable, incomplete...) are flags in core, not rejections.
export function normalizeKaupskraRow(
  r: Record<string, string>,
  today: string,
): StagingRow {
  const reasons: string[] = [];
  const warnings: string[] = [];
  const faerslunumer = blank(r.faerslunumer);
  const fastnum = blank(r.fastnum);
  if (!faerslunumer || !/^\d{1,12}$/u.test(faerslunumer))
    reasons.push("invalid_faerslunumer");
  if (!fastnum || !/^\d{7}$/u.test(fastnum)) reasons.push("invalid_fastnum");
  const contractDate = isoDate(r.utgdag);
  if (!contractDate) reasons.push("invalid_contract_date");
  else if (contractDate > today) reasons.push("future_contract_date");
  else if (contractDate < "1990-01-01")
    reasons.push("implausible_contract_date");
  const registeredAt = timestamp(r.thinglystdags);
  if (blank(r.thinglystdags) && !registeredAt)
    warnings.push("invalid_registration_date");
  if (registeredAt && contractDate && registeredAt.slice(0, 10) < contractDate)
    warnings.push("registered_before_contract");

  const priceRaw = numberValue(r.kaupverd);
  const price = priceRaw !== null ? Math.round(priceRaw * 1000) : null;
  if (price === null || price <= 0) warnings.push("missing_or_zero_price");
  const assessmentRaw = numberValue(r.fasteignamat);
  const area = numberValue(r.einflm);
  if (area === null || area <= 0) warnings.push("missing_or_zero_area");
  else if (area > 5000) warnings.push("implausible_area");
  const built = numberValue(r.byggar);
  const builtYear =
    built &&
    Number.isInteger(built) &&
    built >= 1700 &&
    (!contractDate || built <= Number(contractDate.slice(0, 4)) + 3)
      ? built
      : null;
  if (!builtYear) warnings.push("missing_or_invalid_build_year");
  const rooms = numberValue(r.fjherb);
  const tegund = blank(r.tegund);
  const propertyType =
    tegund === "Fjölbýli"
      ? "apartment"
      : tegund === "Sérbýli" || tegund === "Einbýli"
        ? "house"
        : "other";
  const municipalityCode = blank(r.svfn)?.padStart(4, "0") ?? null;
  const fullbuid = blank(r.fullbuid);
  return {
    rowKey: rowKey(r),
    faerslunumer,
    fastnum,
    emnr: blank(r.emnr),
    skjalanumer: blank(r.skjalanumer),
    heinum: blank(r.heinum),
    addressText: blank(r.heimilisfang) ? normalizeText(r.heimilisfang) : null,
    postcode: blank(r.postnr),
    municipalityCode,
    municipalityName:
      (municipalityCode && MUNICIPALITIES[municipalityCode]) ||
      (blank(r.sveitarfelag) ? normalizeText(r.sveitarfelag) : null),
    contractDate,
    registeredAt,
    priceIsk: price !== null && price > 0 ? price : null,
    assessmentIsk:
      assessmentRaw !== null && assessmentRaw > 0
        ? Math.round(assessmentRaw * 1000)
        : null,
    builtYear,
    fepilog: blank(r.fepilog),
    areaM2: area !== null && area > 0 ? Math.round(area * 100) / 100 : null,
    lotArea: numberValue(r.lod_flm),
    lotUnit: blank(r.lod_flmein),
    rooms:
      rooms !== null && Number.isInteger(rooms) && rooms > 0 && rooms <= 30
        ? rooms
        : null,
    propertyTypeSource: tegund,
    propertyType,
    complete: fullbuid === "1" ? true : fullbuid === "0" ? false : null,
    hmsSuitability: blank(r.onothaefur_samningur),
    valid: reasons.length === 0,
    reasons,
    warnings,
  };
}

// FEPILOG "010302": matshluti 01, floor 03, position 02. Other forms are not interpreted.
export function decodeFepilog(fepilog: string | null) {
  if (!fepilog || !/^\d{6}$/u.test(fepilog))
    return { matshluti: null, floor: null, position: null };
  return {
    matshluti: fepilog.slice(0, 2),
    floor: fepilog.slice(2, 4),
    position: fepilog.slice(4, 6),
  };
}
