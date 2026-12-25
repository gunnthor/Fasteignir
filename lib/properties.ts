import type { Sale } from "./types";
import { compareUnits, siblingsOf, unitStatus } from "./units";
export type PropertyRecord = Pick<
  Sale,
  | "propertyId"
  | "address"
  | "postcode"
  | "municipalityName"
  | "area"
  | "rooms"
  | "built"
  | "type"
> & {
  unitCode: string;
  recordedAt: string;
  // Staðfang (HEINUM) of the latest contract; absent in older snapshots.
  heinum?: string;
  // The latest contract covered several units (one FAERSLUNUMER, several
  // rows): its EINFLM is the whole contract's area, not this unit's (D20).
  bundle?: boolean;
  // A home Kaupskrá does not have, from the Reykjavík register (D44): its
  // facts are the register's (recordedAt is the load date) and it has no
  // sales; its staðfang's point, since no sale carries one.
  source?: "register";
  point?: [number, number];
};
export function buildPropertyIndex(
  rows: Sale[],
  raw: Record<string, string>[],
): PropertyRecord[] {
  const index = new Map<string, PropertyRecord>();
  rows.forEach((s, i) => {
    if (
      !s.capital ||
      !s.residential ||
      !/^\d{7}$/.test(s.propertyId) ||
      !s.address ||
      !s.date ||
      s.reasons.includes("invalid_date") ||
      s.reasons.includes("future_date") ||
      s.area <= 0
    )
      return;
    const old = index.get(s.propertyId);
    if (old && old.recordedAt >= s.date) return;
    index.set(s.propertyId, {
      propertyId: s.propertyId,
      address: s.address,
      postcode: s.postcode,
      municipalityName: s.municipalityName,
      area: s.area,
      rooms: s.rooms,
      built: s.built,
      type: s.type,
      unitCode: raw[i]?.fepilog ?? "",
      recordedAt: s.date,
      heinum: s.heinum,
      ...(s.reasons.includes("duplicate_id") ? { bundle: true } : {}),
    });
  });
  return [...index.values()].sort(
    (a, b) =>
      a.address.localeCompare(b.address, "is") ||
      a.propertyId.localeCompare(b.propertyId),
  );
}
const fold = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replaceAll("ð", "d")
    .replaceAll("þ", "th");
export function searchProperties(
  rows: PropertyRecord[],
  query: string,
  limit = 25,
) {
  const words = fold(query.trim())
    .replace(/(\d+)\s+([a-z])\b/g, "$1$2")
    .split(/\s+/);
  const found = rows.filter((p) => {
    const address = fold(p.address).replace(/(\d+)\s+([a-z])\b/g, "$1$2");
    const houseNumbers = address.match(/\d+[a-z]?/g) ?? [];
    const location = `${address} ${fold(p.municipalityName)}`;
    return words.every((word) => {
      if (/^\d+[a-z]?$/.test(word)) {
        // Numbers must match a complete address number or an exact identifier,
        // never a digit buried inside another apartment's fastanúmer/unit code.
        return (
          houseNumbers.some((number) =>
            /^\d+$/.test(word)
              ? number.replace(/[a-z]$/, "") === word
              : number === word,
          ) ||
          word === p.postcode ||
          word === p.propertyId ||
          word === p.unitCode
        );
      }
      return location.includes(word);
    });
  });
  // Units at one address in register order (building, floor, position).
  const matches = found.sort(
    (a, b) =>
      a.address.localeCompare(b.address, "is") ||
      a.postcode.localeCompare(b.postcode) ||
      compareUnits(a, b),
  );
  return {
    properties: matches.slice(0, limit).map((p) => withUnit(rows, p)),
    total: matches.length,
    hasMore: matches.length > limit,
  };
}

// A record with how confidently its unit can be told apart at its address.
export function withUnit(rows: PropertyRecord[], p: PropertyRecord) {
  const siblings = siblingsOf(rows, p);
  return {
    ...p,
    unitStatus: unitStatus(p, siblings),
    // Properties recorded at the same staðfang (HEINUM), this one included.
    addressUnits: p.heinum ? siblings.length : null,
  };
}
export type PropertyResult = ReturnType<typeof withUnit>;

const byId = new WeakMap<PropertyRecord[], Map<string, PropertyRecord>>();
export function findProperty(rows: PropertyRecord[], id: string) {
  let m = byId.get(rows);
  if (!m) byId.set(rows, (m = new Map(rows.map((p) => [p.propertyId, p]))));
  return m.get(id) ?? null;
}
