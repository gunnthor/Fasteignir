// Homes from the Reykjavík register that Kaupskrá does not have (D44,
// core.property_units with attributes_source 'register'), as property index
// records, so the address lookup, /verdmat and /eign find a home that has not
// sold since 2006. Server only; needs the database.
import { MUNICIPALITIES } from "./data";
import { getPool } from "./db/pool";
import type { PropertyRecord } from "./properties";

export async function registerHomes(): Promise<PropertyRecord[]> {
  const r = await getPool().query<{
    fastnum: string;
    address_text: string | null;
    postcode: string | null;
    municipality_code: string | null;
    area_m2: number | null;
    rooms: number | null;
    built_year: number | null;
    property_type: "apartment" | "house" | "other";
    fepilog: string | null;
    heinum: string | null;
    loaded: string | null;
    lon: number | null;
    lat: number | null;
  }>(
    `SELECT u.fastnum, u.address_text, u.postcode, u.municipality_code, u.area_m2::float8 AS area_m2, u.rooms,
       u.built_year, u.property_type, u.fepilog, u.heinum, u.attributes_date::text AS loaded,
       ST_X(a.geom) AS lon, ST_Y(a.geom) AS lat
     FROM core.property_units u LEFT JOIN core.addresses a ON a.heinum = u.heinum
     WHERE u.attributes_source = 'register' AND u.address_text IS NOT NULL AND u.postcode IS NOT NULL`,
  );
  return r.rows.map((x) => ({
    propertyId: x.fastnum,
    address: x.address_text!,
    postcode: x.postcode!,
    municipalityName: MUNICIPALITIES[x.municipality_code ?? ""] ?? "",
    area: x.area_m2 ?? 0,
    rooms: x.rooms,
    built: x.built_year,
    type: x.property_type,
    unitCode: x.fepilog ?? "",
    recordedAt: x.loaded ?? "",
    ...(x.heinum ? { heinum: x.heinum } : {}),
    source: "register" as const,
    ...(x.lon != null && x.lat != null
      ? { point: [Number(x.lon), Number(x.lat)] as [number, number] }
      : {}),
  }));
}

// The file index with the register's homes it lacks, in the index's order.
export function mergeIndex(
  file: PropertyRecord[],
  register: PropertyRecord[],
): PropertyRecord[] {
  if (!register.length) return file;
  const known = new Set(file.map((p) => p.propertyId));
  const extra = register.filter((p) => !known.has(p.propertyId));
  if (!extra.length) return file;
  return [...file, ...extra].sort(
    (a, b) =>
      a.address.localeCompare(b.address, "is") ||
      a.propertyId.localeCompare(b.propertyId),
  );
}
