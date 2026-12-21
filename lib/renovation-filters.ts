// Renovation search filters (MASTER_PROMPT §12) over the database's
// renovation evidence (analytics.renovation_evidence, migration 0017; D29).
//
// Missing information is unknown, never "not renovated". For each chosen
// group a listing is
//  - a certain match when a trusted claim says the work was completed in the
//    window (and no later statement denies it);
//  - certainly not a match only when a statement says the component is
//    original or was not replaced, and no completed work is dated after it;
//  - unknown otherwise (no claims, or only older work).
// The semantics follow the snapshot filter (lib/listing-filter.ts): painting
// is never replacement, partial work never counts, and the negation rule is
// deliberately narrow (docs/RENOVATION_EXTRACTION.md).
import type { Component } from "./listing-renovations";

export const RENOVATION_GROUPS = {
  thak: {
    label: "Þak endurnýjað",
    short: "þak",
    components: ["roof", "covering"],
    actions: ["replacement"],
  },
  gluggar: {
    label: "Gluggar endurnýjaðir",
    short: "gluggar",
    components: ["windows"],
    actions: ["replacement"],
  },
  neysluvatn: {
    label: "Neysluvatnslagnir endurnýjaðar",
    short: "neysluvatnslagnir",
    components: ["supply"],
    actions: ["replacement"],
  },
  // Relining ("skolplagnir fóðraðar") is a repair that renews the pipes.
  frarennsli: {
    label: "Frárennslislagnir endurnýjaðar",
    short: "frárennslislagnir",
    components: ["sewer"],
    actions: ["replacement", "repair"],
  },
  dren: {
    label: "Dren endurnýjað",
    short: "dren",
    components: ["drainage"],
    actions: ["replacement"],
  },
  utan: {
    label: "Tekið í gegn að utan",
    short: "ytra byrði",
    components: ["exterior", "rendering"],
    actions: ["replacement", "repair"],
  },
  rafmagn: {
    label: "Rafmagn endurnýjað",
    short: "rafmagn",
    components: ["wiring"],
    actions: ["replacement"],
  },
  eldhus: {
    label: "Eldhús endurnýjað",
    short: "eldhús",
    components: ["kitchen"],
    actions: ["replacement"],
  },
  bad: {
    label: "Baðherbergi endurnýjað",
    short: "baðherbergi",
    components: ["bathroom"],
    actions: ["replacement"],
  },
  hiti: {
    label: "Ofnar eða hitalagnir endurnýjuð",
    short: "hitakerfi",
    components: ["radiators", "heating"],
    actions: ["replacement"],
  },
  svalir: {
    label: "Svalir endurnýjaðar",
    short: "svalir",
    components: ["balconies"],
    actions: ["replacement", "repair"],
  },
} satisfies Record<
  string,
  {
    label: string;
    short: string;
    components: Component[];
    actions: string[];
  }
>;
export type RenovationGroup = keyof typeof RENOVATION_GROUPS;

// Window choices: 0 means "at some time" (any year, also unknown years).
export const RENOVATION_YEARS = [0, 5, 10, 15, 20, 25] as const;
export const MAJOR_WORKS_YEARS = 25;

export type RenovationFilter = { group: RenovationGroup; years: number };
export type RenovationFilters = {
  works: RenovationFilter[];
  // "Helstu framkvæmdir að baki": roof, windows and supply or sewer pipes
  // renewed within MAJOR_WORKS_YEARS.
  major: boolean;
  // "Óþekkt framkvæmdasaga": no evidence of any kind for the property.
  unknownHistory: boolean;
  // Count only claims an administrator verified.
  verifiedOnly: boolean;
};

export const NO_RENOVATION_FILTERS: RenovationFilters = {
  works: [],
  major: false,
  unknownHistory: false,
  verifiedOnly: false,
};

const isGroup = (k: string): k is RenovationGroup =>
  Object.hasOwn(RENOVATION_GROUPS, k);

// URL form: framkv=thak:10 (repeatable), framkv_helstu=1,
// framkv_othekkt=1, framkv_stadfest=1.
export function parseRenovationParams(
  values: string[],
  flags: { major: string; unknown: string; verified: string },
): { filters: RenovationFilters; errors: string[] } {
  const errors: string[] = [];
  const works: RenovationFilter[] = [];
  // The form sends an empty value for every group left at "any".
  for (const v of values.filter((x) => x.trim() !== "").slice(0, 20)) {
    const m = /^([a-z]{2,12}):(\d{1,2})$/u.exec(v);
    const years = m ? Number(m[2]) : NaN;
    if (
      !m ||
      !isGroup(m[1]) ||
      !(RENOVATION_YEARS as readonly number[]).includes(years)
    ) {
      errors.push("Ógild framkvæmdasía var hunsuð.");
      continue;
    }
    // The first choice for a group wins; the form sends one per group.
    if (!works.some((w) => w.group === m[1]))
      works.push({ group: m[1], years });
  }
  const order = Object.keys(RENOVATION_GROUPS);
  works.sort((a, b) => order.indexOf(a.group) - order.indexOf(b.group));
  const unknownHistory = flags.unknown === "1";
  if (unknownHistory && (works.length || flags.major === "1"))
    errors.push(
      "„Óþekkt framkvæmdasaga“ fer ekki saman við aðrar framkvæmdasíur; hinar voru hunsaðar.",
    );
  return {
    filters: unknownHistory
      ? { ...NO_RENOVATION_FILTERS, unknownHistory: true }
      : {
          works,
          major: flags.major === "1",
          unknownHistory: false,
          verifiedOnly:
            flags.verified === "1" && (works.length > 0 || flags.major === "1"),
        },
    errors,
  };
}

export function renovationParams(f: RenovationFilters): [string, string][] {
  const out: [string, string][] = f.works.map((w) => [
    "framkv",
    `${w.group}:${w.years}`,
  ]);
  if (f.major) out.push(["framkv_helstu", "1"]);
  if (f.unknownHistory) out.push(["framkv_othekkt", "1"]);
  if (f.verifiedOnly) out.push(["framkv_stadfest", "1"]);
  return out;
}

export function renovationFilterCount(f: RenovationFilters) {
  return f.works.length + Number(f.major) + Number(f.unknownHistory);
}

export function describeRenovationFilters(f: RenovationFilters): string[] {
  const parts = f.works.map(
    (w) =>
      `${RENOVATION_GROUPS[w.group].short} ${w.years ? `síðustu ${w.years} ár` : "endurnýjað"}`,
  );
  if (f.major) parts.push("helstu framkvæmdir að baki");
  if (f.unknownHistory) parts.push("óþekkt framkvæmdasaga");
  return parts;
}

// ---------------------------------------------------------------- SQL

export type SqlCondition = { strict: string; possible: string };

// Claims about the listing row `x` (columns fastnum, heinum, building_id,
// property_key): its unit, its advertised property, and building-level work
// on its staðfang or building.
export const relevant = (
  r: string,
) => `(${r}.fastnum = x.fastnum OR ${r}.property_key = x.property_key
  OR (${r}.scope = 'building' AND (${r}.heinum = x.heinum OR ${r}.building_id = x.building_id)))`;

// Conditions for analytics.renovation_evidence rows `r` against the listing
// alias `x`. `$` binds a value and returns its placeholder; `year` is the
// current year (a bound parameter).
export function renovationConditions(
  f: RenovationFilters,
  $: (v: unknown) => string,
  year: string,
): SqlCondition[] {
  const out: SqlCondition[] = [];
  if (f.unknownHistory) {
    const sql = `NOT EXISTS (SELECT 1 FROM analytics.renovation_evidence r WHERE ${relevant("r")} AND r.stage <> 'unconfirmed')`;
    out.push({ strict: sql, possible: sql });
    return out;
  }
  const trusted = (alias: string) =>
    f.verifiedOnly
      ? `${alias}.verified`
      : `(${alias}.verified OR ${alias}.confidence <> 'low')`;
  const group = (g: RenovationGroup, years: number): SqlCondition => {
    const def = RENOVATION_GROUPS[g];
    const comps = $(def.components);
    const acts = $(def.actions);
    // A statement that the component is original or was not replaced, with
    // no completed work dated after it.
    const denied = `EXISTS (SELECT 1 FROM analytics.renovation_evidence r
      WHERE ${relevant("r")} AND r.component = ANY(${comps}::text[]) AND r.stage = 'negated'${f.verifiedOnly ? " AND r.verified" : ""}
        AND NOT EXISTS (SELECT 1 FROM analytics.renovation_evidence c
          WHERE ${relevant("c")} AND c.component = ANY(${comps}::text[]) AND c.stage = 'completed'
            AND c.action = ANY(${acts}::text[]) AND c.work_year >= r.stated_year))`;
    const window = years
      ? `r.work_year BETWEEN ${year}::int - ${$(years)}::int AND ${year}::int`
      : `(r.work_year IS NULL OR r.work_year <= ${year}::int)`;
    const done = `EXISTS (SELECT 1 FROM analytics.renovation_evidence r
      WHERE ${relevant("r")} AND r.component = ANY(${comps}::text[]) AND r.stage = 'completed'
        AND r.action = ANY(${acts}::text[]) AND r.extent <> 'partial' AND ${trusted("r")} AND ${window})`;
    return { strict: `(${done} AND NOT ${denied})`, possible: `NOT ${denied}` };
  };
  for (const w of f.works) out.push(group(w.group, w.years));
  if (f.major) {
    const roof = group("thak", MAJOR_WORKS_YEARS);
    const windows = group("gluggar", MAJOR_WORKS_YEARS);
    const supply = group("neysluvatn", MAJOR_WORKS_YEARS);
    const sewer = group("frarennsli", MAJOR_WORKS_YEARS);
    out.push({
      strict: `(${roof.strict} AND ${windows.strict} AND (${supply.strict} OR ${sewer.strict}))`,
      possible: `(${roof.possible} AND ${windows.possible} AND (${supply.possible} OR ${sewer.possible}))`,
    });
  }
  return out;
}

// Conflicting evidence about the same component of the same unit or
// building (§11, §21 "conflicting renovation history"): a statement that the
// work was never done made after the year another claim dates it to, or two
// completed claims 3–7 years apart (probably the same work dated
// differently; work further apart can simply be two renovations). All claims
// stay stored; the administrator decides.
export const CONFLICT_SQL = `
WITH e AS (
  SELECT r.renovation_id, r.component, r.stage, r.work_year, r.stated_year,
    CASE WHEN r.scope = 'building' AND r.building_id IS NOT NULL THEN 'b:' || r.building_id
         WHEN r.fastnum IS NOT NULL THEN 'u:' || r.fastnum
         WHEN r.property_key IS NOT NULL THEN 'p:' || r.property_key END AS target,
    coalesce(r.fastnum, (SELECT min(u.fastnum) FROM core.property_units u WHERE u.building_id = r.building_id)) AS fastnum
  FROM analytics.renovation_evidence r
  WHERE r.stage IN ('completed', 'negated') AND r.extent <> 'partial' AND r.action <> 'painting'
), pairs AS (
  SELECT a.target, a.component, a.fastnum, a.renovation_id AS a_id, b.renovation_id AS b_id,
    CASE WHEN a.stage = b.stage THEN 'years' ELSE 'denied' END AS kind
  FROM e a JOIN e b ON a.target = b.target AND a.component = b.component AND a.renovation_id < b.renovation_id
  WHERE a.target IS NOT NULL AND (
       (a.stage = 'completed' AND b.stage = 'completed' AND abs(a.work_year - b.work_year) BETWEEN 3 AND 7)
    OR (a.stage = 'completed' AND b.stage = 'negated' AND a.work_year <= b.stated_year)
    OR (a.stage = 'negated' AND b.stage = 'completed' AND b.work_year <= a.stated_year))
)
SELECT target, component, min(fastnum) AS fastnum,
  array_agg(DISTINCT x ORDER BY x) AS ids, bool_or(kind = 'denied') AS denied
FROM pairs CROSS JOIN LATERAL unnest(ARRAY[a_id, b_id]) x
GROUP BY target, component`;
