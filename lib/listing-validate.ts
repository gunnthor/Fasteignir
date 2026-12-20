// Validation of listings returned by provider adapters. Every adapter maps its
// own format to a candidate ProviderListing and passes it through here, so the
// map, the alerts and the storage only ever see bounded, well-typed values.
// Missing values stay null; nothing is defaulted to zero.
import { ICELAND, inBbox, type LngLat } from "./geo";
import type { ListingType, ProviderListing } from "./listing-types";

const text = (v: unknown, max: number) =>
  typeof v === "string"
    ? v
        .replace(/[\u0000-\u001f\u007f]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, max) || null
    : null;
const numberIn = (v: unknown, min: number, max: number) => {
  const n = typeof v === "string" && v.trim() ? Number(v) : v;
  return typeof n === "number" && Number.isFinite(n) && n >= min && n <= max
    ? n
    : null;
};
const intIn = (v: unknown, min: number, max: number) => {
  const n = numberIn(v, min, max);
  return n !== null && Number.isInteger(n) ? n : null;
};
const iso = (v: unknown) => {
  if (typeof v !== "string") return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? new Date(t).toISOString() : null;
};
const httpsUrl = (v: unknown) => {
  if (typeof v !== "string" || v.length > 500) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password ? u.toString() : null;
  } catch {
    return null;
  }
};

const TYPES: ListingType[] = ["apartment", "house", "terraced", "other"];
const STATUSES = ["active", "reserved", "sold", "unknown"] as const;

export type ValidationResult =
  { ok: true; listing: ProviderListing } | { ok: false; reason: string };

export function validateListing(raw: unknown): ValidationResult {
  if (!raw || typeof raw !== "object")
    return { ok: false, reason: "not an object" };
  const r = raw as Record<string, unknown>;
  const providerId = text(r.providerId, 100);
  if (!providerId || providerId !== r.providerId || !/^[\w.:-]+$/.test(providerId))
    return { ok: false, reason: "providerId" };
  const url = httpsUrl(r.url);
  if (!url) return { ok: false, reason: "url" };
  const a = (r.address ?? {}) as Record<string, unknown>,
    street = text(a.street, 120);
  if (!street) return { ok: false, reason: "address" };
  const postcode = text(a.postcode, 4);
  let location: ProviderListing["location"] = null;
  const loc = r.location as Record<string, unknown> | null | undefined;
  if (loc) {
    const c = loc.coordinates as unknown[];
    const point: LngLat | null =
      Array.isArray(c) &&
      c.length === 2 &&
      c.every((n) => typeof n === "number" && Number.isFinite(n))
        ? [c[0] as number, c[1] as number]
        : null;
    // Coordinates outside Iceland are discarded rather than guessed at.
    if (point && inBbox(point, ICELAND))
      location = {
        coordinates: point,
        precision: loc.precision === "exact" ? "exact" : "approximate",
      };
  }
  const status = STATUSES.includes(r.status as (typeof STATUSES)[number])
    ? (r.status as ProviderListing["status"])
    : "unknown";
  const fastnum = text(r.fastnum, 8);
  const open = r.openHouse as Record<string, unknown> | null | undefined;
  const openStart = open ? iso(open.start) : null;
  return {
    ok: true,
    listing: {
      providerId,
      url,
      status,
      providerStatus: text(r.providerStatus, 60),
      address: {
        street,
        number: text(a.number, 20),
        unit: text(a.unit, 40),
        postcode: postcode && /^\d{3}$/.test(postcode) ? postcode : null,
        municipality: text(a.municipality, 60),
      },
      location,
      price: intIn(r.price, 100_000, 10_000_000_000),
      type: TYPES.includes(r.type as ListingType)
        ? (r.type as ListingType)
        : null,
      size: numberIn(r.size, 5, 10_000),
      rooms: intIn(r.rooms, 0, 60),
      bedrooms: intIn(r.bedrooms, 0, 40),
      built: intIn(r.built, 1700, new Date().getUTCFullYear() + 5),
      fastnum: fastnum && /^\d{7}$/.test(fastnum) ? fastnum : null,
      openHouse: openStart ? { start: openStart, end: iso(open?.end) } : null,
      image: httpsUrl(r.image),
      sourceUpdated: iso(r.sourceUpdated),
      publishedAt: iso(r.publishedAt),
      agency: text(r.agency, 100),
    },
  };
}
