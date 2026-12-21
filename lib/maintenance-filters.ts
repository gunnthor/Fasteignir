// Estimated maintenance need for the advertisement search (MASTER_PROMPT §15
// "maintenance liability", "low estimated maintenance costs", "significant
// upcoming maintenance"; D30).
//
// No costs are assumed (D17): the estimate counts the major building parts
// whose age has reached the typical service life of the maintenance
// planner's assumptions (lib/maintenance-assumptions.ts, overridable on
// /kerfisstjorn/vidhald). Age runs from the construction year, or from the
// latest trusted completed replacement in the renovation evidence. Work
// nobody has documented makes the estimate too high, never too low; the page
// says so. Unknown construction year = unknown.
import { DEFAULT_ASSUMPTIONS } from "./maintenance-assumptions";
import {
  relevant,
  RENOVATION_GROUPS,
  type RenovationGroup,
  type SqlCondition,
} from "./renovation-filters";

// Major parts: renovation group → the planner component whose life applies.
export const MAINTENANCE_PARTS: [RenovationGroup, string][] = [
  ["thak", "Þakklæðning"],
  ["gluggar", "Gluggakarmar"],
  ["neysluvatn", "Kaldavatnslagnir"],
  ["frarennsli", "Skolplagnir"],
  ["dren", "Dren"],
  ["utan", "Múrhúð"],
  ["rafmagn", "Raflagnir"],
  ["hiti", "Hitalagnir"],
];

export const MAINTENANCE_LEVELS = {
  litil: {
    label: "Lítil",
    long: "Enginn helstu byggingarhluta nær venjulegum endingartíma næstu 10 ár",
    describe: "lítil áætluð viðhaldsþörf",
    horizon: 10,
    test: "= 0",
  },
  mikil: {
    label: "Mikil",
    long: "Þrír eða fleiri helstu byggingarhlutar ná venjulegum endingartíma innan 5 ára",
    describe: "mikil áætluð viðhaldsþörf",
    horizon: 5,
    test: ">= 3",
  },
} as const;
export type MaintenanceLevel = keyof typeof MAINTENANCE_LEVELS;

export const parseMaintenanceLevel = (raw: string): MaintenanceLevel | null =>
  raw in MAINTENANCE_LEVELS ? (raw as MaintenanceLevel) : null;

// One row per part for jsonb_to_recordset: the evidence that resets its age
// and the default life when no administrator override exists.
export function maintenanceParts() {
  const life = new Map(DEFAULT_ASSUMPTIONS.map((a) => [a.component, a]));
  return MAINTENANCE_PARTS.map(([group, component]) => ({
    g: group,
    comps: RENOVATION_GROUPS[group].components,
    acts: RENOVATION_GROUPS[group].actions,
    comp: component,
    life: life.get(component)!.typical,
  }));
}

// The year each part of listing `x` was last renewed (construction year
// when nothing later is documented) and its typical life, as rows p(g, last,
// life). `parts` is the bound maintenanceParts() JSON.
export const partAges = (parts: string) => `
  SELECT p.g, p.comp,
    GREATEST(x.built_year, (SELECT max(e.work_year) FROM analytics.renovation_evidence e
      WHERE ${relevant("e")} AND e.component = ANY(p.comps) AND e.action = ANY(p.acts) AND e.stage = 'completed'
        AND e.extent <> 'partial' AND (e.verified OR e.confidence <> 'low'))) AS last,
    coalesce((SELECT m.life_typical FROM core.maintenance_assumptions m WHERE m.component = p.comp), p.life) AS life
  FROM jsonb_to_recordset(${parts}::jsonb) AS p(g text, comps text[], acts text[], comp text, life int)`;

export function maintenanceCondition(
  level: MaintenanceLevel,
  $: (v: unknown) => string,
  year: string,
): SqlCondition {
  const def = MAINTENANCE_LEVELS[level];
  const due = `(SELECT count(*) FROM (${partAges($(JSON.stringify(maintenanceParts())))}) a
    WHERE ${year} + ${$(def.horizon)}::int - a.last >= a.life) ${def.test}`;
  return {
    strict: `(x.built_year IS NOT NULL AND ${due})`,
    possible: `(x.built_year IS NULL OR ${due})`,
  };
}
