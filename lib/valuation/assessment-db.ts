// A unit's current fasteignamat from the database (D42): the register value
// (core.property_assessments, kind fasteignamat, from Kaupskrá's
// FASTEIGNAMAT_GILDANDI) and the assessment year it belongs to, read from
// recent sales (assessment.ts currentAssessmentYear). Server and worker only.
import { databaseConfigured, getPool, type Queryable } from "../db/pool";
import {
  assessmentYear,
  currentAssessmentYear,
  NEW_BUILDING_YEARS,
  type Assessment,
} from "./assessment";

// The year of the register's current values, from contracts registered in
// the last 13 months whose value at registration equals their unit's
// current value.
export async function registerAssessmentYear(db: Queryable, today: string) {
  const r = await db.query<{
    registered: string;
    at_sale: string;
    current: string;
  }>(
    `SELECT t.registered_at::date::text AS registered, tp.assessment_at_sale_isk::text AS at_sale,
       a.value_isk::text AS current
     FROM core.transaction_properties tp
     JOIN core.transactions t USING (faerslunumer)
     JOIN core.property_assessments a
       ON a.fastnum = tp.fastnum AND a.kind = 'fasteignamat' AND a.ended_batch_id IS NULL
     WHERE t.registered_at >= $1::date - interval '13 months' AND t.removed_batch_id IS NULL
       AND tp.assessment_at_sale_isk > 0`,
    [today],
  );
  return currentAssessmentYear(
    r.rows.map((x) => ({
      registered: x.registered,
      atSale: Number(x.at_sale),
      current: Number(x.current),
    })),
    today,
  );
}

export type UnitAssessments = {
  assessment: Assessment | null;
  // The value the register replaced in the last 60 days, taken as the year
  // before: used only while the current year has no level of its own
  // (assessment.ts placedAssessment), i.e. just after 31 December.
  previousAssessment: Assessment | null;
};

// Current assessments of the given units. A home known only from the
// Reykjavík register (D44, attributes_source 'register') has its value in
// core.register_units with the year stamped when it was loaded: the current
// assessment when that is the register's year, the previous one when the
// city's layer still had last year's values; none for a building of the last
// NEW_BUILDING_YEARS (an unsold new unit's value is often a stage's).
export async function currentAssessments(
  db: Queryable,
  fastnums: string[],
  year: number,
): Promise<Map<string, UnitAssessments>> {
  if (!fastnums.length) return new Map();
  const r = await db.query<{
    fastnum: string;
    value: string;
    current: boolean;
  }>(
    `SELECT DISTINCT ON (a.fastnum, a.ended_batch_id IS NULL) a.fastnum, a.value_isk::text AS value,
       a.ended_batch_id IS NULL AS current
     FROM core.property_assessments a
     LEFT JOIN ops.import_batches b ON b.batch_id = a.ended_batch_id
     WHERE a.kind = 'fasteignamat' AND a.value_isk > 0 AND a.fastnum = ANY($1::text[])
       AND (a.ended_batch_id IS NULL OR b.retrieved_at > now() - interval '60 days')
     ORDER BY a.fastnum, a.ended_batch_id IS NULL, a.ended_batch_id DESC`,
    [fastnums],
  );
  const register = await db.query<{
    fastnum: string;
    value: string;
    year: number;
  }>(
    `SELECT r.fastnum, r.fasteignamat_isk::text AS value, r.assessment_year AS year
     FROM core.register_units r
     JOIN core.property_units p ON p.fastnum = r.fastnum AND p.attributes_source = 'register'
     WHERE r.fastnum = ANY($1::text[]) AND r.removed_batch_id IS NULL AND r.fasteignamat_isk > 0
       AND r.assessment_year IN ($2, $2 - 1)
       AND (p.built_year IS NULL OR p.built_year <= $2 - $3)`,
    [fastnums, year, NEW_BUILDING_YEARS],
  );
  const out = new Map<string, UnitAssessments>();
  const entry = (fastnum: string) => {
    const u = out.get(fastnum) ?? {
      assessment: null,
      previousAssessment: null,
    };
    out.set(fastnum, u);
    return u;
  };
  for (const x of r.rows) {
    const u = entry(x.fastnum);
    if (x.current) u.assessment = { value: Number(x.value), year };
    else u.previousAssessment = { value: Number(x.value), year: year - 1 };
  }
  for (const x of register.rows) {
    const u = entry(x.fastnum);
    if (x.year === year) u.assessment = { value: Number(x.value), year };
    else u.previousAssessment = { value: Number(x.value), year: year - 1 };
  }
  return out;
}

// The site's lookup for one unit: null without a database or a value. The
// year is cached for an hour (it changes once a year).
let yearCache: { at: number; day: string; year: number } | null = null;
const NONE: UnitAssessments = { assessment: null, previousAssessment: null };
export async function assessmentFor(
  fastnum: string | null | undefined,
  today: string,
): Promise<UnitAssessments> {
  if (!fastnum || !databaseConfigured()) return NONE;
  try {
    const db = getPool();
    if (
      !yearCache ||
      yearCache.day !== today ||
      Date.now() - yearCache.at > 3_600_000
    )
      yearCache = {
        at: Date.now(),
        day: today,
        year: await registerAssessmentYear(db, today),
      };
    return (
      (await currentAssessments(db, [fastnum], yearCache.year)).get(fastnum) ??
      NONE
    );
  } catch {
    return NONE;
  }
}

// The year a user-entered fasteignamat is taken to be: the register's
// current year when the database can say, else the year in effect today.
export async function enteredAssessmentYear(today: string) {
  if (databaseConfigured())
    try {
      if (!yearCache || yearCache.day !== today)
        yearCache = {
          at: Date.now(),
          day: today,
          year: await registerAssessmentYear(getPool(), today),
        };
      return yearCache.year;
    } catch {
      // fall through
    }
  return assessmentYear(today);
}
