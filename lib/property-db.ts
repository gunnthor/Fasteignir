// Database-backed facts for one property page (/eign/[fastnum]): its
// advertisements with price and status history, renovation evidence and
// assessment history. Null when no database is configured or it fails, so
// the file-based page keeps working without it.
import { databaseConfigured, getPool } from "./db/pool";
import { priceSummary } from "./etl/listings/plan";

export type ListingHistory = {
  listingId: number;
  source: string;
  url: string | null;
  status: string;
  firstSeen: string;
  lastSeen: string;
  removedAt: string | null;
  soldPrice: number | null;
  soldDate: string | null;
  areaM2: number | null;
  agency: string | null;
  prices: { at: string; price: number | null }[];
  events: {
    at: string;
    event: string;
    detail: Record<string, unknown> | null;
  }[];
  summary: ReturnType<typeof priceSummary>;
};
export type RenovationRow = {
  id: number;
  component: string;
  action: string;
  scope: string;
  stage: string;
  extent: string;
  yearFrom: number | null;
  yearTo: number | null;
  estimated: boolean;
  confidence: string;
  sourceKind: string;
  verification: string;
  publishedAt: string | null;
  // Website entries (0017): who added it, what it came from, review notes.
  submittedBy: number | null;
  sourceLabel: string | null;
  reviewNote: string | null;
};
export type PropertyRecord = {
  // False until a listings source has loaded anything on this installation.
  listingsCollected: boolean;
  listings: ListingHistory[];
  renovations: RenovationRow[];
  assessments: {
    kind: string;
    value: number;
    from: string;
    to: string | null;
  }[];
  // analytics.property_valuations (0013): estimate history, oldest first.
  valuations: {
    on: string;
    model: string;
    available: boolean;
    central: number | null;
    low: number | null;
    high: number | null;
    ppm: number | null;
    comparables: number;
    confidence: "low" | "moderate" | null;
    reason: string | null;
    // The two parts of a combined estimate (D36, shown since D38).
    parts: { comparables: number; trees: number } | null;
  }[];
  // The unit in the Reykjavík register (D44), null outside Reykjavík or
  // before the register is loaded. Where Kaupskrá has no fasteignamat for
  // the unit (a home never sold since 2006), `assessments` holds the
  // register's and `assessmentSource` says so.
  register: {
    areaM2: number | null;
    rooms: number | null;
    registerRooms: number | null;
    builtYear: number | null;
    uses: string[];
    assessmentYear: number | null;
    loadedAt: string;
  } | null;
  assessmentSource: "kaupskra" | "register";
};

export async function propertyRecord(
  fastnum: string,
): Promise<PropertyRecord | null> {
  if (!databaseConfigured() || !/^\d{7}$/u.test(fastnum)) return null;
  try {
    const db = getPool();
    const [
      listings,
      prices,
      events,
      renovations,
      assessments,
      collected,
      valuations,
      register,
    ] = await Promise.all([
      db.query(
        `SELECT l.listing_id, s.name AS source, l.url, l.status, l.first_seen_at, l.last_seen_at, l.removed_at, l.sold_price,
           l.sold_date::text, l.area_m2, l.agency
         FROM core.listings l JOIN ops.data_sources s USING (source_code)
         WHERE l.fastnum = $1 AND NOT l.fixture AND l.match_status IN ('auto_accepted', 'accepted')
         ORDER BY l.first_seen_at DESC LIMIT 20`,
        [fastnum],
      ),
      db.query(
        `SELECT h.listing_id, h.observed_at, h.price FROM core.listing_price_history h JOIN core.listings l USING (listing_id)
         WHERE l.fastnum = $1 AND NOT l.fixture ORDER BY h.observed_at`,
        [fastnum],
      ),
      db.query(
        `SELECT h.listing_id, h.at, h.event, h.detail FROM core.listing_status_history h JOIN core.listings l USING (listing_id)
         WHERE l.fastnum = $1 AND NOT l.fixture AND h.event NOT IN ('unavailable', 'seen_again', 'details_changed') ORDER BY h.at, h.event_id`,
        [fastnum],
      ),
      db.query(
        `SELECT r.renovation_id, r.component, r.action, r.scope, r.stage, r.extent, r.year_from, r.year_to, r.estimated,
           r.confidence, r.source_kind, r.verification_status, r.published_at, r.submitted_by, r.source_label, r.review_note
         FROM core.renovation_events r
         LEFT JOIN core.listings l ON l.listing_id = r.listing_id
           AND l.match_status IN ('auto_accepted', 'accepted') AND NOT l.fixture
         LEFT JOIN core.property_units u ON u.fastnum = $1
         WHERE r.verification_status <> 'rejected'
           AND (r.fastnum = $1 OR l.fastnum = $1
                OR (r.scope = 'building' AND (r.building_id = u.building_id OR l.heinum = u.heinum)))
         ORDER BY coalesce(r.year_to, r.year_from) DESC NULLS LAST, r.renovation_id DESC
         LIMIT 200`,
        [fastnum],
      ),
      db.query(
        `SELECT a.kind, a.value_isk, b.retrieved_at AS from_at, e.retrieved_at AS to_at
         FROM core.property_assessments a JOIN ops.import_batches b ON b.batch_id = a.first_batch_id
         LEFT JOIN ops.import_batches e ON e.batch_id = a.ended_batch_id
         WHERE a.fastnum = $1 ORDER BY a.kind, b.retrieved_at`,
        [fastnum],
      ),
      db.query(
        "SELECT EXISTS (SELECT 1 FROM core.listings WHERE NOT fixture) AS any",
      ),
      db.query(
        `SELECT valued_on::text AS on, model, available, central::float8 AS central, low::float8 AS low,
             high::float8 AS high, ppm::float8 AS ppm, comparables, confidence, reason,
             CASE WHEN inputs ? 'trees' THEN jsonb_build_object('comparables', inputs->'comparables',
               'trees', inputs->'trees') END AS parts
           FROM analytics.property_valuations WHERE fastnum = $1 ORDER BY valued_on, model LIMIT 500`,
        [fastnum],
      ),
      // Before migration 0026 the table is missing: no register facts.
      db
        .query(
          `SELECT r.area_m2::float8 AS area_m2, r.rooms, r.register_rooms, r.built_year, r.uses, r.assessment_year,
           r.fasteignamat_isk::float8 AS fasteignamat, r.brunabotamat_isk::float8 AS brunabotamat, b.retrieved_at AS loaded_at
         FROM core.register_units r JOIN ops.import_batches b ON b.batch_id = r.updated_batch_id
         WHERE r.fastnum = $1 AND r.removed_batch_id IS NULL`,
          [fastnum],
        )
        .catch(() => ({ rows: [] as Record<string, never>[] })),
    ]);
    const reg = register.rows[0] ?? null;
    const own = assessments.rows.map((a) => ({
      kind: a.kind,
      value: a.value_isk,
      from: a.from_at,
      to: a.to_at,
    }));
    // A home Kaupskrá does not know (D44): the register's values.
    const fromRegister =
      !own.length && reg
        ? [
            ["fasteignamat", reg.fasteignamat],
            ["brunabotamat", reg.brunabotamat],
          ]
            .filter(([, v]) => Number(v) > 0)
            .map(([kind, value]) => ({
              kind: kind as string,
              value: Number(value),
              from: reg.loaded_at,
              to: null,
            }))
        : [];
    return {
      listingsCollected: Boolean(collected.rows[0]?.any),
      listings: listings.rows.map((l) => {
        const p = prices.rows
          .filter((x) => x.listing_id === l.listing_id)
          .map((x) => ({ at: x.observed_at, price: x.price }));
        return {
          listingId: l.listing_id,
          source: l.source,
          url: l.url,
          status: l.status,
          firstSeen: l.first_seen_at,
          lastSeen: l.last_seen_at,
          removedAt: l.removed_at,
          soldPrice: l.sold_price,
          soldDate: l.sold_date,
          areaM2: l.area_m2,
          agency: l.agency,
          prices: p,
          events: events.rows
            .filter((x) => x.listing_id === l.listing_id)
            .map((x) => ({ at: x.at, event: x.event, detail: x.detail })),
          summary: priceSummary(p),
        };
      }),
      renovations: renovations.rows.map((r) => ({
        id: Number(r.renovation_id),
        component: r.component,
        action: r.action,
        scope: r.scope,
        stage: r.stage,
        extent: r.extent,
        yearFrom: r.year_from,
        yearTo: r.year_to,
        estimated: r.estimated,
        confidence: r.confidence,
        sourceKind: r.source_kind,
        verification: r.verification_status,
        publishedAt: r.published_at,
        submittedBy: r.submitted_by === null ? null : Number(r.submitted_by),
        sourceLabel: r.source_label,
        reviewNote: r.review_note,
      })),
      assessments: fromRegister.length ? fromRegister : own,
      assessmentSource: fromRegister.length ? "register" : "kaupskra",
      valuations: valuations.rows,
      register: reg
        ? {
            areaM2: reg.area_m2,
            rooms: reg.rooms,
            registerRooms: reg.register_rooms,
            builtYear: reg.built_year,
            uses: reg.uses ?? [],
            assessmentYear: reg.assessment_year,
            loadedAt: reg.loaded_at,
          }
        : null,
    };
  } catch {
    return null;
  }
}

// The staðfang names of a property (nominative and dative, as registered in
// Staðfangaskrá), for archive searches. Empty without a database.
export async function addressNames(fastnum: string): Promise<string[]> {
  if (!databaseConfigured() || !/^\d{7}$/u.test(fastnum)) return [];
  try {
    const r = await getPool().query<{
      street: string;
      street_dative: string | null;
      num: string;
    }>(
      `SELECT a.street, a.street_dative, concat(a.house_number, a.house_letter) AS num
       FROM core.property_units u JOIN core.addresses a USING (heinum)
       WHERE u.fastnum = $1 AND a.house_number IS NOT NULL`,
      [fastnum],
    );
    return r.rows.flatMap((a) => [
      `${a.street} ${a.num}`,
      ...(a.street_dative ? [`${a.street_dative} ${a.num}`] : []),
    ]);
  } catch {
    return [];
  }
}
