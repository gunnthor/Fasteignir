// Filters for advertised listings, shared by the map (client) and alert
// matching (server). A filter that is set never matches a listing whose value is
// unknown: a missing size is not 0 m², and a missing price is not "cheap".
import type { Listing, ListingType } from "./listing-types";

export type ListingFilters = {
  minPrice: number | null; // ISK
  maxPrice: number | null;
  minSize: number | null; // m²
  maxSize: number | null;
  types: ListingType[]; // empty: every type
  minRooms: number | null;
  minBedrooms: number | null;
  municipality: string;
  postcode: string;
  // Only listings first seen within this many days (0: any).
  newDays: number;
  openHouse: boolean;
};

// The subset a monitoring area can carry.
export type WatchFilters = Pick<
  ListingFilters,
  | "minPrice"
  | "maxPrice"
  | "minSize"
  | "maxSize"
  | "types"
  | "minRooms"
  | "minBedrooms"
>;

export const EMPTY_FILTERS: ListingFilters = {
  minPrice: null,
  maxPrice: null,
  minSize: null,
  maxSize: null,
  types: [],
  minRooms: null,
  minBedrooms: null,
  municipality: "",
  postcode: "",
  newDays: 0,
  openHouse: false,
};

export const EMPTY_WATCH_FILTERS: WatchFilters = {
  minPrice: null,
  maxPrice: null,
  minSize: null,
  maxSize: null,
  types: [],
  minRooms: null,
  minBedrooms: null,
};

const TYPES: ListingType[] = ["apartment", "house", "terraced", "other"];
const DAY = 86_400_000;

const bounded = (v: unknown, min: number, max: number) => {
  const n = typeof v === "string" && v.trim() !== "" ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= min && n <= max
    ? Math.round(n)
    : null;
};

export function normalizeWatchFilters(raw: unknown): WatchFilters {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<
    string,
    unknown
  >;
  const f: WatchFilters = {
    minPrice: bounded(r.minPrice, 0, 5e9),
    maxPrice: bounded(r.maxPrice, 0, 5e9),
    minSize: bounded(r.minSize, 0, 5000),
    maxSize: bounded(r.maxSize, 0, 5000),
    types: Array.isArray(r.types)
      ? TYPES.filter((t) => (r.types as unknown[]).includes(t))
      : [],
    minRooms: bounded(r.minRooms, 1, 20),
    minBedrooms: bounded(r.minBedrooms, 1, 20),
  };
  // A swapped range is almost always a typo; keep the user's intent.
  if (f.minPrice !== null && f.maxPrice !== null && f.minPrice > f.maxPrice)
    [f.minPrice, f.maxPrice] = [f.maxPrice, f.minPrice];
  if (f.minSize !== null && f.maxSize !== null && f.minSize > f.maxSize)
    [f.minSize, f.maxSize] = [f.maxSize, f.minSize];
  if (f.types.length === TYPES.length) f.types = [];
  return f;
}

export function matchesFilters(
  l: Pick<
    Listing,
    | "price"
    | "size"
    | "type"
    | "rooms"
    | "bedrooms"
    | "address"
    | "firstSeen"
    | "openHouse"
  >,
  f: Partial<ListingFilters>,
  now = Date.now(),
) {
  const atLeast = (v: number | null, min: number | null | undefined) =>
    min == null || (v !== null && v >= min);
  const atMost = (v: number | null, max: number | null | undefined) =>
    max == null || (v !== null && v <= max);
  if (!atLeast(l.price, f.minPrice) || !atMost(l.price, f.maxPrice))
    return false;
  if (!atLeast(l.size, f.minSize) || !atMost(l.size, f.maxSize)) return false;
  if (f.types?.length && (l.type === null || !f.types.includes(l.type)))
    return false;
  if (!atLeast(l.rooms, f.minRooms) || !atLeast(l.bedrooms, f.minBedrooms))
    return false;
  if (f.municipality && l.address.municipality !== f.municipality) return false;
  if (f.postcode && l.address.postcode !== f.postcode) return false;
  if (f.newDays && now - Date.parse(l.firstSeen) > f.newDays * DAY)
    return false;
  if (
    f.openHouse &&
    (!l.openHouse || Date.parse(l.openHouse.start) < now - DAY)
  )
    return false;
  return true;
}

export function activeFilterCount(f: ListingFilters) {
  return (
    Number(f.minPrice !== null || f.maxPrice !== null) +
    Number(f.minSize !== null || f.maxSize !== null) +
    Number(f.types.length > 0) +
    Number(f.minRooms !== null) +
    Number(f.minBedrooms !== null) +
    Number(Boolean(f.municipality)) +
    Number(Boolean(f.postcode)) +
    Number(f.newDays > 0) +
    Number(f.openHouse)
  );
}

// Fields a set filter needs; listings missing them are excluded, which the
// interface explains.
export function requiredFields(f: Partial<ListingFilters>) {
  const out: string[] = [];
  if (f.minPrice != null || f.maxPrice != null) out.push("verð");
  if (f.minSize != null || f.maxSize != null) out.push("stærð");
  if (f.types?.length) out.push("tegund");
  if (f.minRooms != null) out.push("herbergjafjölda");
  if (f.minBedrooms != null) out.push("fjölda svefnherbergja");
  return out;
}

// Short Icelandic summary, e.g. "Fjölbýli · 70–110 m² · mest 90 m.kr.".
export function describeFilters(f: Partial<ListingFilters>) {
  const mkr = (n: number) =>
    `${String(Math.round(n / 1e5) / 10).replace(".", ",")} m.kr.`;
  const parts: string[] = [];
  if (f.types?.length)
    parts.push(
      f.types
        .map(
          (t) =>
            ({
              apartment: "Fjölbýli",
              house: "Einbýli",
              terraced: "Rað-/parhús",
              other: "Annað",
            })[t],
        )
        .join(" eða "),
    );
  if (f.minSize != null && f.maxSize != null)
    parts.push(`${f.minSize}–${f.maxSize} m²`);
  else if (f.minSize != null) parts.push(`minnst ${f.minSize} m²`);
  else if (f.maxSize != null) parts.push(`mest ${f.maxSize} m²`);
  if (f.minRooms != null) parts.push(`${f.minRooms}+ herbergi`);
  if (f.minBedrooms != null) parts.push(`${f.minBedrooms}+ svefnherbergi`);
  if (f.minPrice != null && f.maxPrice != null)
    parts.push(`${mkr(f.minPrice)}–${mkr(f.maxPrice)}`);
  else if (f.maxPrice != null) parts.push(`mest ${mkr(f.maxPrice)}`);
  else if (f.minPrice != null) parts.push(`minnst ${mkr(f.minPrice)}`);
  return parts.length ? parts.join(" · ") : "Allar eignir";
}
