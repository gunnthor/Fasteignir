// Estimates of advertised properties that are not matched to a registered
// unit (D43, migration 0025), run by valuations_refresh after the units.
//
// The register this project builds comes from Kaupskrá, so a unit that has
// not sold since 2006 — and every new building — is not in it, and an
// advertisement for one could not be valued. The advertisement itself states
// what the estimate needs: postcode, type, size and rooms (search), the
// construction year, fasteignamat and fastanúmer (its page), often the flat's
// number ("705": floor 7), and its point. They are valued with the same
// estimate as a registered unit (estimate.ts valueUnit). The fasteignamat on
// a page is the register's current value in nearly every case (locally 260
// of 298 matched pages; never the planned one), so it takes the register's
// current assessment year. It is not used for a building of the last five
// years: an unsold new flat's assessment is often still that of a building
// stage (locally the asking price was 1,34 times the page's fasteignamat for
// unmatched flats built in 2025 and 1,59 for 2026, against 1,13 for
// registered ones), so the forest values those without it.
import type pg from "pg";
import type { Estimate } from "../analytics";
import type { JobContext } from "../etl/runner";
import { postcodeScope } from "../etl/scope";
import type { Sale } from "../types";
import { floorFromDesignation, NEW_BUILDING_YEARS } from "./assessment";
import { MODEL_ENSEMBLE } from "./blend";
import { valueUnit, type ValuationSubject } from "./estimate";
import type { StoredModel } from "./model-store";

export type ListingRow = {
  listing_id: number;
  postcode: string | null;
  property_type: string | null;
  area_m2: string | number | null;
  rooms: string | number | null;
  built_year: number | null;
  unit_designation: string | null;
  source_fastnum: string | null;
  fasteignamat: string | number | null;
  lon: number | null;
  lat: number | null;
  // Its fastanúmer is of the series given to new units lately (below).
  new_series?: boolean | null;
};

export { NEW_BUILDING_YEARS };

// Advertisement type → estimate type: terraced and semi-detached houses are
// "Sérbýli" in Kaupskrá; "other" (land, commercial, summer houses) is not
// valued.
const TYPES: Record<string, "apartment" | "house"> = {
  apartment: "apartment",
  house: "house",
  terraced: "house",
};

// The advertised facts as an estimate subject, or the reason there is none.
// A page without a construction year whose fastanúmer is of the newest
// series is a building under construction (locally 458 of 465 pages with
// such a number and a stated year gave 2022 or later; 64 of the 68 read pages
// without a year had one): valued as built this year (`builtAssumed`).
export function listingSubject(
  l: ListingRow,
  thisYear: number,
  assessmentYear: number,
): { subject: ValuationSubject; builtAssumed: boolean } | { reason: string } {
  const type = TYPES[l.property_type ?? ""];
  const area = l.area_m2 == null ? null : Number(l.area_m2);
  const rooms = l.rooms == null ? null : Math.round(Number(l.rooms));
  if (!l.postcode || !/^\d{3}$/u.test(l.postcode))
    return { reason: "Póstnúmer vantar í auglýsingu" };
  if (!type) return { reason: "Ekki íbúðarhúsnæði" };
  if (area === null || !(area >= 10 && area <= 1000))
    return { reason: "Stærð vantar eða er óvenjuleg í auglýsingu" };
  if (!rooms || rooms < 1 || rooms > 20)
    return { reason: "Herbergjafjölda vantar í auglýsingu" };
  const builtAssumed = !l.built_year && Boolean(l.new_series);
  const built = builtAssumed ? thisYear : l.built_year;
  // New buildings are sometimes advertised with next year's completion.
  if (!built || built < 1000 || built > thisYear + 1)
    return { reason: "Byggingarár vantar í auglýsingu" };
  const fm = l.fasteignamat == null ? null : Number(l.fasteignamat);
  return {
    subject: {
      propertyId: /^\d{7}$/u.test(l.source_fastnum ?? "")
        ? l.source_fastnum!
        : undefined,
      postcode: l.postcode,
      type,
      area,
      rooms,
      built: Math.min(built, thisYear),
      // A page's value below 1 m.kr. is a placeholder (new buildings show 0).
      assessment:
        fm && fm >= 1_000_000 && built <= thisYear - NEW_BUILDING_YEARS
          ? { value: fm, year: assessmentYear }
          : null,
      floor:
        type === "apartment" ? floorFromDesignation(l.unit_designation) : null,
    },
    builtAssumed,
  };
}

// Followed advertisements in the scope without a matched unit, or matched to
// one whose latest estimate is not available (its size known only from a
// contract for several units, its rooms or year missing from the register:
// the advertisement states them). The fastanúmer is the matched unit's, else
// the stated one; the fasteignamat the page's, else the register's. The
// construction year is the advertisement's, else its page's; not that of the
// registered units at its staðfang (analytics.listing_facts), which for a new
// building on an old site is the old one's (locally the Heklureitur flats at
// Laugavegur 168 took 1943 and were valued at 0,7 of their asking price). The
// point is the accepted staðfang's, else the advertisement's own if exact.
// The newest series of fastanúmer starts at the 10th percentile of the
// numbers of registered units built in the last three years.
export async function listingTargets(db: pg.Pool, thisYear: number) {
  const r = await db.query<ListingRow>(
    `WITH recent AS (
       SELECT percentile_disc(0.1) WITHIN GROUP (ORDER BY fastnum) AS first_fastnum
       FROM core.property_units
       -- Kaupskrá's units, as when the rule was measured (D43), not the
       -- Reykjavík register's (D44), which hold unsold new units too.
       WHERE built_year >= $1 AND fastnum ~ '^[0-9]{7}$' AND attributes_source = 'kaupskra')
     SELECT l.listing_id, l.postcode, l.property_type, l.area_m2, l.rooms,
       coalesce(l.built_year, d.built_year) AS built_year, l.unit_designation,
       CASE WHEN m.matched THEN l.fastnum ELSE l.source_fastnum END AS source_fastnum,
       coalesce(d.fasteignamat, pa.value_isk) AS fasteignamat,
       coalesce(ST_X(a.geom), CASE WHEN coalesce(l.location_precision, 'exact') = 'exact' THEN ST_X(l.geom) END) AS lon,
       coalesce(ST_Y(a.geom), CASE WHEN coalesce(l.location_precision, 'exact') = 'exact' THEN ST_Y(l.geom) END) AS lat,
       coalesce(l.source_fastnum ~ '^[0-9]{7}$' AND l.source_fastnum >= recent.first_fastnum, false) AS new_series
     FROM core.listings l
     CROSS JOIN recent
     CROSS JOIN LATERAL (SELECT l.fastnum IS NOT NULL AND l.match_status IN ('auto_accepted', 'accepted') AS matched) m
     LEFT JOIN core.listing_details d USING (listing_id)
     LEFT JOIN core.addresses a
       ON a.heinum = l.heinum AND l.match_status IN ('auto_accepted', 'accepted')
     LEFT JOIN core.property_assessments pa
       ON m.matched AND pa.fastnum = l.fastnum AND pa.kind = 'fasteignamat' AND pa.ended_batch_id IS NULL
     WHERE NOT l.fixture AND l.status IN ('active', 'reserved', 'unavailable')
       AND NOT (m.matched AND coalesce((
         SELECT p.available FROM analytics.property_valuations p
         WHERE p.fastnum = l.fastnum ORDER BY p.valued_on DESC, p.model DESC LIMIT 1), false))
     ORDER BY l.listing_id`,
    [thisYear - 2],
  );
  const scope = postcodeScope();
  return r.rows.filter((l) => l.postcode && scope.has(l.postcode));
}

const round = (v: number) => Math.round(v);

export async function refreshListingValuations(
  ctx: Pick<JobContext, "db" | "runId" | "dryRun" | "throwIfAborted">,
  {
    today,
    sales,
    index,
    model,
    assessmentYear,
  }: {
    today: string;
    sales: Sale[];
    index: {
      apartment?: Parameters<typeof valueUnit>[3]["timeIndex"];
      house?: Parameters<typeof valueUnit>[3]["timeIndex"];
    };
    model: StoredModel | null;
    assessmentYear: number;
  },
) {
  const thisYear = Number(today.slice(0, 4));
  const listings = await listingTargets(ctx.db, thisYear);
  const counts = { listings: listings.length, available: 0, assessed: 0 };
  const rows: unknown[][] = [];
  for (const l of listings) {
    ctx.throwIfAborted();
    const s = listingSubject(l, thisYear, assessmentYear);
    let e: (Estimate & { blend?: unknown }) | null = null;
    let inputs: Record<string, unknown>;
    let model_ = "comparables-v1";
    if ("reason" in s) inputs = { postcode: l.postcode, type: l.property_type };
    else {
      const timeIndex = index[s.subject.type];
      const v = valueUnit(sales, s.subject, today, {
        model,
        timeIndex,
        point:
          l.lon != null && l.lat != null
            ? { lon: Number(l.lon), lat: Number(l.lat) }
            : null,
      });
      e = v;
      model_ = v.blend
        ? MODEL_ENSEMBLE
        : timeIndex
          ? "comparables-v1-index"
          : "comparables-v1";
      const { assessment, floor, propertyId, ...facts } = s.subject;
      inputs = {
        ...facts,
        ...(s.builtAssumed ? { built_assumed: true } : {}),
        fastnum: propertyId ?? null,
        assessment: assessment?.value ?? null,
        assessment_year: assessment?.year ?? null,
        floor: floor ?? null,
        ...(v.blend
          ? {
              assessed: v.blend.assessed,
              weight: v.blend.weight,
              model_id: v.blend.modelId,
              comparables: round(v.blend.comparables.central),
              trees: round(v.blend.trees.central),
            }
          : {}),
      };
      if (v.blend?.assessed) counts.assessed++;
    }
    const ok = e?.available ? e : null;
    if (ok) counts.available++;
    rows.push([
      l.listing_id,
      today,
      model_,
      Boolean(ok),
      ok ? round(ok.central) : null,
      ok ? round(ok.low) : null,
      ok ? round(ok.high) : null,
      ok ? round(ok.ppm) : null,
      e?.count ?? 0,
      e ? Math.round(e.effective * 100) / 100 : null,
      ok ? ok.confidence : null,
      JSON.stringify(inputs),
      "reason" in s ? s.reason : ok ? null : "Of fáar sambærilegar sölur",
      ctx.runId || null,
    ]);
  }
  if (ctx.dryRun) return counts;
  const client = await ctx.db.connect();
  try {
    await client.query("BEGIN");
    // Advertisements matched to a unit since, or no longer followed.
    await client.query(
      "DELETE FROM analytics.listing_valuations WHERE NOT (listing_id = ANY($1::bigint[]))",
      [listings.map((l) => l.listing_id)],
    );
    for (let i = 0; i < rows.length; i += 1000) {
      const chunk = rows.slice(i, i + 1000);
      const col = (k: number) => chunk.map((r) => r[k]);
      await client.query(
        `INSERT INTO analytics.listing_valuations (listing_id, valued_on, model, available, central, low, high, ppm,
           comparables, effective, confidence, inputs, reason, run_id)
         SELECT * FROM unnest($1::bigint[], $2::date[], $3::text[], $4::boolean[], $5::bigint[], $6::bigint[],
           $7::bigint[], $8::bigint[], $9::int[], $10::numeric[], $11::text[], $12::jsonb[], $13::text[], $14::bigint[])
         ON CONFLICT (listing_id) DO UPDATE SET valued_on = excluded.valued_on, model = excluded.model,
           available = excluded.available, central = excluded.central, low = excluded.low, high = excluded.high,
           ppm = excluded.ppm, comparables = excluded.comparables, effective = excluded.effective,
           confidence = excluded.confidence, inputs = excluded.inputs, reason = excluded.reason,
           run_id = excluded.run_id, created_at = now()`,
        Array.from({ length: 14 }, (_, k) => col(k)),
      );
    }
    await client.query("COMMIT");
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
  return counts;
}
