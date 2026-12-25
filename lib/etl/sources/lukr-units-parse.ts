// LUKR "Mannvirkjaupplýsingar – herbergi" rows → raw rows and one register
// unit per fastanúmer (D44). Pure; the loader is lukr-units.ts.
//
// Each row is a space (rýmislína) of a fasteign: a flat and its garage share
// a FASTANUMER, with the fasteign's house value (FASTEIGNAMAT) and land value
// (LODAMAT) on one of them. Checked against Kaupskrá for the 42 655 units
// both have (2026-12-25): Kaupskrá's EINFLM is the sum of the spaces' EINFLM
// (89 %), its FASTEIGNAMAT_GILDANDI is house + land value (99,7 %), its
// FEPILOG is MHLNR + HAED + EIN (99,2 %), its BYGGAR equals the main space's
// (99,6 %), and its FJHERB is LUKR's FJHERB less one or two (kaupskraRooms).
// Monetary fields are thousands of krónur.
import { createHash } from "node:crypto";

export type LukrAttributes = {
  OBJECTID?: number | null;
  LANDNR?: number | null;
  MHLNR?: string | null;
  HEITI?: string | null;
  HNR?: string | null;
  HAED?: string | null;
  EIN?: string | null;
  TNRM?: number | null;
  FASTANUMER?: number | null;
  FNUM?: number | null;
  FJHERB?: number | null;
  GERD?: string | null;
  NOTK?: number | null;
  NOTKTEXTI?: string | null;
  EINFLM?: number | null;
  RUMMAL?: number | null;
  BRUNABOTAMAT?: number | null;
  FASTEIGNAMAT?: number | null;
  LODAMAT?: number | null;
  BYGGAR?: string | null;
};
export type LukrFeature = {
  attributes: LukrAttributes;
  geometry?: { x?: number | null; y?: number | null } | null;
};

// The fields requested from the layer (no personal data in any of them).
export const LUKR_FIELDS = [
  "OBJECTID",
  "LANDNR",
  "MHLNR",
  "HEITI",
  "HNR",
  "HAED",
  "EIN",
  "TNRM",
  "FASTANUMER",
  "FNUM",
  "FJHERB",
  "GERD",
  "NOTK",
  "NOTKTEXTI",
  "EINFLM",
  "RUMMAL",
  "BRUNABOTAMAT",
  "FASTEIGNAMAT",
  "LODAMAT",
  "BYGGAR",
] as const;

// A downloaded file: an ArcGIS query response ({features}), or an array of
// features (the loader's own archive format is the former).
export function parseFeatures(json: unknown): LukrFeature[] {
  const list = Array.isArray(json)
    ? json
    : (json as { features?: unknown })?.features;
  if (!Array.isArray(list)) throw Error("Óvænt svar frá LUKR: vantar features");
  return list.filter(
    (f): f is LukrFeature =>
      !!f &&
      typeof f === "object" &&
      !!(f as LukrFeature).attributes &&
      typeof (f as LukrFeature).attributes === "object",
  );
}

const text = (v: unknown) => {
  const s = v == null ? "" : String(v).trim();
  return s || null;
};
const num = (v: unknown) => {
  const n = typeof v === "number" ? v : Number(v);
  return v != null && v !== "" && Number.isFinite(n) ? n : null;
};

export function fastnumOf(a: LukrAttributes): string | null {
  const n = num(a.FASTANUMER);
  return n !== null && Number.isInteger(n) && n >= 1_000_000 && n <= 9_999_999
    ? String(n)
    : null;
}

export type RawRow = [key: string, hash: string, payload: string];
export type Rejection = { key: string; reasons: string[]; payload: string };

// One raw row per space, keyed by its identifiers (OBJECTID is left out of
// the key and the payload: it changes when the layer is republished).
// Rows with the same identifiers are told apart by their content, in a
// stable order, so an unchanged layer gives the same keys.
export function rawRows(features: LukrFeature[]): {
  rows: RawRow[];
  rejections: Rejection[];
} {
  const rows: RawRow[] = [];
  const rejections: Rejection[] = [];
  const groups = new Map<string, { hash: string; payload: string }[]>();
  features.forEach((f, i) => {
    const { OBJECTID: _id, ...attributes } = f.attributes;
    const payload: Record<string, unknown> = { ...attributes };
    const x = num(f.geometry?.x),
      y = num(f.geometry?.y);
    if (x !== null && y !== null) payload.geometry = { x, y };
    const json = JSON.stringify(
      Object.fromEntries(
        Object.keys(payload)
          .sort()
          .map((k) => [k, payload[k] ?? null]),
      ),
    );
    const fastnum = fastnumOf(f.attributes);
    if (!fastnum) {
      rejections.push({
        key: `row:${i}`,
        reasons: ["invalid_fastanumer"],
        payload: json,
      });
      return;
    }
    const key = [
      fastnum,
      text(attributes.FNUM) ?? "",
      text(attributes.MHLNR) ?? "",
      text(attributes.HAED) ?? "",
      text(attributes.EIN) ?? "",
    ].join("|");
    const hash = createHash("sha256").update(json).digest("hex").slice(0, 32);
    const list = groups.get(key) ?? [];
    list.push({ hash, payload: json });
    groups.set(key, list);
  });
  for (const [key, list] of groups) {
    list.sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0));
    list.forEach((r, i) =>
      rows.push([i === 0 ? key : `${key}#${i + 1}`, r.hash, r.payload]),
    );
  }
  return { rows, rejections };
}

const RESIDENTIAL = /íbúð|einbýli|raðhús|parhús|tvíbýli/iu;
// Hotel flats, guesthouses and single rooms ("Íbúðarherb í kjallara") are
// not homes of their own.
const NOT_A_HOME = /hótel|gisti|herb/iu;
const HOUSE_USE = /einbýli|raðhús|parhús|tvíbýli/iu;

export const isResidentialUse = (use: string | null | undefined) =>
  !!use && RESIDENTIAL.test(use) && !NOT_A_HOME.test(use);

// Type of a home: GERD 1 and 2 are detached and terraced houses, 3 flats in
// a block (98,6 % agree with Kaupskrá's TEGUND); otherwise the use decides.
export function homeType(
  typeCode: string | null,
  use: string | null,
): "apartment" | "house" {
  if (typeCode === "1" || typeCode === "2") return "house";
  if (typeCode === "3") return "apartment";
  return use && HOUSE_USE.test(use) ? "house" : "apartment";
}

// Kaupskrá's TEGUND for the type, shown where the register's type label is.
export const TYPE_LABEL = {
  apartment: "Fjölbýli",
  house: "Sérbýli",
  other: "Annað",
} as const;

// Kaupskrá's room count from LUKR's, which counts more rooms (the kitchen,
// and in larger homes another): the most common Kaupskrá count for each
// LUKR count among the 2015–2026 contracts of units both have — one less up
// to four rooms in a flat and five in a house, two less above (86 % of flats
// and 63 % of houses agree, against 84 % and 34 % for one less throughout).
export function kaupskraRooms(
  registerRooms: number | null,
  type: "apartment" | "house",
): number | null {
  if (registerRooms === null || !Number.isInteger(registerRooms)) return null;
  if (registerRooms < 1) return null;
  if (registerRooms <= 2) return 1;
  return registerRooms - (registerRooms >= (type === "house" ? 6 : 5) ? 2 : 1);
}

export type RegisterUnit = {
  fastnum: string;
  landnr: string | null;
  matshluti: string | null;
  floorCode: string | null;
  unitCode: string | null;
  fepilog: string | null;
  street: string | null;
  houseNumber: string | null;
  useText: string | null;
  uses: string[];
  typeCode: string | null;
  residential: boolean;
  // Spaces with a home's use: more than two is a block let as one fasteign
  // (student and rental buildings), not a home (D44).
  homeSpaces: number;
  propertyType: "apartment" | "house" | "other";
  areaM2: number | null;
  registerRooms: number | null;
  rooms: number | null;
  builtYear: number | null;
  fasteignamatIsk: number | null;
  lodamatIsk: number | null;
  brunabotamatIsk: number | null;
  lon: number | null;
  lat: number | null;
  rowCount: number;
};

const thousands = (v: number) => Math.round(v * 1000);

// One unit per fastanúmer. The main space carries the value (the largest
// house + land value), then a home's use, then the largest area; floor,
// unit, use, type, rooms, year and point are its.
export function aggregateUnits(
  features: LukrFeature[],
  thisYear: number,
): RegisterUnit[] {
  const by = new Map<string, LukrFeature[]>();
  for (const f of features) {
    const k = fastnumOf(f.attributes);
    if (!k) continue;
    const list = by.get(k) ?? [];
    list.push(f);
    by.set(k, list);
  }
  const value = (a: LukrAttributes) =>
    (num(a.FASTEIGNAMAT) ?? 0) + (num(a.LODAMAT) ?? 0);
  const out: RegisterUnit[] = [];
  for (const [fastnum, list] of by) {
    const sorted = [...list].sort(
      (p, q) =>
        value(q.attributes) - value(p.attributes) ||
        Number(isResidentialUse(text(q.attributes.NOTKTEXTI))) -
          Number(isResidentialUse(text(p.attributes.NOTKTEXTI))) ||
        (num(q.attributes.EINFLM) ?? 0) - (num(p.attributes.EINFLM) ?? 0) ||
        (num(p.attributes.FNUM) ?? 0) - (num(q.attributes.FNUM) ?? 0),
    );
    const main = sorted[0].attributes;
    const sum = (k: keyof LukrAttributes) =>
      list.reduce((s, f) => s + Math.max(0, num(f.attributes[k]) ?? 0), 0);
    const useText = text(main.NOTKTEXTI);
    const typeCode = text(main.GERD);
    const residential = isResidentialUse(useText);
    const area = sum("EINFLM");
    const registerRooms = num(main.FJHERB);
    const year = Number(text(main.BYGGAR));
    const floorCode = text(main.HAED);
    const matshluti = text(main.MHLNR);
    const ein = text(main.EIN);
    const unitCode = ein && /^\d{1,2}$/u.test(ein) ? ein.padStart(2, "0") : ein;
    const fm = sum("FASTEIGNAMAT"),
      lm = sum("LODAMAT"),
      fire = sum("BRUNABOTAMAT");
    const geometry = sorted[0].geometry;
    const landnr = num(main.LANDNR);
    out.push({
      fastnum,
      landnr: landnr !== null && landnr > 0 ? String(landnr) : null,
      matshluti: matshluti && /^\d{2}$/u.test(matshluti) ? matshluti : null,
      floorCode,
      unitCode,
      fepilog:
        matshluti &&
        floorCode &&
        unitCode &&
        /^\d{2}$/u.test(matshluti) &&
        /^\d{2}$/u.test(floorCode) &&
        /^\d{2}$/u.test(unitCode)
          ? `${matshluti}${floorCode}${unitCode}`
          : null,
      street: text(main.HEITI),
      houseNumber: text(main.HNR)?.toUpperCase() ?? null,
      useText,
      uses: [
        ...new Set(
          list.map((f) => text(f.attributes.NOTKTEXTI)).filter(Boolean),
        ),
      ].sort() as string[],
      typeCode,
      residential,
      homeSpaces: list.filter((f) =>
        isResidentialUse(text(f.attributes.NOTKTEXTI)),
      ).length,
      propertyType: residential ? homeType(typeCode, useText) : "other",
      areaM2: area > 0 ? Math.round(area * 100) / 100 : null,
      registerRooms,
      rooms: residential
        ? kaupskraRooms(registerRooms, homeType(typeCode, useText))
        : null,
      builtYear:
        Number.isInteger(year) && year >= 1000 && year <= thisYear + 3
          ? year
          : null,
      fasteignamatIsk: fm + lm > 0 ? thousands(fm + lm) : null,
      lodamatIsk: lm > 0 ? thousands(lm) : null,
      brunabotamatIsk: fire > 0 ? thousands(fire) : null,
      lon: num(geometry?.x),
      lat: num(geometry?.y),
      rowCount: list.length,
    });
  }
  return out.sort((a, b) => a.fastnum.localeCompare(b.fastnum));
}
