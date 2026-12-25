// Monitoring areas ("vaktarsvæði"): named geometry plus property filters.
// Isomorphic: the browser keeps unsaved drafts in localStorage with this schema
// and the server validates exactly the same structure before storing it.
import { contains, validateGeometry, type AreaGeometry } from "./geo";
import {
  matchesFilters,
  normalizeWatchFilters,
  type WatchFilters,
} from "./listing-filter";
import type { Listing } from "./listing-types";

export const MAX_AREAS = 10;
export const AREA_NAME_MAX = 60;
// Restrained, distinguishable outlines that keep 3:1 contrast on the map base.
// The first is the default for a new area; stored areas keep their colour.
export const AREA_COLORS = [
  "#3f62b0",
  "#b45a24",
  "#2e715c",
  "#8c4592",
  "#8a6d0f",
  "#24808f",
];

export type WatchArea = {
  id: string;
  name: string;
  color: string;
  enabled: boolean;
  geometry: AreaGeometry;
  filters: WatchFilters;
  created: string;
  updated: string;
  // Set by the server when monitoring of this area version starts; only listings
  // first observed after this time can trigger alerts.
  activeSince: string | null;
};

export function cleanAreaName(name: unknown) {
  return typeof name === "string"
    ? name
        .replace(/[\u0000-\u001f\u007f<>]/g, " ")
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, AREA_NAME_MAX)
    : "";
}

const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

export type AreaResult =
  { ok: true; area: WatchArea } | { ok: false; error: string };

export function validateArea(raw: unknown, now: string): AreaResult {
  if (!raw || typeof raw !== "object")
    return { ok: false, error: "Svæði vantar." };
  const r = raw as Record<string, unknown>;
  const id =
    typeof r.id === "string" && /^[\w-]{1,40}$/.test(r.id) ? r.id : null;
  if (!id) return { ok: false, error: "Svæðið vantar auðkenni." };
  const name = cleanAreaName(r.name);
  if (!name) return { ok: false, error: "Gefðu svæðinu nafn." };
  const geometry = validateGeometry(r.geometry);
  if (!geometry.ok) return { ok: false, error: `${name}: ${geometry.error}` };
  return {
    ok: true,
    area: {
      id,
      name,
      color:
        typeof r.color === "string" && AREA_COLORS.includes(r.color)
          ? r.color
          : AREA_COLORS[0],
      enabled: r.enabled !== false,
      geometry: geometry.geometry,
      filters: normalizeWatchFilters(r.filters),
      created:
        typeof r.created === "string" && ISO.test(r.created) ? r.created : now,
      updated:
        typeof r.updated === "string" && ISO.test(r.updated) ? r.updated : now,
      activeSince:
        typeof r.activeSince === "string" && ISO.test(r.activeSince)
          ? r.activeSince
          : null,
    },
  };
}

export function validateAreas(
  raw: unknown,
  now: string,
): { ok: true; areas: WatchArea[] } | { ok: false; error: string } {
  if (!Array.isArray(raw)) return { ok: false, error: "Svæði vantar." };
  if (raw.length > MAX_AREAS)
    return { ok: false, error: `Mest ${MAX_AREAS} vaktarsvæði.` };
  const areas: WatchArea[] = [],
    ids = new Set<string>();
  for (const item of raw) {
    const result = validateArea(item, now);
    if (!result.ok) return result;
    if (ids.has(result.area.id))
      return { ok: false, error: "Tvö svæði hafa sama auðkenni." };
    ids.add(result.area.id);
    areas.push(result.area);
  }
  return { ok: true, areas };
}

// Whether a listing's location reliably falls inside the area. Listings with
// no coordinates or only an approximate location never match: a monitoring
// alert must not depend on a guessed position.
export function inArea(
  l: Pick<Listing, "location">,
  area: Pick<WatchArea, "geometry">,
) {
  return (
    l.location !== null &&
    l.location.precision === "exact" &&
    contains(area.geometry, l.location.coordinates)
  );
}

type Matchable = Pick<
  Listing,
  | "location"
  | "price"
  | "size"
  | "type"
  | "rooms"
  | "bedrooms"
  | "address"
  | "firstSeen"
  | "openHouse"
>;
export function areaMatches(l: Matchable, area: WatchArea, now?: number) {
  return (
    area.enabled && inArea(l, area) && matchesFilters(l, area.filters, now)
  );
}

// Areas (ids) whose monitoring would alert on this listing: enabled, active
// since before the listing was first observed, and matching.
export function alertingAreas(l: Listing, areas: WatchArea[]) {
  return areas.filter(
    (a) =>
      a.activeSince !== null &&
      Date.parse(l.firstSeen) >= Date.parse(a.activeSince) &&
      areaMatches(l, a),
  );
}

// Editing geometry or filters restarts monitoring for that area so listings
// already on the market do not arrive as "new"; renaming or recolouring does not.
export function substantiveChange(a: WatchArea, b: WatchArea) {
  return (
    JSON.stringify(a.geometry) !== JSON.stringify(b.geometry) ||
    JSON.stringify(a.filters) !== JSON.stringify(b.filters) ||
    (!a.enabled && b.enabled)
  );
}

export function newAreaId() {
  const bytes = new Uint8Array(9);
  crypto.getRandomValues(bytes);
  return `a${Array.from(bytes, (b) => b.toString(36).padStart(2, "0"))
    .join("")
    .slice(0, 14)}`;
}
