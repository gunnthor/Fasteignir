// Matching a source record (an advertised listing, a renovation note, a user
// entry) to canonical addresses and property units. Pure: the caller loads the
// candidate addresses and units. Ambiguous cases are never merged
// automatically; they go to the review queue with every candidate.
import { candidateKeys, parseAddress, unitMatchesFepilog } from "./address";

export type AddressCandidate = {
  heinum: string;
  key: string; // core.addresses.normalized_key
  postcode: string | null;
  lon: number | null;
  lat: number | null;
};

export type UnitCandidate = {
  fastnum: string;
  heinum: string | null;
  fepilog: string | null;
  propertyType: "apartment" | "house" | "other" | null;
  areaM2: number | null;
};

export type SourceRecord = {
  fastnum?: string | null;
  address: string; // free text "Búðagerði 5, 108 Reykjavík"
  postcode?: string | null;
  unit?: string | null;
  areaM2?: number | null;
  propertyType?: "apartment" | "house" | "terraced" | "other" | null;
  lon?: number | null;
  lat?: number | null;
};

export type MatchMethod =
  | "official_id"
  | "address_unit_code"
  | "address_single_unit"
  | "address_area"
  | "address_only"
  | "coordinates"
  | "none";

export type MatchResult = {
  method: MatchMethod;
  confidence: number;
  heinum: string | null;
  fastnum: string | null;
  // Every plausible candidate, for the review queue.
  candidates: {
    targetType: "address" | "property_unit";
    key: string;
    reason: string;
  }[];
  status: "auto_accepted" | "pending_review" | "unmatched";
  note: string;
  // The staðfang when the address alone is certain (one match), even if the
  // unit is not: lets a listing be placed on its building while the flat
  // waits for review.
  addressHeinum: string | null;
};

export const AUTO_ACCEPT = 0.8;

const metres = (
  a: { lon: number; lat: number },
  b: { lon: number; lat: number },
) => {
  const R = 6371008.8,
    rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad,
    dLon = (b.lon - a.lon) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

function result(
  method: MatchMethod,
  confidence: number,
  heinum: string | null,
  fastnum: string | null,
  candidates: MatchResult["candidates"],
  note: string,
  threshold: number,
): MatchResult {
  const status =
    method === "none"
      ? "unmatched"
      : confidence >= threshold
        ? "auto_accepted"
        : "pending_review";
  return {
    method,
    confidence: Math.round(confidence * 1000) / 1000,
    heinum,
    fastnum,
    candidates,
    status,
    note,
    addressHeinum: null,
  };
}

const typeCompatible = (
  source: SourceRecord["propertyType"],
  unit: UnitCandidate["propertyType"],
) => {
  if (!source || !unit) return true;
  if (source === "apartment") return unit === "apartment";
  if (source === "house" || source === "terraced") return unit === "house";
  return true;
};

export function matchProperty(
  rec: SourceRecord,
  lookups: {
    addressesByKey: (key: string) => AddressCandidate[];
    unitsByHeinum: (heinum: string) => UnitCandidate[];
    unitByFastnum: (fastnum: string) => UnitCandidate | null;
    nearestAddresses?: (
      lon: number,
      lat: number,
      radiusM: number,
    ) => AddressCandidate[];
  },
  threshold = AUTO_ACCEPT,
): MatchResult {
  // 1. A verified official identifier.
  if (rec.fastnum && /^\d{7}$/u.test(rec.fastnum)) {
    const unit = lookups.unitByFastnum(rec.fastnum);
    if (unit)
      return {
        ...result(
          "official_id",
          1,
          unit.heinum,
          unit.fastnum,
          [
            {
              targetType: "property_unit",
              key: unit.fastnum,
              reason: "fastanúmer",
            },
          ],
          "Fastanúmer í heimild",
          threshold,
        ),
        addressHeinum: unit.heinum,
      };
  }

  // 2. Address → staðfang.
  const parsed = parseAddress(rec.address);
  const postcode = rec.postcode ?? parsed?.postcode ?? null;
  const unitCode = rec.unit ?? parsed?.unit ?? null;
  let addresses: AddressCandidate[] = [];
  if (parsed?.number !== null && parsed) {
    const seen = new Set<string>();
    for (const key of candidateKeys(parsed))
      for (const a of lookups.addressesByKey(key))
        if (
          !seen.has(a.heinum) &&
          (!postcode || !a.postcode || a.postcode === postcode)
        ) {
          seen.add(a.heinum);
          addresses.push(a);
        }
  }
  // With no usable street address, fall back to coordinates (never auto-accepted).
  if (!addresses.length) {
    if (rec.lon != null && rec.lat != null && lookups.nearestAddresses) {
      const near = lookups.nearestAddresses(rec.lon, rec.lat, 25);
      if (near.length)
        return result(
          "coordinates",
          near.length === 1 ? 0.5 : 0.3,
          near.length === 1 ? near[0].heinum : null,
          null,
          near.map((a) => ({
            targetType: "address" as const,
            key: a.heinum,
            reason: "innan 25 m",
          })),
          "Aðeins hnit",
          threshold,
        );
    }
    return result(
      "none",
      0,
      null,
      null,
      [],
      parsed
        ? "Heimilisfang fannst ekki í staðfangaskrá"
        : "Ekki tókst að lesa heimilisfang",
      threshold,
    );
  }

  const r = matchUnits(rec, addresses, unitCode, lookups, threshold);
  return {
    ...r,
    addressHeinum: addresses.length === 1 ? addresses[0].heinum : r.heinum,
  };
}

function matchUnits(
  rec: SourceRecord,
  addresses: AddressCandidate[],
  unitCode: string | null,
  lookups: { unitsByHeinum: (heinum: string) => UnitCandidate[] },
  threshold: number,
): MatchResult {
  // A range ("5-7") or several matching staðföng: the address is ambiguous
  // unless exactly one of them has a unit fitting the record.
  const units = addresses.flatMap((a) =>
    lookups.unitsByHeinum(a.heinum).map((u) => ({ ...u, heinum: a.heinum })),
  );
  const candidates: MatchResult["candidates"] = addresses.map((a) => ({
    targetType: "address",
    key: a.heinum,
    reason: "heimilisfang",
  }));

  // 3. Unit code (FEPILOG) at the address.
  if (unitCode) {
    const byCode = units.filter((u) => unitMatchesFepilog(unitCode, u.fepilog));
    if (byCode.length === 1)
      return result(
        "address_unit_code",
        addresses.length === 1 ? 0.92 : 0.85,
        byCode[0].heinum,
        byCode[0].fastnum,
        [
          ...candidates,
          {
            targetType: "property_unit",
            key: byCode[0].fastnum,
            reason: `merking ${unitCode}`,
          },
        ],
        "Heimilisfang og merking íbúðar",
        threshold,
      );
    if (byCode.length > 1)
      return result(
        "address_unit_code",
        0.5,
        null,
        null,
        [
          ...candidates,
          ...byCode.map((u) => ({
            targetType: "property_unit" as const,
            key: u.fastnum,
            reason: `merking ${unitCode}`,
          })),
        ],
        "Sama merking á fleiri en einni eign",
        threshold,
      );
  }

  const residential = units.filter(
    (u) =>
      u.propertyType !== "other" &&
      typeCompatible(rec.propertyType ?? null, u.propertyType),
  );

  // 4. A single residential unit at a single address (e.g. a detached house).
  if (
    addresses.length === 1 &&
    residential.length === 1 &&
    units.filter((u) => u.propertyType !== "other").length === 1
  ) {
    const u = residential[0];
    const areaKnown = Boolean(rec.areaM2 && u.areaM2);
    const areaOk =
      areaKnown &&
      Math.abs(rec.areaM2! - u.areaM2!) <= Math.max(5, u.areaM2! * 0.1);
    // Safe for a house: one dwelling at one address. For a flat it usually
    // means a new building whose other flats have no sale registered yet, so
    // it is only a suggestion; and a unit code that does not fit is a warning.
    const house =
      u.propertyType === "house" && rec.propertyType !== "apartment";
    const confidence = unitCode
      ? 0.6
      : !areaKnown
        ? 0.75
        : !areaOk
          ? 0.6
          : house
            ? 0.85
            : 0.7;
    const note = unitCode
      ? "Eina skráða íbúðareignin, en merking íbúðar passar ekki"
      : !areaKnown
        ? "Eina íbúðareignin; stærð óþekkt"
        : !areaOk
          ? "Eina íbúðareignin, en stærð víkur frá"
          : house
            ? "Eina íbúðareignin á heimilisfanginu"
            : "Eina skráða íbúðin í húsinu; þarf yfirferð";
    return result(
      "address_single_unit",
      confidence,
      u.heinum,
      u.fastnum,
      [
        ...candidates,
        {
          targetType: "property_unit",
          key: u.fastnum,
          reason: "eina íbúðareignin á staðfangi",
        },
      ],
      note,
      threshold,
    );
  }

  // 5. Floor area (±3 %) among compatible units: never auto-accepted.
  if (rec.areaM2 && residential.length) {
    const close = residential.filter(
      (u) =>
        u.areaM2 &&
        Math.abs(u.areaM2 - rec.areaM2!) <= Math.max(1, u.areaM2 * 0.03),
    );
    if (close.length === 1)
      return result(
        "address_area",
        0.7,
        close[0].heinum,
        close[0].fastnum,
        [
          ...candidates,
          {
            targetType: "property_unit",
            key: close[0].fastnum,
            reason: "sambærileg stærð",
          },
        ],
        "Heimilisfang og stærð; þarf yfirferð",
        threshold,
      );
    if (close.length > 1)
      return result(
        "address_area",
        0.4,
        addresses.length === 1 ? addresses[0].heinum : null,
        null,
        [
          ...candidates,
          ...close.map((u) => ({
            targetType: "property_unit" as const,
            key: u.fastnum,
            reason: "sambærileg stærð",
          })),
        ],
        "Fleiri en ein eign af svipaðri stærð",
        threshold,
      );
  }

  // 6. Address only: the record belongs to this staðfang, unit unknown.
  if (addresses.length === 1)
    return result(
      "address_only",
      0.8,
      addresses[0].heinum,
      null,
      candidates,
      "Heimilisfang staðfest, íbúð óþekkt",
      threshold,
    );
  return result(
    "address_only",
    0.45,
    null,
    null,
    candidates,
    "Heimilisfangið nær yfir fleiri en eitt staðfang",
    threshold,
  );
}

export { metres as distanceMetres };
