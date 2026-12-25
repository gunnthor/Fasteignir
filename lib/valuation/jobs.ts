// Valuation history from the database (migration 0013, D20): the same
// estimate as /verdmat (comparables, lib/analytics.ts, blended with the
// newest trained tree model when there is one, D36; with the unit's current
// fasteignamat and floor since D42, lib/valuation/estimate.ts), run by
// the worker for units someone has a reason to look at — advertised now,
// in Mínar eignir, or watched — and stored when it changes.
//
// Sales come from the current Kaupskrá rows in raw.hms_kaupskra (the file the
// kaupskra job loaded), cleaned by the same rules as the file snapshot
// (lib/sale-cleaning.ts). Asking prices are never an input.
import type pg from "pg";
import type { Estimate, TimeIndex } from "../analytics";
import type { Queryable } from "../db/pool";
import { floorFromUnitCode, type Assessment } from "./assessment";
import { currentAssessments, registerAssessmentYear } from "./assessment-db";
import { MODEL_ENSEMBLE } from "./blend";
import { valueUnit } from "./estimate";
import { refreshListingValuations } from "./listing-valuations";
import { latestModel, type StoredModel } from "./model-store";
import type { Job, JobContext } from "../etl/runner";
import { postcodeScope } from "../etl/scope";
import { cleanSales } from "../sale-cleaning";
import type { Sale } from "../types";

export const MODEL = "comparables-v1";
export const MODEL_INDEXED = "comparables-v1-index";
export { MODEL_ENSEMBLE };
// Keep a new row when the centre moves this much (or availability changes,
// or the last row is this old).
export const CHANGE_SHARE = 0.005;
export const REFRESH_DAYS = 28;

export type Subject = {
  fastnum: string;
  postcode: string;
  type: "apartment" | "house";
  area: number;
  rooms: number;
  built: number;
  // D42: the current fasteignamat (with its year) and the floor, when known.
  assessment?: Assessment | null;
  floor?: number | null;
  // No construction year in the register, valued as built this year (D44).
  builtAssumed?: boolean;
};

export type UnitRow = {
  fastnum: string;
  postcode: string | null;
  property_type: string | null;
  area_m2: string | number | null;
  rooms: number | null;
  built_year: number | null;
  // The register's size came only from a contract covering several units,
  // where Kaupskrá gives the whole contract's floor area (D20).
  bundle_only?: boolean;
  // The staðfang's point (Staðfangaskrá), for the tree model.
  lon?: number | null;
  lat?: number | null;
  // Current fasteignamat (kr.) and FEPILOG, for the forest (D42).
  assessment_isk?: string | number | null;
  fepilog?: string | null;
  // A home from the Reykjavík register without a construction year whose
  // fastanúmer is of the newest series (D44, as an advertisement's, D43).
  new_series?: boolean | null;
};

// Register characteristics to an estimate subject, or the reason there is none.
export function subjectFor(
  u: UnitRow,
  thisYear: number,
  // The assessment year of the register's current values (D42).
  assessmentYear?: number,
): { subject: Subject } | { reason: string } {
  const area = u.area_m2 === null ? null : Number(u.area_m2);
  if (u.bundle_only)
    return { reason: "Stærð aðeins þekkt úr samningi um fleiri eignir saman" };
  if (!u.postcode || !/^\d{3}$/u.test(u.postcode))
    return { reason: "Póstnúmer vantar í skrá" };
  if (u.property_type !== "apartment" && u.property_type !== "house")
    return { reason: "Ekki íbúðarhúsnæði í skrá" };
  if (area === null || !(area >= 10 && area <= 1000))
    return { reason: "Stærð vantar eða er óvenjuleg í skrá" };
  if (!u.rooms || u.rooms < 1 || u.rooms > 20)
    return { reason: "Herbergjafjölda vantar í skrá" };
  // A building finished next year is valued as built this year (as an
  // advertisement is, D43), and so is a new unit without a year (D44).
  const builtAssumed = !u.built_year && Boolean(u.new_series);
  const built = builtAssumed ? thisYear : u.built_year;
  if (!built || built < 1000 || built > thisYear + 1)
    return { reason: "Byggingarár vantar í skrá" };
  const fm = u.assessment_isk == null ? null : Number(u.assessment_isk);
  return {
    subject: {
      fastnum: u.fastnum,
      postcode: u.postcode,
      type: u.property_type,
      area,
      rooms: u.rooms,
      built: Math.min(built, thisYear),
      assessment:
        fm && fm > 0 && assessmentYear
          ? { value: fm, year: assessmentYear }
          : null,
      floor: floorFromUnitCode(u.fepilog),
      ...(builtAssumed ? { builtAssumed } : {}),
    },
  };
}

export type Previous = {
  valued_on: string;
  available: boolean;
  central: number | null;
};

// Whether a new estimate is worth a history row.
export function keepRow(
  prev: Previous | undefined,
  next: { available: boolean; central: number | null },
  today: string,
) {
  if (!prev) return true;
  if (prev.valued_on === today) return true; // same-day rerun replaces
  if (prev.available !== next.available) return true;
  if (
    prev.central !== null &&
    next.central !== null &&
    Math.abs(next.central / prev.central - 1) >= CHANGE_SHARE
  )
    return true;
  const age = (Date.parse(today) - Date.parse(prev.valued_on)) / 86_400_000;
  return age >= REFRESH_DAYS;
}

// Current Kaupskrá rows (in the postcode scope; out-of-scope rows were ended).
export async function loadSales(db: pg.Pool, today: string): Promise<Sale[]> {
  const r = await db.query<{ payload: Record<string, string> }>(
    "SELECT payload FROM raw.hms_kaupskra WHERE ended_batch_id IS NULL",
  );
  return cleanSales(
    r.rows.map((x) => x.payload),
    today,
  );
}

export async function timeIndexes(db: Queryable) {
  const r = await db.query<{
    series_code: string;
    period: string;
    value: string;
  }>(
    `SELECT series_code, to_char(period, 'YYYY-MM') AS period, value FROM core.index_values
     WHERE series_code IN ('house_price_capital_multi', 'house_price_capital_single')`,
  );
  const build = (code: string): TimeIndex | undefined => {
    const rows = r.rows.filter((x) => x.series_code === code);
    return rows.length
      ? new Map(rows.map((x) => [x.period, Number(x.value)]))
      : undefined;
  };
  return {
    apartment: build("house_price_capital_multi"),
    house: build("house_price_capital_single"),
  };
}

// Register characteristics of the given units, in the postcode scope only
// (only it has a complete sales register, D14).
export async function unitRows(db: Queryable, fastnums: string[]) {
  const r = await db.query<UnitRow>(
    `WITH recent AS (
       -- The newest series of fastanúmer (listing-valuations.ts, D43).
       SELECT percentile_disc(0.1) WITHIN GROUP (ORDER BY fastnum) AS first_fastnum
       FROM core.property_units
       WHERE built_year >= extract(year FROM current_date)::int - 2 AND fastnum ~ '^[0-9]{7}$'
         AND attributes_source = 'kaupskra')
     SELECT u.fastnum, coalesce(a.postcode, u.postcode) AS postcode, u.property_type,
       CASE WHEN coalesce(src.property_count, 1) = 1 THEN u.area_m2 ELSE coalesce(single.area_m2, r.area_m2) END AS area_m2,
       CASE WHEN coalesce(src.property_count, 1) = 1 THEN u.rooms ELSE coalesce(single.rooms, r.rooms) END AS rooms,
       coalesce(u.built_year, r.built_year, b.built_year) AS built_year,
       (u.attributes_source = 'register' AND u.fastnum >= recent.first_fastnum) AS new_series,
       (src.property_count > 1 AND single.area_m2 IS NULL AND r.area_m2 IS NULL) AS bundle_only,
       coalesce(ST_X(a.geom), ST_X(r.geom)) AS lon, coalesce(ST_Y(a.geom), ST_Y(r.geom)) AS lat,
       coalesce(u.fepilog, r.fepilog) AS fepilog, pa.value_isk AS assessment_isk
     FROM core.property_units u
     CROSS JOIN recent
     LEFT JOIN core.addresses a ON a.heinum = u.heinum
     -- The Reykjavík register (D44): the unit's own size and rooms where
     -- Kaupskrá has only a contract for several units.
     LEFT JOIN core.register_units r ON r.fastnum = u.fastnum AND r.removed_batch_id IS NULL
     LEFT JOIN core.property_assessments pa
       ON pa.fastnum = u.fastnum AND pa.kind = 'fasteignamat' AND pa.ended_batch_id IS NULL
     LEFT JOIN core.buildings b ON b.building_id = u.building_id
     -- Size and rooms from a bundle contract describe the whole contract:
     -- use the unit's latest single-unit contract instead, if any.
     LEFT JOIN LATERAL (
       SELECT t.property_count FROM core.transaction_properties tp JOIN core.transactions t USING (faerslunumer)
       WHERE tp.row_key = u.attributes_row_key) src ON true
     LEFT JOIN LATERAL (
       SELECT tp.area_m2, tp.rooms FROM core.transaction_properties tp JOIN core.transactions t USING (faerslunumer)
       WHERE tp.fastnum = u.fastnum AND t.property_count = 1 AND t.removed_batch_id IS NULL
       ORDER BY t.contract_date DESC LIMIT 1) single ON true
     WHERE u.fastnum = ANY($1::text[])
     ORDER BY u.fastnum`,
    [fastnums],
  );
  const scope = postcodeScope();
  return r.rows.filter((u) => scope.has(u.postcode));
}

// Units to value: matched advertisements still on the market, Mínar eignir,
// property watches and saved comparisons (0016). Optional explicit list
// (tests, manual runs).
export async function targets(db: pg.Pool, only?: string[]) {
  const r = await db.query<{ fastnum: string }>(
    `SELECT fastnum FROM core.listings
     WHERE NOT fixture AND fastnum IS NOT NULL AND match_status IN ('auto_accepted', 'accepted')
       AND status IN ('active', 'reserved', 'unavailable')
     UNION SELECT fastnum FROM app.user_properties WHERE fastnum IS NOT NULL
     UNION SELECT target_key FROM app.watchlist_items WHERE active AND target_type = 'property'
     UNION SELECT unnest(fastnums) FROM app.property_comparisons`,
  );
  const wanted = r.rows
    .map((x) => x.fastnum)
    .filter((f) => !only || only.includes(f));
  return wanted.length ? unitRows(db, wanted) : [];
}

type Stored = {
  available: boolean;
  central: number | null;
  low: number | null;
  high: number | null;
  ppm: number | null;
  comparables: number;
  effective: number | null;
  confidence: string | null;
  reason: string | null;
};

const stored = (e: Estimate): Stored =>
  e.available
    ? {
        available: true,
        central: Math.round(e.central),
        low: Math.round(e.low),
        high: Math.round(e.high),
        ppm: Math.round(e.ppm),
        comparables: e.count,
        effective: Math.round(e.effective * 100) / 100,
        confidence: e.confidence,
        reason: null,
      }
    : {
        available: false,
        central: null,
        low: null,
        high: null,
        ppm: null,
        comparables: e.count,
        effective: Math.round(e.effective * 100) / 100,
        confidence: null,
        reason: "Of fáar sambærilegar sölur",
      };

export async function refreshValuations(
  ctx: Pick<JobContext, "db" | "runId" | "dryRun" | "throwIfAborted">,
  opts: {
    today?: string;
    only?: string[];
    sales?: Sale[];
    // Undefined: the newest stored model; null: comparables alone.
    model?: StoredModel | null;
    // Also value advertisements without a matched unit (D43); the job does
    // unless it was given an explicit list of units.
    listings?: boolean;
  } = {},
) {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const units = await targets(ctx.db, opts.only);
  const counts = {
    units: units.length,
    available: 0,
    unavailable: 0,
    kept: 0,
    unchanged: 0,
    blended: 0,
    assessed: 0,
    listings: null as Awaited<
      ReturnType<typeof refreshListingValuations>
    > | null,
  };
  if (!units.length && !opts.listings) return counts;
  const sales = opts.sales ?? (await loadSales(ctx.db, today));
  const index = await timeIndexes(ctx.db);
  const trees =
    opts.model === undefined ? await latestModel(ctx.db) : opts.model;
  const assessmentYear = await registerAssessmentYear(ctx.db, today);
  // Units first: an advertisement of a unit without an estimate then gets
  // one from its own facts the same day (D43).
  const valueUnits = async () => {
    const prev = await ctx.db.query<
      Previous & { fastnum: string; model: string }
    >(
      `SELECT DISTINCT ON (fastnum, model) fastnum, model, valued_on::text, available, central::float8 AS central
     FROM analytics.property_valuations WHERE fastnum = ANY($1::text[])
     ORDER BY fastnum, model, valued_on DESC`,
      [units.map((u) => u.fastnum)],
    );
    const previous = new Map(
      prev.rows.map((p) => [`${p.fastnum}|${p.model}`, p]),
    );
    const thisYear = Number(today.slice(0, 4));
    // The values the register replaced lately (used just after 31 December).
    const assessed = await currentAssessments(
      ctx.db,
      units.map((u) => u.fastnum),
      assessmentYear,
    );
    const rows: unknown[][] = [];
    for (const u of units) {
      ctx.throwIfAborted();
      const s = subjectFor(u, thisYear, assessmentYear);
      let result: Stored, model: string, inputs: Record<string, unknown>;
      if ("reason" in s) {
        model = MODEL;
        inputs = { postcode: u.postcode, type: u.property_type };
        result = {
          available: false,
          central: null,
          low: null,
          high: null,
          ppm: null,
          comparables: 0,
          effective: null,
          confidence: null,
          reason: s.reason,
        };
      } else {
        const timeIndex = index[s.subject.type];
        const {
          fastnum,
          floor,
          assessment: fromRow,
          builtAssumed,
          ...subject
        } = s.subject;
        // The value as currentAssessments reads it (a home from the
        // Reykjavík register carries its own year, D44).
        const assessment = assessed.get(fastnum)?.assessment ?? fromRow ?? null;
        const e = valueUnit(
          sales,
          {
            ...subject,
            propertyId: fastnum,
            assessment,
            previousAssessment: assessed.get(fastnum)?.previousAssessment,
            floor,
          },
          today,
          {
            model: trees,
            timeIndex,
            point:
              u.lon != null && u.lat != null
                ? { lon: Number(u.lon), lat: Number(u.lat) }
                : null,
          },
        );
        model = e.blend ? MODEL_ENSEMBLE : timeIndex ? MODEL_INDEXED : MODEL;
        inputs = e.blend
          ? {
              ...subject,
              ...(builtAssumed ? { built_assumed: true } : {}),
              assessment: assessment?.value ?? null,
              assessment_year: assessment?.year ?? null,
              floor: floor ?? null,
              assessed: e.blend.assessed,
              weight: e.blend.weight,
              model_id: e.blend.modelId,
              // Both parts with their bands, shown beside the combination
              // on /eign and followed up against sales (D38).
              comparables: Math.round(e.blend.comparables.central),
              comparables_low: Math.round(e.blend.comparables.low),
              comparables_high: Math.round(e.blend.comparables.high),
              trees: Math.round(e.blend.trees.central),
              trees_low: Math.round(e.blend.trees.low),
              trees_high: Math.round(e.blend.trees.high),
            }
          : { ...subject, ...(builtAssumed ? { built_assumed: true } : {}) };
        if (e.blend) counts.blended++;
        if (e.blend?.assessed) counts.assessed++;
        result = stored(e);
      }
      if (result.available) counts.available++;
      else counts.unavailable++;
      if (!keepRow(previous.get(`${u.fastnum}|${model}`), result, today)) {
        counts.unchanged++;
        continue;
      }
      counts.kept++;
      rows.push([
        u.fastnum,
        today,
        model,
        result.available,
        result.central,
        result.low,
        result.high,
        result.ppm,
        result.comparables,
        result.effective,
        result.confidence,
        JSON.stringify(inputs),
        result.reason,
        ctx.runId || null,
      ]);
    }
    if (ctx.dryRun || !rows.length) return;
    const client = await ctx.db.connect();
    try {
      await client.query("BEGIN");
      // A same-day rerun replaces the day's row even if the model changed
      // (e.g. the index arrived), so a day never has two estimates.
      await client.query(
        "DELETE FROM analytics.property_valuations WHERE valued_on = $1 AND fastnum = ANY($2::text[])",
        [today, rows.map((r) => r[0])],
      );
      for (let i = 0; i < rows.length; i += 1000) {
        const chunk = rows.slice(i, i + 1000);
        const col = (k: number) => chunk.map((r) => r[k]);
        await client.query(
          `INSERT INTO analytics.property_valuations (fastnum, valued_on, model, available, central, low, high, ppm,
           comparables, effective, confidence, inputs, reason, run_id)
         SELECT * FROM unnest($1::text[], $2::date[], $3::text[], $4::boolean[], $5::bigint[], $6::bigint[], $7::bigint[],
           $8::bigint[], $9::int[], $10::numeric[], $11::text[], $12::jsonb[], $13::text[], $14::bigint[])
         ON CONFLICT (fastnum, valued_on, model) DO UPDATE SET available = excluded.available, central = excluded.central,
           low = excluded.low, high = excluded.high, ppm = excluded.ppm, comparables = excluded.comparables,
           effective = excluded.effective, confidence = excluded.confidence, inputs = excluded.inputs,
           reason = excluded.reason, run_id = excluded.run_id, created_at = now()`,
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
  };
  if (units.length) await valueUnits();
  if (opts.listings)
    counts.listings = await refreshListingValuations(ctx, {
      today,
      sales,
      index,
      model: trees,
      assessmentYear,
    });
  return counts;
}

export const valuationsJob: Job = {
  name: "valuations_refresh",
  description:
    "Verðmat: reiknar verðmat (sambærilegar sölur og verðlíkan með fasteignamati) fyrir auglýstar, eigin og vaktaðar eignir úr kaupskrá og geymir breytingar í verðmatssögu; auglýsingar sem tengjast ekki skráðri eign eru metnar út frá auglýsingunni sjálfri.",
  frequency: "daily",
  runOrder: 45,
  async run(ctx) {
    const only =
      typeof ctx.params.fastnum === "string"
        ? String(ctx.params.fastnum)
            .split(",")
            .filter((f) => /^\d{7}$/u.test(f))
        : undefined;
    const counts = await refreshValuations(ctx, { only, listings: !only });
    ctx.counts.extracted = counts.units + (counts.listings?.listings ?? 0);
    ctx.counts.inserted = counts.kept;
    ctx.counts.unchanged = counts.unchanged;
    ctx.summary.valuations = counts;
    if (!counts.units && !counts.listings?.listings)
      return { status: "skipped", message: "Engar eignir til að verðmeta" };
  },
};
