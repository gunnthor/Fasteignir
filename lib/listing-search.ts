// Advanced search over collected advertisements (MASTER_PROMPT §15), from
// the database view analytics.listing_facts (migration 0011).
//
// Missing data is unknown, never false: a filter on a field the listing does
// not have, or on history we did not observe (days on market and price
// reductions of listings already advertised when collection began), leaves the
// listing out by default but counts it as "unknown", and the user can choose
// to include such listings. Each filter therefore yields two SQL conditions:
// `strict` (certainly matches) and `possible` (matches or unknown).
//
// Every value reaches SQL as a bind parameter; column names come only from
// the constant tables below. Results are capped.
import type { Queryable } from "./db/pool";
import { adCovers } from "./listing-covers";
import { formatDistance, type AreaGeometry, type LngLat } from "./geo";
import { areaParam, parseAreaParam } from "./search-area";
export { areaParam, MAX_SEARCH_VERTICES, parseAreaParam } from "./search-area";
import { postcodeScope } from "./etl/scope";
import { parseAddress } from "./matching/address";
import { scopeRanges, TYPE_LABEL } from "./listing-analytics";
import {
  describeRenovationFilters,
  NO_RENOVATION_FILTERS,
  parseRenovationParams,
  renovationConditions,
  renovationFilterCount,
  renovationParams,
  type RenovationFilters,
  type RenovationGroup,
} from "./renovation-filters";
import {
  maintenanceCondition,
  MAINTENANCE_LEVELS,
  MAINTENANCE_PARTS,
  maintenanceParts,
  parseMaintenanceLevel,
  partAges,
  type MaintenanceLevel,
} from "./maintenance-filters";

export const PAGE_SIZE = 50;
export const MAX_PAGE = 40; // at most 2 000 results reachable by paging
export const MAP_LIMIT = 3000;
export const LARGE_CUT_PCT = 5; // "large recent price reduction"
export const RECENT_DAYS = 30;
export const LONG_LISTED_DAYS = 90;
// "Recently sold nearby": another unit at the same staðfang sold (§15; D30).
export const NEARBY_SALE_DAYS = 365;
// "Requires further investigation": the advertisement disagrees with the
// register or the estimate by at least this much.
export const AREA_MISMATCH_PCT = 10;
export const ESTIMATE_GAP_PCT = 25;

export const PROPERTY_TYPES = [
  "apartment",
  "house",
  "terraced",
  "other",
] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

export const STATUSES = {
  virk: {
    label: "Í auglýsingu (líka frátekið)",
    values: ["active", "reserved"],
  },
  fratekin: { label: "Frátekið", values: ["reserved"] },
  ekki_sed: { label: "Sást ekki í síðustu sókn", values: ["unavailable"] },
  fjarlaegd: { label: "Ekki lengur auglýst", values: ["removed"] },
  seld: { label: "Sala staðfest í kaupskrá", values: ["sold_confirmed"] },
  seld_skv: { label: "Seld skv. auglýsanda", values: ["sold_reported"] },
  allar: {
    label: "Allar",
    values: [
      "active",
      "reserved",
      "unavailable",
      "removed",
      "sold_reported",
      "sold_confirmed",
    ],
  },
} as const;
export type StatusKey = keyof typeof STATUSES;

export const SORTS = {
  nyjast: { label: "Nýjast fyrst séð", sql: "first_seen_at DESC" },
  verd_upp: { label: "Lægst verð", sql: "current_price ASC NULLS LAST" },
  verd_nidur: { label: "Hæst verð", sql: "current_price DESC NULLS LAST" },
  fmverd_upp: {
    label: "Lægst fermetraverð",
    sql: "price_per_m2 ASC NULLS LAST",
  },
  fmverd_nidur: {
    label: "Hæst fermetraverð",
    sql: "price_per_m2 DESC NULLS LAST",
  },
  staerd_nidur: { label: "Stærst", sql: "area_m2 DESC NULLS LAST" },
  dagar_nidur: {
    label: "Lengst á markaði",
    sql: "days_on_market DESC NULLS LAST",
  },
  laekkun: { label: "Mest lækkun", sql: "reduced_pct DESC NULLS LAST" },
  undir_mati: {
    label: "Mest undir áætluðu verði",
    sql: "ask_vs_estimate_pct ASC NULLS LAST",
  },
} as const;
export type SortKey = keyof typeof SORTS;

// Features the advertiser ticks on the advertisement page (D31), read by the
// listing_details job. An advertisement whose page has not been read yet is
// unknown; one that was read and does not list the feature does not match.
// Ticked on the advertisement page or named in its description
// (lib/listing-features.ts: Svalir, Garður, Lyfta, Bílskúr, Bílastæði).
export const FEATURES = {
  bilskur: "Bílskúr",
  bilastaedi: "Bílastæði",
  lyfta: "Lyfta",
  svalir: "Svalir",
  serinngangur: "Sérinngangur",
  thvottahus: "Þvottahús",
  gardur: "Garður",
  utsyni: "Útsýni",
} as const;
export type FeatureKey = keyof typeof FEATURES;

export type SearchFilters = {
  postcodes: string[];
  municipality: string | null;
  street: string | null;
  // A custom area drawn on the map, or a circle around a place (§15 "custom
  // map-drawn areas", "distance from a location"); `place` names the circle's
  // centre for labels only.
  area: AreaGeometry | null;
  place: string | null;
  types: PropertyType[];
  features: FeatureKey[];
  priceMin: number | null; // kr.
  priceMax: number | null;
  areaMin: number | null; // m²
  areaMax: number | null;
  bedroomsMin: number | null;
  builtMin: number | null;
  builtMax: number | null;
  floorMin: number | null; // registry floor (FEPILOG), 0 = basement
  floorMax: number | null;
  ppmMin: number | null; // kr./m²
  ppmMax: number | null;
  estMin: number | null; // kr., latest comparable-sales estimate (0013)
  estMax: number | null;
  assessMin: number | null; // kr., current fasteignamat
  assessMax: number | null;
  daysMin: number | null;
  daysMax: number | null;
  reductionsMin: number | null;
  longListed: boolean; // > 90 days
  multipleReductions: boolean; // ≥ 2
  recentCut: boolean; // ≥ 5 % within 30 days
  belowEstimate: boolean; // asking price below the estimated value
  nearbySale: boolean; // another unit at the same staðfang sold recently
  investigate: boolean; // ad disagrees with the register or the estimate
  // Renovation history (§12, lib/renovation-filters.ts).
  renovation: RenovationFilters;
  // Estimated maintenance need (§15, lib/maintenance-filters.ts; D30).
  maintenance: MaintenanceLevel | null;
  status: StatusKey;
  includeUnknown: boolean;
  sort: SortKey;
  page: number;
  view: "listi" | "kort" | "myndir";
};

export const DEFAULT_FILTERS: SearchFilters = {
  postcodes: [],
  municipality: null,
  street: null,
  area: null,
  place: null,
  types: [],
  features: [],
  priceMin: null,
  priceMax: null,
  areaMin: null,
  areaMax: null,
  bedroomsMin: null,
  builtMin: null,
  builtMax: null,
  floorMin: null,
  floorMax: null,
  ppmMin: null,
  ppmMax: null,
  estMin: null,
  estMax: null,
  assessMin: null,
  assessMax: null,
  daysMin: null,
  daysMax: null,
  reductionsMin: null,
  longListed: false,
  multipleReductions: false,
  recentCut: false,
  belowEstimate: false,
  nearbySale: false,
  investigate: false,
  renovation: NO_RENOVATION_FILTERS,
  maintenance: null,
  status: "virk",
  includeUnknown: false,
  sort: "nyjast",
  page: 1,
  view: "listi",
};

type Params = Record<string, string | string[] | undefined>;

// Numeric fields: URL name, label for messages, unit scale (the form takes
// millions of krónur and thousands of kr./m²) and the accepted range.
const NUMERIC = {
  priceMin: {
    key: "verd_fra",
    label: "Verð frá",
    scale: 1e6,
    min: 0,
    max: 10_000,
  },
  priceMax: {
    key: "verd_til",
    label: "Verð til",
    scale: 1e6,
    min: 0,
    max: 10_000,
  },
  areaMin: {
    key: "fm_fra",
    label: "Stærð frá",
    scale: 1,
    min: 0,
    max: 100_000,
  },
  areaMax: {
    key: "fm_til",
    label: "Stærð til",
    scale: 1,
    min: 0,
    max: 100_000,
  },
  bedroomsMin: {
    key: "svefnh",
    label: "Svefnherbergi",
    scale: 1,
    min: 0,
    max: 30,
  },
  builtMin: {
    key: "ar_fra",
    label: "Byggingarár frá",
    scale: 1,
    min: 1700,
    max: 2100,
  },
  builtMax: {
    key: "ar_til",
    label: "Byggingarár til",
    scale: 1,
    min: 1700,
    max: 2100,
  },
  floorMin: {
    key: "haed_fra",
    label: "Hæð frá",
    scale: 1,
    min: 0,
    max: 99,
  },
  floorMax: {
    key: "haed_til",
    label: "Hæð til",
    scale: 1,
    min: 0,
    max: 99,
  },
  ppmMin: {
    key: "fmverd_fra",
    label: "Fermetraverð frá",
    scale: 1e3,
    min: 0,
    max: 100_000,
  },
  ppmMax: {
    key: "fmverd_til",
    label: "Fermetraverð til",
    scale: 1e3,
    min: 0,
    max: 100_000,
  },
  estMin: {
    key: "mat_fra",
    label: "Áætlað verð frá",
    scale: 1e6,
    min: 0,
    max: 10_000,
  },
  estMax: {
    key: "mat_til",
    label: "Áætlað verð til",
    scale: 1e6,
    min: 0,
    max: 10_000,
  },
  assessMin: {
    key: "fmat_fra",
    label: "Fasteignamat frá",
    scale: 1e6,
    min: 0,
    max: 10_000,
  },
  assessMax: {
    key: "fmat_til",
    label: "Fasteignamat til",
    scale: 1e6,
    min: 0,
    max: 10_000,
  },
  daysMin: {
    key: "dagar_fra",
    label: "Dagar á markaði frá",
    scale: 1,
    min: 0,
    max: 36_500,
  },
  daysMax: {
    key: "dagar_til",
    label: "Dagar á markaði til",
    scale: 1,
    min: 0,
    max: 36_500,
  },
  reductionsMin: {
    key: "laekkanir",
    label: "Verðlækkanir",
    scale: 1,
    min: 0,
    max: 100,
  },
} as const;
type NumericKey = keyof typeof NUMERIC;
const RANGES: [NumericKey, NumericKey][] = [
  ["priceMin", "priceMax"],
  ["areaMin", "areaMax"],
  ["builtMin", "builtMax"],
  ["floorMin", "floorMax"],
  ["ppmMin", "ppmMax"],
  ["estMin", "estMax"],
  ["assessMin", "assessMax"],
  ["daysMin", "daysMax"],
];

const first = (p: Params, k: string) => {
  const v = p[k];
  return ((Array.isArray(v) ? v[0] : v) ?? "").trim().slice(0, 100);
};
const all = (p: Params, k: string) => {
  const v = p[k];
  return (Array.isArray(v) ? v : v == null ? [] : [v]).slice(0, 20);
};

// "49,9" and "49.9" are both 49,9; Icelandic thousands dots ("1.200") are not
// decimals when followed by exactly three digits.
export function parseNumber(raw: string): number | null {
  let s = raw.replace(/\s+/gu, "");
  if (!s) return null;
  if (/^\d{1,3}(\.\d{3})+(,\d+)?$/u.test(s)) s = s.replace(/\./gu, "");
  s = s.replace(",", ".");
  if (!/^\d+(\.\d+)?$/u.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

export function parseSearch(p: Params): {
  filters: SearchFilters;
  errors: string[];
} {
  // Fresh arrays: pushing into the defaults' would leak between requests.
  const f: SearchFilters = {
    ...DEFAULT_FILTERS,
    postcodes: [],
    types: [],
    features: [],
  };
  const errors: string[] = [];

  const codes = all(p, "pnr")
    .join(",")
    .split(/[\s,;]+/u)
    .filter(Boolean);
  for (const c of codes)
    if (/^\d{3}$/u.test(c)) {
      if (!f.postcodes.includes(c) && f.postcodes.length < 30)
        f.postcodes.push(c);
    } else errors.push(`Ógilt póstnúmer „${c.slice(0, 10)}“ var hunsað.`);

  const muni = first(p, "sveitarfelag");
  if (muni) {
    if (/^[\p{L} .-]{2,60}$/u.test(muni)) f.municipality = muni;
    else errors.push("Ógilt sveitarfélag var hunsað.");
  }
  const area = (() => {
    const v = p.svaedi;
    return ((Array.isArray(v) ? v[0] : v) ?? "").trim().slice(0, 1200);
  })();
  if (area) {
    const g = parseAreaParam(area);
    if (g) f.area = g;
    else errors.push("Ógilt svæði á korti var hunsað.");
  }
  const place = first(p, "stadur");
  if (place && f.area?.kind === "circle") {
    if (/^[\p{L}\p{N} .,'-]{1,80}$/u.test(place)) f.place = place;
    else errors.push("Ógilt staðarheiti var hunsað.");
  }
  const street = first(p, "gata");
  if (street) {
    if (/^[\p{L}\p{N} .'-]{1,60}$/u.test(street)) f.street = street;
    else errors.push("Ógilt götuheiti var hunsað.");
  }
  for (const t of all(p, "tegund"))
    if ((PROPERTY_TYPES as readonly string[]).includes(t)) {
      if (!f.types.includes(t as PropertyType)) f.types.push(t as PropertyType);
    } else errors.push("Óþekkt tegund eignar var hunsuð.");
  for (const k of all(p, "eiginleiki"))
    if (Object.hasOwn(FEATURES, k)) {
      if (!f.features.includes(k as FeatureKey))
        f.features.push(k as FeatureKey);
    } else errors.push("Óþekktur eiginleiki var hunsaður.");

  for (const [k, def] of Object.entries(NUMERIC) as [
    NumericKey,
    (typeof NUMERIC)[NumericKey],
  ][]) {
    const raw = first(p, def.key);
    if (!raw) continue;
    const v = parseNumber(raw);
    if (v === null || v < def.min || v > def.max) {
      errors.push(`Ógilt gildi í „${def.label}“ var hunsað.`);
      continue;
    }
    f[k] = Math.round(v * def.scale);
  }
  for (const [lo, hi] of RANGES) {
    const a = f[lo],
      b = f[hi];
    if (a !== null && b !== null && a > b) {
      f[lo] = b;
      f[hi] = a;
      errors.push(
        `„${NUMERIC[lo].label}“ var hærra en „${NUMERIC[hi].label}“; gildunum var víxlað.`,
      );
    }
  }
  f.longListed = first(p, "yfir90") === "1";
  f.multipleReductions = first(p, "margar") === "1";
  f.recentCut = first(p, "nyleg") === "1";
  f.belowEstimate = first(p, "undir_mati") === "1";
  f.nearbySale = first(p, "sala_husi") === "1";
  f.investigate = first(p, "athuga") === "1";
  f.includeUnknown = first(p, "othekkt") === "1";
  const renovation = parseRenovationParams(all(p, "framkv"), {
    major: first(p, "framkv_helstu"),
    unknown: first(p, "framkv_othekkt"),
    verified: first(p, "framkv_stadfest"),
  });
  f.renovation = renovation.filters;
  errors.push(...renovation.errors);
  const maintenance = first(p, "vidhald");
  if (maintenance) {
    f.maintenance = parseMaintenanceLevel(maintenance);
    if (!f.maintenance) errors.push("Óþekkt viðhaldsþörf var hunsuð.");
  }

  const status = first(p, "stada");
  if (status) {
    if (Object.hasOwn(STATUSES, status)) f.status = status as StatusKey;
    else errors.push("Óþekkt staða var hunsuð.");
  }
  const sort = first(p, "rada");
  if (sort) {
    if (Object.hasOwn(SORTS, sort)) f.sort = sort as SortKey;
    else errors.push("Óþekkt röðun var hunsuð.");
  }
  const page = Number(first(p, "sida") || "1");
  f.page = Number.isInteger(page) && page >= 1 ? Math.min(page, MAX_PAGE) : 1;
  const view = first(p, "synd");
  f.view = view === "kort" || view === "myndir" ? view : "listi";
  return { filters: f, errors };
}

// Back to URL parameters (defaults left out), for links and paging.
export function searchQuery(
  f: SearchFilters,
  change: Partial<SearchFilters> = {},
) {
  const v = { ...f, ...change };
  const q = new URLSearchParams();
  if (v.postcodes.length) q.set("pnr", v.postcodes.join(","));
  if (v.municipality) q.set("sveitarfelag", v.municipality);
  if (v.street) q.set("gata", v.street);
  if (v.area) q.set("svaedi", areaParam(v.area));
  if (v.area?.kind === "circle" && v.place) q.set("stadur", v.place);
  for (const t of v.types) q.append("tegund", t);
  for (const k of v.features) q.append("eiginleiki", k);
  for (const [k, def] of Object.entries(NUMERIC) as [
    NumericKey,
    (typeof NUMERIC)[NumericKey],
  ][]) {
    const n = v[k];
    if (n !== null) q.set(def.key, String(n / def.scale));
  }
  if (v.longListed) q.set("yfir90", "1");
  if (v.multipleReductions) q.set("margar", "1");
  if (v.recentCut) q.set("nyleg", "1");
  if (v.belowEstimate) q.set("undir_mati", "1");
  if (v.nearbySale) q.set("sala_husi", "1");
  if (v.investigate) q.set("athuga", "1");
  for (const [k, x] of renovationParams(v.renovation)) q.append(k, x);
  if (v.maintenance) q.set("vidhald", v.maintenance);
  if (v.status !== DEFAULT_FILTERS.status) q.set("stada", v.status);
  if (v.includeUnknown) q.set("othekkt", "1");
  if (v.sort !== DEFAULT_FILTERS.sort) q.set("rada", v.sort);
  if (v.page > 1) q.set("sida", String(v.page));
  if (v.view !== "listi") q.set("synd", v.view);
  return q.toString();
}

export function activeFilterCount(f: SearchFilters) {
  let n = 0;
  if (f.postcodes.length) n++;
  if (f.municipality) n++;
  if (f.street) n++;
  if (f.area) n++;
  if (f.types.length) n++;
  if (f.features.length) n++;
  for (const k of Object.keys(NUMERIC) as NumericKey[]) if (f[k] !== null) n++;
  return (
    n +
    [
      f.longListed,
      f.multipleReductions,
      f.recentCut,
      f.belowEstimate,
      f.nearbySale,
      f.investigate,
    ].filter(Boolean).length +
    renovationFilterCount(f.renovation) +
    (f.maintenance ? 1 : 0)
  );
}

// Saved searches (Vöktun, target_type 'search'): the key is the canonical
// query of the filters alone. Status, sort, paging, view and "include
// unknown" are how a search is shown, not what it looks for, so they are left
// out; notifications always use the certain matches.
export function savedSearchKey(f: SearchFilters) {
  return searchQuery({
    ...f,
    status: DEFAULT_FILTERS.status,
    sort: DEFAULT_FILTERS.sort,
    page: 1,
    view: "listi",
    includeUnknown: false,
  });
}

export const SAVED_SEARCH_MAX_LENGTH = 2000;

// A stored key back to filters; null when it is not a valid canonical key
// with at least one filter (a search over everything would notify about
// every listing in the scope).
export function parseSavedSearch(key: string): SearchFilters | null {
  if (!key || key.length > SAVED_SEARCH_MAX_LENGTH) return null;
  const params: Params = {};
  for (const [k, v] of new URLSearchParams(key)) {
    const old = params[k];
    params[k] =
      old === undefined ? v : [...(Array.isArray(old) ? old : [old]), v];
  }
  const { filters, errors } = parseSearch(params);
  if (errors.length || activeFilterCount(filters) === 0) return null;
  return savedSearchKey(filters) === key ? filters : null;
}

// Short Icelandic description of a search, for labels and notifications.
export function describeSearch(f: SearchFilters) {
  const mkr = (n: number) =>
    `${String(Math.round(n / 1e5) / 10).replace(".", ",")} m.kr.`;
  const span = (
    lo: number | null,
    hi: number | null,
    show: (n: number) => string,
  ) =>
    lo !== null && hi !== null
      ? `${show(lo)}–${show(hi)}`
      : lo !== null
        ? `frá ${show(lo)}`
        : hi !== null
          ? `til ${show(hi)}`
          : null;
  const types: Record<PropertyType, string> = {
    apartment: "fjölbýli",
    house: "sérbýli",
    terraced: "raðhús og parhús",
    other: "annað",
  };
  const parts = [
    f.postcodes.length ? f.postcodes.join(", ") : null,
    f.municipality,
    f.street,
    f.area?.kind === "circle"
      ? `innan ${formatDistance(f.area.radius)} frá ${f.place ?? "punkti á korti"}`
      : f.area
        ? "teiknað svæði"
        : null,
    f.types.length ? f.types.map((t) => types[t]).join(", ") : null,
    f.features.length
      ? f.features.map((k) => FEATURES[k].toLocaleLowerCase("is")).join(", ")
      : null,
    span(f.priceMin, f.priceMax, mkr),
    span(f.areaMin, f.areaMax, (n) => `${n} m²`),
    f.bedroomsMin !== null ? `${f.bedroomsMin}+ svefnherb.` : null,
    span(f.builtMin, f.builtMax, String),
    span(f.floorMin, f.floorMax, (n) => (n === 0 ? "kjallari" : `${n}. hæð`)),
    span(f.ppmMin, f.ppmMax, (n) => `${Math.round(n / 1000)} þús. kr./m²`),
    span(f.daysMin, f.daysMax, (n) => `${n} daga`),
    f.reductionsMin !== null ? `${f.reductionsMin}+ verðlækkanir` : null,
    f.longListed ? "yfir 90 daga á markaði" : null,
    f.multipleReductions ? "margar verðlækkanir" : null,
    f.recentCut ? "nýleg verðlækkun" : null,
    span(f.estMin, f.estMax, (n) => `mat ${mkr(n)}`),
    span(f.assessMin, f.assessMax, (n) => `fasteignamat ${mkr(n)}`),
    f.belowEstimate ? "undir áætluðu verði" : null,
    f.nearbySale ? "nýleg sala í sama húsi" : null,
    f.investigate ? "þarfnast nánari skoðunar" : null,
    ...describeRenovationFilters(f.renovation),
    f.maintenance ? MAINTENANCE_LEVELS[f.maintenance].describe : null,
  ].filter(Boolean);
  return parts.join(" · ").slice(0, 80) || "Allar auglýsingar";
}

// WHERE clause for listings a saved search certainly matches, whatever their
// status (events such as "removed" concern listings no longer active), for
// rows of analytics.listing_facts. Parameters are numbered from start + 1.
export function savedSearchMatchSql(
  f: SearchFilters,
  scope: string,
  start: number,
) {
  const ranges = scopeRanges(scope);
  const values: unknown[] = [ranges?.lo ?? null, ranges?.hi ?? null];
  const { conditions, values: v } = buildConditions(
    { ...f, status: "allar" },
    start + 2,
  );
  values.push(...v);
  const where = [
    scopeSql(`$${start + 1}`, `$${start + 2}`),
    ...conditions.map((c) => c.strict),
  ].join(" AND ");
  return { where, values };
}

// Listing facts with the unit's latest estimate (analytics.property_valuations,
// 0013) and current fasteignamat; for an advertisement not matched to a
// registered unit, or whose unit has no estimate, the estimate from its own
// facts (analytics.listing_valuations, 0025, D43; est_basis 'listing'), and
// without a unit the fasteignamat on its page. An estimate that was not
// available counts as unknown.
// loc_lon/loc_lat: the advertisement's own point, else its matched staðfang's.
export const SEARCH_FROM = `(SELECT x.*, coalesce(v.est_central, lv.central) AS est_central,
    coalesce(v.est_low, lv.low) AS est_low, coalesce(v.est_high, lv.high) AS est_high,
    coalesce(v.est_on, lv.valued_on) AS est_on,
    CASE WHEN v.est_central IS NULL AND lv.central IS NOT NULL THEN 'listing' END AS est_basis,
    coalesce(a.value_isk, CASE WHEN x.fastnum IS NULL THEN ld.fasteignamat END) AS assessment, pu.building_id,
    pu.area_m2 AS registry_area,
    CASE WHEN pu.fepilog ~ '^[0-9]{6}$' THEN substr(pu.fepilog, 3, 2)::int
         WHEN pu.floor_code ~ '^[0-9]{2}$' THEN pu.floor_code::int END AS floor_no,
    coalesce(x.lon, ST_X(ad.geom)) AS loc_lon, coalesce(x.lat, ST_Y(ad.geom)) AS loc_lat,
    CASE WHEN coalesce(v.est_central, lv.central) > 0 AND x.current_price > 0
         THEN 100.0 * (x.current_price - coalesce(v.est_central, lv.central))
              / coalesce(v.est_central, lv.central) END AS ask_vs_estimate_pct
  FROM analytics.listing_facts x
  LEFT JOIN LATERAL (
    SELECT CASE WHEN p.available THEN p.central END AS est_central, CASE WHEN p.available THEN p.low END AS est_low,
      CASE WHEN p.available THEN p.high END AS est_high, p.valued_on AS est_on
    FROM analytics.property_valuations p WHERE p.fastnum = x.fastnum ORDER BY p.valued_on DESC, p.model DESC LIMIT 1
  ) v ON true
  LEFT JOIN analytics.listing_valuations lv ON lv.listing_id = x.listing_id AND lv.available
  LEFT JOIN core.listing_details ld ON ld.listing_id = x.listing_id
  LEFT JOIN core.property_assessments a
    ON a.fastnum = x.fastnum AND a.kind = 'fasteignamat' AND a.ended_batch_id IS NULL
  LEFT JOIN core.addresses ad ON ad.heinum = x.heinum
  LEFT JOIN core.property_units pu ON pu.fastnum = x.fastnum
) x`;

export type Condition = { strict: string; possible: string };

const polygonWkt = (ring: LngLat[]) =>
  `POLYGON((${[...ring, ring[0]].map(([x, y]) => `${x} ${y}`).join(", ")}))`;

// Pure SQL builder: returns the conditions and their bind values. `start` is
// the number of parameters already used by the caller.
export function buildConditions(
  f: SearchFilters,
  start = 0,
): { conditions: Condition[]; values: unknown[] } {
  const values: unknown[] = [];
  const $ = (v: unknown) => {
    values.push(v);
    return `$${start + values.length}`;
  };
  const conditions: Condition[] = [];
  const known = (sql: string) =>
    conditions.push({ strict: sql, possible: sql });
  // A nullable field: unknown when null.
  const nullable = (col: string, sql: string) =>
    conditions.push({ strict: sql, possible: `(${col} IS NULL OR ${sql})` });
  const range = (col: string, min: number | null, max: number | null) => {
    const parts = [
      ...(min !== null ? [`${col} >= ${$(min)}`] : []),
      ...(max !== null ? [`${col} <= ${$(max)}`] : []),
    ];
    if (parts.length) nullable(col, parts.join(" AND "));
  };

  known(`status = ANY(${$(STATUSES[f.status].values)}::text[])`);
  if (f.postcodes.length) known(`postcode = ANY(${$(f.postcodes)}::text[])`);
  if (f.municipality)
    nullable("municipality", `municipality = ${$(f.municipality)}`);
  if (f.street) {
    const pattern =
      f.street.toLowerCase().replace(/[\\%_]/gu, (c) => `\\${c}`) + "%";
    nullable("street", `lower(street) LIKE ${$(pattern)}`);
  }
  // Listings without a location are unknown for an area.
  if (f.area?.kind === "circle")
    nullable(
      "loc_lat",
      `ST_DWithin(ST_SetSRID(ST_MakePoint(loc_lon, loc_lat), 4326)::geography, ST_SetSRID(ST_MakePoint(${$(f.area.center[0])}::float8, ${$(f.area.center[1])}::float8), 4326)::geography, ${$(f.area.radius)}::float8)`,
    );
  else if (f.area)
    nullable(
      "loc_lat",
      `ST_Covers(ST_GeomFromText(${$(polygonWkt(f.area.ring))}, 4326), ST_SetSRID(ST_MakePoint(loc_lon, loc_lat), 4326))`,
    );
  if (f.types.length) known(`property_type = ANY(${$(f.types)}::text[])`);
  if (f.features.length) {
    const has = `EXISTS (SELECT 1 FROM core.listing_details d WHERE d.listing_id = x.listing_id
      AND d.content_hash IS NOT NULL
      AND (d.features || d.described_features) @> ${$(f.features.map((k) => FEATURES[k]))}::text[])`;
    conditions.push({
      strict: has,
      possible: `(${has} OR NOT EXISTS (SELECT 1 FROM core.listing_details d WHERE d.listing_id = x.listing_id AND d.content_hash IS NOT NULL))`,
    });
  }
  range("current_price", f.priceMin, f.priceMax);
  range("area_m2", f.areaMin, f.areaMax);
  range("bedrooms", f.bedroomsMin, null);
  range("built_year", f.builtMin, f.builtMax);
  range("floor_no", f.floorMin, f.floorMax);
  range("price_per_m2", f.ppmMin, f.ppmMax);
  range("est_central", f.estMin, f.estMax);
  range("assessment", f.assessMin, f.assessMax);
  // Unknown when either price is missing (no estimate, or price not given).
  if (f.belowEstimate)
    conditions.push({
      strict: "current_price < est_central",
      possible:
        "(est_central IS NULL OR current_price IS NULL OR current_price < est_central)",
    });

  // Another unit at the same staðfang with a sale registered in the last
  // NEARBY_SALE_DAYS. Unknown without a matched staðfang.
  if (f.nearbySale)
    nullable(
      "heinum",
      `EXISTS (SELECT 1 FROM core.transaction_properties tp JOIN core.transactions t USING (faerslunumer)
         WHERE tp.heinum = x.heinum AND tp.fastnum IS DISTINCT FROM x.fastnum AND t.removed_batch_id IS NULL
           AND t.contract_date >= current_date - ${$(NEARBY_SALE_DAYS)}::int)`,
    );
  // The advertised area disagrees with the register, or the asking price is
  // far from the estimate. Only what is known can disagree.
  if (f.investigate)
    known(
      `((registry_area > 0 AND area_m2 > 0 AND abs(area_m2 - registry_area) >= ${$(AREA_MISMATCH_PCT / 100)}::float8 * registry_area)
        OR abs(ask_vs_estimate_pct) >= ${$(ESTIMATE_GAP_PCT)}::float8)`,
    );

  // Days on market: exact when we saw the start, otherwise a lower bound.
  const daysMin =
    Math.max(f.daysMin ?? 0, f.longListed ? LONG_LISTED_DAYS + 1 : 0) || null;
  const daysMax = f.daysMax;
  if (daysMin !== null || daysMax !== null) {
    const lo = daysMin !== null ? $(daysMin) : null;
    const hi = daysMax !== null ? $(daysMax) : null;
    const inRange = [
      ...(lo ? [`days_on_market >= ${lo}`] : []),
      ...(hi ? [`days_on_market <= ${hi}`] : []),
    ].join(" AND ");
    conditions.push({
      strict: `((days_known AND ${inRange}) OR (NOT days_known AND ${hi ? "false" : `days_on_market >= ${lo}`}))`,
      possible: `((days_known AND ${inRange}) OR (NOT days_known AND ${hi ? `days_on_market <= ${hi}` : "true"}))`,
    });
  }

  // Reductions before our first sighting are unknown.
  const cuts = Math.max(f.reductionsMin ?? 0, f.multipleReductions ? 2 : 0);
  if (cuts > 0) {
    const p = $(cuts);
    conditions.push({
      strict: `reductions >= ${p}`,
      possible: `(reductions >= ${p} OR NOT days_known)`,
    });
  }
  if (f.recentCut) {
    const pct = $(LARGE_CUT_PCT);
    const days = $(RECENT_DAYS);
    conditions.push({
      strict: `max_cut_pct_30d >= ${pct}`,
      possible: `(max_cut_pct_30d >= ${pct} OR (NOT days_known AND first_seen_at > now() - make_interval(days => ${days}::int)))`,
    });
  }
  // Renovation history: unknown unless a claim says otherwise.
  conditions.push(
    ...renovationConditions(f.renovation, $, "extract(year FROM now())::int"),
    ...(f.maintenance
      ? [
          maintenanceCondition(
            f.maintenance,
            $,
            "extract(year FROM now())::int",
          ),
        ]
      : []),
  );
  return { conditions, values };
}

export type SearchRow = {
  listingId: number;
  providerListingId: string;
  source: string;
  url: string | null;
  address: string;
  postcode: string | null;
  municipality: string | null;
  type: string;
  typeLabel: string;
  areaM2: number | null;
  rooms: number | null;
  bedrooms: number | null;
  price: number | null;
  originalPrice: number | null;
  pricePerM2: number | null;
  firstSeen: string;
  lastSeen: string;
  days: number;
  daysKnown: boolean;
  reductions: number;
  reducedBy: number;
  reducedPct: number | null;
  maxCut30d: number | null;
  status: string;
  fastnum: string | null;
  builtYear: number | null;
  builtYearSource: "unit" | "address" | null;
  agency: string | null;
  ads: number; // advertisements of this property in the chosen status
  lon: number | null;
  lat: number | null;
  soldPrice: number | null;
  soldDate: string | null;
  estimate: number | null;
  estimateLow: number | null;
  estimateHigh: number | null;
  estimateOn: string | null;
  // "listing": valued from the advertisement's own facts (D43).
  estimateBasis: "unit" | "listing";
  askVsEstimatePct: number | null;
  registryArea: number | null; // m², the matched unit in the register
  assessment: number | null;
  // Completed work known from renovation evidence (component keys of
  // lib/listing-renovations.ts COMPONENT), newest first.
  renovations: KnownWork[];
  // Major parts at or near their typical life by the construction year and
  // documented work (lib/maintenance-filters.ts); null = construction year
  // unknown.
  maintenanceDue: DuePart[] | null;
  // The advertisement's cover photo (hotlinked, D31) and number of photos.
  photo: string | null;
  photoCount: number;
};

export type SearchResult = {
  total: number; // properties matching (strict, or possible with includeUnknown)
  unknown: number; // properties left out (or included) only because data is unknown
  ads: number;
  rows: SearchRow[];
  mapped: number; // rows sent to the map (view = kort)
  page: number;
  pages: number;
};

const scopeSql = (
  lo: string,
  hi: string,
) => `(${lo}::int[] IS NULL OR (postcode ~ '^[0-9]{3}$'
  AND EXISTS (SELECT 1 FROM unnest(${lo}::int[], ${hi}::int[]) r(lo, hi) WHERE postcode::int BETWEEN r.lo AND r.hi)))`;
const SCOPE_SQL = scopeSql("$1", "$2");

// The whole search in SQL; exported for tests that check parameterization.
export function searchSql(
  f: SearchFilters,
  scope: string,
  limit: number,
  offset: number,
  located = false, // map: only rows with a location (counts stay whole)
) {
  const ranges = scopeRanges(scope);
  const { conditions, values } = buildConditions(f, 2);
  const strict = conditions.map((c) => c.strict).join(" AND ") || "true";
  const possible = conditions.map((c) => c.possible).join(" AND ") || "true";
  const params = [ranges?.lo ?? null, ranges?.hi ?? null, ...values];
  const lim = `$${params.push(limit)}`;
  const off = `$${params.push(offset)}`;
  // One row per property: the representative advertisement is a certain
  // match if there is one, then the one still advertised, then the latest.
  const sql = `WITH m AS (
  SELECT x.*, (${strict}) AS certain,
    CASE WHEN original_price > 0 AND current_price IS NOT NULL
         THEN 100.0 * (original_price - current_price) / original_price END AS reduced_pct
  FROM ${SEARCH_FROM}
  WHERE ${SCOPE_SQL} AND (${possible})
), d AS (
  SELECT DISTINCT ON (property_key) m.*,
    count(*) OVER (PARTITION BY property_key) AS ads,
    bool_or(certain) OVER (PARTITION BY property_key) AS any_certain
  FROM m
  ORDER BY property_key, certain DESC,${located ? " (loc_lat IS NOT NULL) DESC," : ""} (status IN ('active', 'reserved')) DESC, last_seen_at DESC, listing_id DESC
), counted AS (
  SELECT d.*, count(*) FILTER (WHERE any_certain) OVER () AS n_certain, count(*) OVER () AS n_possible,
    sum(ads) FILTER (WHERE any_certain) OVER () AS n_ads_certain, sum(ads) OVER () AS n_ads_possible
  FROM d
)
SELECT * FROM counted
WHERE ${f.includeUnknown ? "true" : "any_certain"}${located ? " AND loc_lat IS NOT NULL AND loc_lon IS NOT NULL" : ""}
ORDER BY ${SORTS[f.sort].sql}, listing_id DESC
LIMIT ${lim} OFFSET ${off}`;
  return { sql, params };
}

const num = (v: unknown) => (v == null ? null : Number(v));

export async function searchListings(
  db: Queryable,
  f: SearchFilters,
  opts: { scope?: string } = {},
): Promise<SearchResult> {
  const scope = opts.scope ?? postcodeScope().spec;
  const map = f.view === "kort";
  const limit = map ? MAP_LIMIT : PAGE_SIZE;
  const offset = map ? 0 : (f.page - 1) * PAGE_SIZE;
  const { sql, params } = searchSql(f, scope, limit, offset, map);
  let r = (await db.query(sql, params)).rows;
  let page = map ? 1 : f.page;
  // Counts ride on every row; with no rows, ask once more for them alone.
  let counts = r[0];
  if (!counts) {
    const probe = searchSql({ ...f, includeUnknown: true }, scope, 1, 0);
    counts = (await db.query(probe.sql, probe.params)).rows[0];
  }
  const certain = counts ? Number(counts.n_certain) : 0;
  const possible = counts ? Number(counts.n_possible) : 0;
  const total = f.includeUnknown ? possible : certain;
  // Past the last page: show the last page instead of nothing.
  if (!r.length && offset > 0 && total > 0) {
    page = Math.min(MAX_PAGE, Math.ceil(total / PAGE_SIZE));
    const again = searchSql(f, scope, PAGE_SIZE, (page - 1) * PAGE_SIZE);
    r = (await db.query(again.sql, again.params)).rows;
    counts = r[0] ?? counts;
  }
  const rows: SearchRow[] = r.map((x) => ({
    listingId: x.listing_id,
    providerListingId: x.provider_listing_id,
    source: x.source_code,
    url: x.url,
    address: x.address_text,
    postcode: x.postcode,
    municipality: x.municipality,
    type: x.property_type,
    typeLabel: TYPE_LABEL[x.property_type] ?? x.property_type,
    areaM2: num(x.area_m2),
    rooms: num(x.rooms),
    bedrooms: num(x.bedrooms),
    price: num(x.current_price),
    originalPrice: num(x.original_price),
    pricePerM2: num(x.price_per_m2),
    firstSeen: x.first_seen_at,
    lastSeen: x.last_seen_at,
    days: Number(x.days_on_market),
    daysKnown: Boolean(x.days_known),
    reductions: Number(x.reductions),
    reducedBy: Number(x.reduced_by),
    reducedPct: num(x.reduced_pct),
    maxCut30d: num(x.max_cut_pct_30d),
    status: x.status,
    fastnum: x.fastnum,
    builtYear: num(x.built_year),
    builtYearSource: x.built_year_source,
    agency: x.agency,
    ads: Number(x.ads),
    lon: num(x.loc_lon),
    lat: num(x.loc_lat),
    soldPrice: num(x.sold_price),
    soldDate: x.sold_date,
    estimate: num(x.est_central),
    estimateLow: num(x.est_low),
    estimateHigh: num(x.est_high),
    estimateOn: x.est_on,
    estimateBasis: x.est_basis === "listing" ? "listing" : "unit",
    askVsEstimatePct: num(x.ask_vs_estimate_pct),
    registryArea: num(x.registry_area),
    assessment: num(x.assessment),
    renovations: [],
    maintenanceDue: x.built_year == null ? null : [],
    photo: null,
    photoCount: 0,
  }));
  if (rows.length) {
    const covers = await adCovers(
      db,
      rows.map((x) => x.listingId),
    );
    for (const x of rows) {
      const c = covers.get(x.listingId);
      if (c) {
        x.photo = c.thumb;
        x.photoCount = c.count;
      }
    }
  }
  if (!map && rows.length) {
    const known = await renovationSummaries(
      db,
      rows.map((x) => x.listingId),
    );
    for (const x of rows) x.renovations = known.get(x.listingId) ?? [];
    const due = await maintenanceSummaries(
      db,
      rows.map((x) => x.listingId),
    );
    for (const x of rows)
      if (x.maintenanceDue) x.maintenanceDue = due.get(x.listingId) ?? [];
  }
  return {
    total,
    unknown: possible - certain,
    ads: Number(
      (f.includeUnknown ? counts?.n_ads_possible : counts?.n_ads_certain) ?? 0,
    ),
    rows,
    mapped: map
      ? rows.filter((x) => x.lat !== null && x.lon !== null).length
      : 0,
    page,
    pages: Math.max(1, Math.min(MAX_PAGE, Math.ceil(total / PAGE_SIZE))),
  };
}

// Completed, non-partial work known for each listing (the same evidence and
// relevance as the renovation filters), newest first, for the result list.
export type KnownWork = {
  component: string;
  year: number | null;
  verified: boolean;
};
export async function renovationSummaries(
  db: Queryable,
  listingIds: number[],
): Promise<Map<number, KnownWork[]>> {
  const r = await db.query<{
    listing_id: number;
    component: string;
    action: string;
    work_year: number | null;
    verified: boolean;
  }>(
    `SELECT DISTINCT x.listing_id, r.component, r.action, r.work_year, r.verified
     FROM (SELECT l.listing_id, l.property_key,
             CASE WHEN l.match_status IN ('auto_accepted', 'accepted') THEN l.fastnum END AS fastnum,
             CASE WHEN l.match_status IN ('auto_accepted', 'accepted') THEN l.heinum END AS heinum
           FROM core.listings l WHERE l.listing_id = ANY($1::bigint[])) x0
     CROSS JOIN LATERAL (SELECT x0.*, (SELECT building_id FROM core.property_units WHERE fastnum = x0.fastnum) AS building_id) x
     JOIN analytics.renovation_evidence r ON (r.fastnum = x.fastnum OR r.property_key = x.property_key
       OR (r.scope = 'building' AND (r.heinum = x.heinum OR r.building_id = x.building_id)))
     WHERE r.stage = 'completed' AND r.extent <> 'partial' AND r.action <> 'painting'
     ORDER BY x.listing_id, r.work_year DESC NULLS LAST`,
    [listingIds],
  );
  const out = new Map<number, KnownWork[]>();
  for (const x of r.rows) {
    const list = out.get(x.listing_id) ?? [];
    // One entry per component: the newest year (rows come newest first).
    if (!list.some((w) => w.component === x.component) && list.length < 8)
      list.push({
        component: x.component,
        year: x.work_year,
        verified: x.verified,
      });
    out.set(x.listing_id, list);
  }
  return out;
}

// Choices for the form: municipalities seen in collected listings in scope.
export async function searchOptions(
  db: Queryable,
  opts: { scope?: string } = {},
) {
  const ranges = scopeRanges(opts.scope ?? postcodeScope().spec);
  const r = await db.query<{ municipality: string }>(
    `SELECT DISTINCT municipality FROM core.listings
     WHERE NOT fixture AND municipality IS NOT NULL AND ${SCOPE_SQL}
     ORDER BY municipality`,
    [ranges?.lo ?? null, ranges?.hi ?? null],
  );
  return { municipalities: r.rows.map((x) => x.municipality) };
}

// First and latest observation inside the scope; null before any collection.
export async function listingWindow(
  db: Queryable,
  opts: { scope?: string } = {},
): Promise<{ startedAt: string; lastSeenAt: string } | null> {
  const ranges = scopeRanges(opts.scope ?? postcodeScope().spec);
  const r = await db.query<{ started: string | null; last: string | null }>(
    `SELECT min(first_seen_at) AS started, max(last_seen_at) AS last FROM core.listings
     WHERE NOT fixture AND ${SCOPE_SQL}`,
    [ranges?.lo ?? null, ranges?.hi ?? null],
  );
  const w = r.rows[0];
  return w?.started && w.last
    ? { startedAt: w.started, lastSeenAt: w.last }
    : null;
}

// "Distance from a location" (§15): a typed address (or street) resolved to a
// point from Staðfangaskrá. A street without a number gives the middle of
// its staðföng. Ambiguous names (same street in several postcodes) ask for a
// postcode instead of guessing.
export const PLACE_RADII = [250, 500, 1000, 2000, 5000];
export async function resolvePlace(
  db: Queryable,
  text: string,
): Promise<
  { ok: true; center: LngLat; label: string } | { ok: false; error: string }
> {
  const p = parseAddress(text.slice(0, 80));
  if (!p) return { ok: false, error: "Heimilisfangið skildist ekki." };
  const r = await db.query<{
    postcode: string;
    x: number;
    y: number;
    label: string;
  }>(
    `SELECT a.postcode, ST_X(ST_Centroid(ST_Collect(a.geom))) AS x, ST_Y(ST_Centroid(ST_Collect(a.geom))) AS y,
       min(a.street) || CASE WHEN $3::boolean THEN ' ' || min(concat(a.house_number, a.house_letter)) ELSE '' END AS label
     FROM core.addresses a
     WHERE a.geom IS NOT NULL AND a.removed_batch_id IS NULL
       AND ($2::text IS NULL OR a.postcode = $2)
       AND (CASE WHEN $3::boolean THEN a.normalized_key = $1 ELSE lower(a.street) = $1 END)
     GROUP BY a.postcode ORDER BY a.postcode LIMIT 5`,
    [p.number === null ? p.streetKey : p.key, p.postcode, p.number !== null],
  );
  if (!r.rows.length)
    return {
      ok: false,
      error: `„${text.slice(0, 40)}“ fannst ekki í Staðfangaskrá.`,
    };
  if (r.rows.length > 1)
    return {
      ok: false,
      error: `„${text.slice(0, 40)}“ er til í fleiri en einu póstnúmeri (${r.rows.map((x) => x.postcode).join(", ")}); bættu póstnúmeri við, t.d. „${p.street}${p.number ? ` ${p.number}` : ""}, ${r.rows[0].postcode}“.`,
    };
  const x = r.rows[0];
  return {
    ok: true,
    center: [Number(x.x), Number(x.y)],
    label: `${x.label}, ${x.postcode}`,
  };
}

// `inYears` until the part reaches its typical life: 0 or less = now.
export type DuePart = {
  group: RenovationGroup;
  since: number;
  life: number;
  inYears: number;
};
export const DUE_SOON_YEARS = 5;

// Major parts of each listing whose age reaches the typical service life
// within DUE_SOON_YEARS (the same rule as the maintenance filter), in
// MAINTENANCE_PARTS order.
export async function maintenanceSummaries(
  db: Queryable,
  listingIds: number[],
): Promise<Map<number, DuePart[]>> {
  const r = await db.query<{
    listing_id: number;
    g: RenovationGroup;
    last: number;
    life: number;
  }>(
    `SELECT x.listing_id, a.g, a.last, a.life FROM ${SEARCH_FROM}
     CROSS JOIN LATERAL (${partAges("$2")}) a
     WHERE x.listing_id = ANY($1::bigint[]) AND x.built_year IS NOT NULL
       AND extract(year FROM now())::int + $3::int - a.last >= a.life`,
    [listingIds, JSON.stringify(maintenanceParts()), DUE_SOON_YEARS],
  );
  const order = MAINTENANCE_PARTS.map(([g]) => g);
  const out = new Map<number, DuePart[]>();
  for (const x of r.rows)
    out.set(x.listing_id, [
      ...(out.get(x.listing_id) ?? []),
      {
        group: x.g,
        since: Number(x.last),
        life: Number(x.life),
        inYears: Number(x.last) + Number(x.life) - new Date().getUTCFullYear(),
      },
    ]);
  for (const list of out.values())
    list.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  return out;
}

// Why an advertisement "requires further investigation" (the same rule as
// the filter), in Icelandic, for the result list.
export function investigationReasons(r: SearchRow): string[] {
  const out: string[] = [];
  if (
    r.areaM2 &&
    r.registryArea &&
    Math.abs(r.areaM2 - r.registryArea) >=
      (AREA_MISMATCH_PCT / 100) * r.registryArea
  )
    out.push(
      `stærð í auglýsingu ${Math.round(r.areaM2)} m², í fasteignaskrá ${Math.round(r.registryArea)} m²`,
    );
  if (
    r.askVsEstimatePct !== null &&
    Math.abs(r.askVsEstimatePct) >= ESTIMATE_GAP_PCT
  )
    out.push(
      `ásett verð ${Math.round(Math.abs(r.askVsEstimatePct))} % ${r.askVsEstimatePct > 0 ? "yfir" : "undir"} áætluðu verði`,
    );
  return out;
}
