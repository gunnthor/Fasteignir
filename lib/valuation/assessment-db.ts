// A unit's current fasteignamat from the database (D42): the register value
// (core.property_assessments, kind fasteignamat, from Kaupskrá's
// FASTEIGNAMAT_GILDANDI) and the assessment year it belongs to, read from
// recent sales (assessment.ts currentAssessmentYear). Server and worker only.
import { databaseConfigured, getPool, type Queryable } from "../db/pool";
import {
  assessmentYear,
  currentAssessmentYear,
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

// Current assessments of the given units.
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
  const out = new Map<string, UnitAssessments>();
  for (const x of r.rows) {
    const u = out.get(x.fastnum) ?? {
      assessment: null,
      previousAssessment: null,
    };
    if (x.current) u.assessment = { value: Number(x.value), year };
    else u.previousAssessment = { value: Number(x.value), year: year - 1 };
    out.set(x.fastnum, u);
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
