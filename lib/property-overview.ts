// The overview of one property page (/eign/[fastnum], MASTER_PROMPT §19
// "Yfirlit"): the comparable-sales estimate with its comparables, the
// area's price index since the last sale, the estimated maintenance need,
// the property's point, the latest advertisement (signed-in users only) and
// where each fact comes from and how fresh it is.
//
// The estimate runs on the file snapshot like /verdmat, so it works without a
// database; everything else from the database is optional (D13).
import { shiftMonths, type Estimate, type TimeIndex } from "./analytics";
import { databaseConfigured, getPool, type Queryable } from "./db/pool";
import { timeIndexFor } from "./index-series";
import {
  MAINTENANCE_PARTS,
  maintenanceParts,
  partAges,
} from "./maintenance-filters";
import type { HistoryEntry } from "./history";
import type { PropertyRecord } from "./properties";
import { RENOVATION_GROUPS, type RenovationGroup } from "./renovation-filters";
import { getSnapshot } from "./server";
import { assessmentFor } from "./valuation/assessment-db";
import { isEnsemble, type Blended } from "./valuation/blend";
import { unitFromSales, valueUnit } from "./valuation/estimate";
import { currentModel } from "./valuation/model-store";

// --- Estimate --------------------------------------------------------------

export type UnitEstimate =
  | { result: Extract<Blended, { available: true }>; reason: null }
  | { result: null; reason: string };

// Why the register facts cannot be valued, or null when they can.
export function unitSubjectProblem(
  unit: Pick<
    PropertyRecord,
    "postcode" | "type" | "area" | "rooms" | "built" | "bundle"
  >,
  currentYear: number,
): string | null {
  if (unit.type !== "apartment" && unit.type !== "house")
    return "Verðmat er aðeins reiknað fyrir íbúðir og sérbýli.";
  if (!/^\d{3}$/u.test(unit.postcode)) return "Póstnúmer vantar.";
  if (unit.bundle)
    return "Stærðin er óþekkt: síðasti kaupsamningur náði yfir fleiri eignir og skráir stærð þeirra allra.";
  if (!(unit.area >= 10 && unit.area <= 1000))
    return "Skráð stærð er utan þess sem verðmatið ræður við.";
  if (!Number.isInteger(unit.rooms) || unit.rooms! < 1 || unit.rooms! > 20)
    return "Herbergjafjölda vantar í kaupskrá.";
  if (
    !Number.isInteger(unit.built) ||
    unit.built! < 1000 ||
    unit.built! > currentYear
  )
    return "Byggingarár vantar í kaupskrá.";
  return null;
}

// The same estimate /verdmat?property= shows: register facts from the
// property index, default lookback, index time adjustment when available,
// blended with the trained trees when there is a model (D36).
export async function estimateForUnit(
  unit: PropertyRecord,
  asOf: string,
  // Comparables a user left out of their own estimate (D40).
  exclude?: Set<string>,
): Promise<UnitEstimate> {
  const problem = unitSubjectProblem(unit, Number(asOf.slice(0, 4)));
  if (problem) return { result: null, reason: problem };
  try {
    const type = unit.type as "apartment" | "house";
    const [{ rows }, timeIndex, model, assessed] = await Promise.all([
      getSnapshot(),
      timeIndexFor(type),
      currentModel(),
      assessmentFor(unit.propertyId, asOf),
    ]);
    const facts = unitFromSales(rows, unit.propertyId);
    const subject = {
      propertyId: unit.propertyId,
      postcode: unit.postcode,
      type,
      area: unit.area,
      rooms: unit.rooms!,
      built: unit.built!,
      ...assessed,
      floor: facts.floor,
    };
    const e = valueUnit(rows, subject, asOf, {
      model,
      timeIndex,
      point: model ? facts.point : null,
      exclude,
    });
    return e.available
      ? { result: e, reason: null }
      : { result: null, reason: "Of fáar sambærilegar sölur." };
  } catch {
    return { result: null, reason: "Söluskráin er ekki tiltæk." };
  }
}

// The estimate the overview shows (the D26 rule): the latest stored daily
// estimate when it is at most FRESH_DAYS old, so the page agrees with its
// Verðmatssaga, Mínar eignir and the comparison page; otherwise the estimate
// computed for the page. The daily job adds a row only when the estimate
// moves 0,5 % or every four weeks, so an older row is still current.
export const FRESH_DAYS = 35;
export type Headline = {
  central: number;
  low: number;
  high: number;
  ppm: number | null;
  count: number;
  confidence: "low" | "moderate" | null;
  on: string;
  stored: boolean;
  timeAdjusted: boolean;
  // Comparables blended with the trained trees (D36), and the two parts
  // (D38).
  blended: boolean;
  parts: { comparables: number; trees: number } | null;
};
export function headlineEstimate(
  stored: {
    on: string;
    model: string;
    available: boolean;
    central: number | null;
    low: number | null;
    high: number | null;
    ppm: number | null;
    comparables: number;
    confidence: "low" | "moderate" | null;
    parts?: { comparables: number; trees: number } | null;
  }[],
  live: UnitEstimate | null,
  asOf: string,
): Headline | null {
  const s = stored.at(-1);
  if (
    s?.available &&
    s.central !== null &&
    (Date.parse(asOf) - Date.parse(s.on)) / 86_400_000 <= FRESH_DAYS
  )
    return {
      central: s.central,
      low: s.low!,
      high: s.high!,
      ppm: s.ppm,
      count: s.comparables,
      confidence: s.confidence,
      on: s.on,
      stored: true,
      timeAdjusted: s.model !== "comparables-v1",
      blended: isEnsemble(s.model),
      parts: isEnsemble(s.model) ? (s.parts ?? null) : null,
    };
  const e = live?.result;
  return e
    ? {
        central: e.central,
        low: e.low,
        high: e.high,
        ppm: e.ppm,
        count: e.count,
        confidence: e.confidence as "low" | "moderate",
        on: asOf,
        stored: false,
        timeAdjusted: e.timeAdjusted,
        blended: e.blend !== null,
        parts: e.blend
          ? {
              comparables: e.blend.comparables.central,
              trees: e.blend.trees.central,
            }
          : null,
      }
    : null;
}

// The most influential comparables, for the "Sambærilegar eignir" table.
export function topComparables(
  e: Extract<Estimate, { available: true }>,
  n = 8,
) {
  return e.comparables.slice(0, n).map((c) => ({
    id: c.sale.id,
    propertyId: c.sale.propertyId || null,
    address: c.sale.address,
    postcode: c.sale.postcode,
    date: c.sale.date,
    price: c.sale.price,
    area: c.sale.area,
    rooms: c.sale.rooms,
    built: c.sale.built,
    // Price per m² in the valuation's money (time-adjusted when the index is).
    ppm: c.sale.ppm * c.factor,
    weight: c.weight,
    coordinates: c.sale.coordinates,
  }));
}

// --- Price development since the last sale ---------------------------------

// Change of the Hagstofa house price index (D9) from a contract's month to
// the latest month published by `asOf` (the months timeFactor uses), in
// percent; null without the index or either month.
export function indexChangeSince(
  index: TimeIndex | undefined,
  from: string,
  asOf: string,
): { pct: number; from: string; to: string } | null {
  if (!index) return null;
  const known = shiftMonths(asOf.slice(0, 7) + "-01", -2).slice(0, 7);
  let to: string | undefined;
  for (
    let m = known, i = 0;
    i < 6 && to === undefined;
    i++, m = shiftMonths(m + "-01", -1).slice(0, 7)
  )
    if (index.has(m)) to = m;
  const month = from.slice(0, 7);
  const base = index.get(month);
  if (!to || !base || month > to) return null;
  return { pct: (index.get(to)! / base - 1) * 100, from: month, to };
}

export async function areaIndexChange(
  type: PropertyRecord["type"],
  from: string,
  asOf: string,
) {
  if (type !== "apartment" && type !== "house") return null;
  return indexChangeSince(await timeIndexFor(type), from, asOf);
}

// The property's own registered sales against the area's house price index
// (§19 "Price development"): the index path started at the property's first
// sale whose month has an index value, so later sales and today's estimate
// can be read against "had it followed the market". Only contracts whose
// price is this unit's alone (one property, suitable for statistics).
export type PriceDevelopment = {
  anchor: { date: string; price: number };
  // Index-implied value per month, from the anchor's month to the latest
  // month published by asOf.
  line: { month: string; value: number }[];
  sales: {
    id: string;
    date: string;
    price: number;
    area: number;
    // Index-implied value in the sale's month (null before the anchor or
    // without an index value).
    implied: number | null;
  }[];
  to: string;
  // The registered floor area differs between the plotted sales.
  areaChanged: boolean;
};
export function priceDevelopment(
  sales: Pick<
    HistoryEntry,
    "id" | "date" | "price" | "area" | "bundle" | "unsuitable"
  >[],
  index: TimeIndex | undefined,
  asOf: string,
): PriceDevelopment | null {
  if (!index) return null;
  const known = shiftMonths(asOf.slice(0, 7) + "-01", -2).slice(0, 7);
  let to: string | undefined;
  for (
    let m = known, i = 0;
    i < 6 && to === undefined;
    i++, m = shiftMonths(m + "-01", -1).slice(0, 7)
  )
    if (index.has(m)) to = m;
  if (!to) return null;
  const plotted = sales
    .filter((x) => x.price > 0 && x.bundle === 0 && !x.unsuitable)
    .sort((a, b) => a.date.localeCompare(b.date));
  const anchor = plotted.find(
    (x) => x.date.slice(0, 7) <= to && index.has(x.date.slice(0, 7)),
  );
  if (!anchor) return null;
  const base = index.get(anchor.date.slice(0, 7))!;
  const implied = (month: string) => {
    const v = index.get(month);
    return v && month >= anchor.date.slice(0, 7) && month <= to
      ? (anchor.price * v) / base
      : null;
  };
  const line: PriceDevelopment["line"] = [];
  for (
    let m = anchor.date.slice(0, 7);
    m <= to;
    m = shiftMonths(m + "-01", 1).slice(0, 7)
  ) {
    const value = implied(m);
    if (value !== null) line.push({ month: m, value });
  }
  const area = anchor.area;
  return {
    anchor: { date: anchor.date, price: anchor.price },
    line,
    sales: plotted.map((x) => ({
      id: x.id,
      date: x.date,
      price: x.price,
      area: x.area,
      implied: implied(x.date.slice(0, 7)),
    })),
    to,
    areaChanged: plotted.some(
      (x) => Math.abs(x.area - area) > Math.max(2, area * 0.05),
    ),
  };
}

// --- Maintenance need ------------------------------------------------------

export type PartOutlook = {
  group: RenovationGroup;
  label: string;
  // Construction year, or the year of the latest trusted replacement.
  since: number;
  renewed: boolean;
  life: number;
  due: number;
  status: "due" | "soon" | "decade" | "later";
};

// Parts in MAINTENANCE_PARTS order with the year each reaches its typical
// service life (the rule of the /auglysingar maintenance filter, D30).
export function partOutlook(
  rows: { g: string; last: number; life: number }[],
  built: number,
  year: number,
): PartOutlook[] {
  const order = MAINTENANCE_PARTS.map(([g]) => g);
  return rows
    .filter((r): r is typeof r & { g: RenovationGroup } =>
      order.includes(r.g as RenovationGroup),
    )
    .map((r) => {
      const since = Number(r.last),
        life = Number(r.life),
        due = since + life;
      return {
        group: r.g,
        label: RENOVATION_GROUPS[r.g].short,
        since,
        renewed: since > built,
        life,
        due,
        status:
          due <= year
            ? ("due" as const)
            : due <= year + 5
              ? ("soon" as const)
              : due <= year + 10
                ? ("decade" as const)
                : ("later" as const),
      };
    })
    .sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
}

// The /auglysingar levels (D30): "mikil" with three or more parts within five
// years, "lítil" with none within ten, otherwise in between.
export function maintenanceLevel(parts: PartOutlook[]) {
  const five = parts.filter(
    (p) => p.status === "due" || p.status === "soon",
  ).length;
  const ten = five + parts.filter((p) => p.status === "decade").length;
  return five >= 3 ? "mikil" : ten === 0 ? "litil" : "nokkur";
}

// --- Database facts --------------------------------------------------------

export type OverviewAd = {
  listingId: number;
  status: string;
  price: number | null;
  ppm: number | null;
  area: number | null;
  rooms: number | null;
  bedrooms: number | null;
  daysOnMarket: number | null;
  daysKnown: boolean;
  reductions: number;
  reducedBy: number;
  firstSeen: string;
  lastSeen: string;
  agency: string | null;
  image: string | null;
  photos: number;
  features: string[];
  bathrooms: number | null;
  brunabotamat: number | null;
  // The advertisement states this property's fastanúmer (exact match, D31).
  exact: boolean;
};

export type OverviewData = {
  point: { lon: number; lat: number } | null;
  floorCode: string | null;
  builtYear: number | null;
  parts: PartOutlook[] | null;
  // Latest matched advertisement, active first; only for signed-in users.
  ad: OverviewAd | null;
  freshness: {
    kaupskraChecked: string | null;
    kaupskraChanged: string | null;
    stadfangChecked: string | null;
    listingsSeen: string | null;
  };
};

export async function overviewData(
  fastnum: string,
  { ads }: { ads: boolean },
  pool?: Queryable,
): Promise<OverviewData | null> {
  if ((!pool && !databaseConfigured()) || !/^\d{7}$/u.test(fastnum))
    return null;
  try {
    const db = pool ?? getPool();
    const year = new Date().getUTCFullYear();
    const [unit, parts, ad, fresh] = await Promise.all([
      db.query<{
        floor_code: string | null;
        built_year: number | null;
        lon: number | null;
        lat: number | null;
      }>(
        `SELECT u.floor_code, coalesce(u.built_year, b.built_year) AS built_year,
           ST_X(a.geom) AS lon, ST_Y(a.geom) AS lat
         FROM core.property_units u
         LEFT JOIN core.addresses a ON a.heinum = u.heinum
         LEFT JOIN core.buildings b ON b.building_id = u.building_id
         WHERE u.fastnum = $1`,
        [fastnum],
      ),
      db.query<{ g: string; last: number; life: number }>(
        `SELECT a.g, a.last, a.life FROM (
           SELECT u.fastnum, u.heinum, u.building_id, NULL::text AS property_key,
             coalesce(u.built_year, b.built_year) AS built_year
           FROM core.property_units u LEFT JOIN core.buildings b ON b.building_id = u.building_id
           WHERE u.fastnum = $1) x
         CROSS JOIN LATERAL (${partAges("$2")}) a
         WHERE x.built_year IS NOT NULL`,
        [fastnum, JSON.stringify(maintenanceParts())],
      ),
      ads
        ? db.query(
            `SELECT f.listing_id, f.status, f.current_price::float8 AS price, f.price_per_m2::float8 AS ppm,
               f.area_m2::float8 AS area, f.rooms, f.bedrooms, f.days_on_market, f.days_known,
               f.reductions, f.reduced_by::float8 AS reduced_by, f.first_seen_at, f.last_seen_at,
               coalesce(d.agency, f.agency) AS agency,
               coalesce(d.images[1], l.image_url) AS image, coalesce(cardinality(d.images), 0) AS photos,
               coalesce(d.features, '{}') || ARRAY(SELECT x FROM unnest(d.described_features) x
                 WHERE NOT x = ANY(coalesce(d.features, '{}'))) AS features, d.bathrooms::float8 AS bathrooms,
               d.brunabotamat::float8 AS brunabotamat, coalesce(l.source_fastnum = f.fastnum, false) AS exact
             FROM analytics.listing_facts f
             JOIN core.listings l ON l.listing_id = f.listing_id AND NOT l.fixture
             LEFT JOIN core.listing_details d ON d.listing_id = f.listing_id AND d.content_hash IS NOT NULL
             WHERE f.fastnum = $1
             ORDER BY (f.status IN ('active', 'reserved')) DESC, f.last_seen_at DESC LIMIT 1`,
            [fastnum],
          )
        : null,
      db.query<{
        kaupskra_checked: string | null;
        kaupskra_changed: string | null;
        stadfang_checked: string | null;
        listings_seen: string | null;
      }>(
        `SELECT
           (SELECT max(finished_at) FROM ops.job_runs WHERE source_code = 'hms_kaupskra'
              AND status IN ('succeeded', 'skipped') AND NOT dry_run) AS kaupskra_checked,
           (SELECT max(retrieved_at) FROM ops.import_batches WHERE source_code = 'hms_kaupskra'
              AND status = 'loaded') AS kaupskra_changed,
           (SELECT max(finished_at) FROM ops.job_runs WHERE source_code = 'hms_stadfangaskra'
              AND status IN ('succeeded', 'skipped') AND NOT dry_run) AS stadfang_checked,
           (SELECT max(last_seen_at) FROM core.listings WHERE NOT fixture) AS listings_seen`,
      ),
    ]);
    const u = unit.rows[0];
    const a = ad?.rows[0];
    const f = fresh.rows[0];
    return {
      point:
        u && u.lon !== null && u.lat !== null
          ? { lon: Number(u.lon), lat: Number(u.lat) }
          : null,
      floorCode: u?.floor_code ?? null,
      builtYear: u?.built_year ?? null,
      parts:
        u?.built_year && parts.rows.length
          ? partOutlook(parts.rows, u.built_year, year)
          : null,
      ad: a
        ? {
            listingId: Number(a.listing_id),
            status: a.status,
            price: a.price,
            ppm: a.ppm,
            area: a.area,
            rooms: a.rooms,
            bedrooms: a.bedrooms,
            daysOnMarket: a.days_on_market,
            daysKnown: Boolean(a.days_known),
            reductions: Number(a.reductions ?? 0),
            reducedBy: Number(a.reduced_by ?? 0),
            firstSeen: new Date(a.first_seen_at).toISOString(),
            lastSeen: new Date(a.last_seen_at).toISOString(),
            agency: a.agency,
            image: a.image,
            photos: Number(a.photos),
            features: a.features,
            bathrooms: a.bathrooms,
            brunabotamat: a.brunabotamat,
            exact: a.exact,
          }
        : null,
      freshness: {
        kaupskraChecked: iso(f?.kaupskra_checked),
        kaupskraChanged: iso(f?.kaupskra_changed),
        stadfangChecked: iso(f?.stadfang_checked),
        listingsSeen: iso(f?.listings_seen),
      },
    };
  } catch {
    return null;
  }
}

const iso = (v: string | Date | null | undefined) =>
  v ? new Date(v).toISOString() : null;
