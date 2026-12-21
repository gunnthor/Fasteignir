// Maintenance planner data in the database: private saved plans (filtered by
// the session user id, never by an id alone), register facts that can prefill
// a plan, assumption overrides and the building cost index.
import type pg from "pg";
import type { Queryable } from "../db/pool";
import {
  mergeAssumptions,
  RENOVATION_TO_PLANNER,
  type Assumption,
} from "../maintenance-assumptions";
import {
  MAX_PLANS_PER_USER,
  parsePlanInputs,
  parsePlanName,
  type PlanInputs,
} from "../maintenance-plans";
import type { Component } from "../listing-renovations";
import { forecast } from "../maintenance";

export type PlanSummary = {
  plan_id: number;
  name: string;
  fastnum: string | null;
  address: string | null;
  updated_at: string;
};

export async function listPlans(db: Queryable, userId: number) {
  const r = await db.query<PlanSummary>(
    `SELECT p.plan_id, p.name, p.fastnum, u.address_text AS address, p.updated_at
     FROM app.maintenance_plans p
     LEFT JOIN core.property_units u ON u.fastnum = p.fastnum
     WHERE p.user_id = $1 ORDER BY p.updated_at DESC`,
    [userId],
  );
  return r.rows;
}

export async function getPlan(db: Queryable, userId: number, planId: number) {
  if (!Number.isSafeInteger(planId) || planId <= 0) return null;
  const r = await db.query<{
    plan_id: number;
    name: string;
    fastnum: string | null;
    inputs: unknown;
    updated_at: string;
  }>(
    `SELECT plan_id, name, fastnum, inputs, updated_at FROM app.maintenance_plans
     WHERE plan_id = $1 AND user_id = $2`,
    [planId, userId],
  );
  const row = r.rows[0];
  if (!row) return null;
  // Stored rows were validated on save; parsing again drops fields that a
  // later version of the planner no longer knows.
  return { ...row, inputs: parsePlanInputs(row.inputs) };
}

// The next years of a saved plan's first scenario, or why there is none. The
// planner validates plans on save, but an incomplete plan (no prices yet) is
// normal. Amounts are for the whole plan (the building when it has several
// units); `units` says how many.
export async function planForecast(
  db: Queryable,
  userId: number,
  planId: number,
) {
  const plan = await getPlan(db, userId, planId);
  if (!plan) return null;
  const scenario = plan.inputs.scenarios[0];
  if (!scenario?.projects.length)
    return { name: plan.name, id: plan.plan_id, error: "Engin verk skráð." };
  try {
    const f = forecast(
      plan.inputs.building,
      scenario.projects,
      new Date().toISOString().slice(0, 7),
    );
    return {
      name: plan.name,
      id: plan.plan_id,
      scenario: scenario.name,
      units: f.units.length,
      five: f.five,
      ten: f.ten,
      incomplete: f.incomplete,
      upcoming: f.annual
        .slice(0, 5)
        .filter((r) => r.cost > 0)
        .map((r) => ({ period: r.start, cost: r.cost, labels: r.labels })),
    };
  } catch (e) {
    return { name: plan.name, id: plan.plan_id, error: (e as Error).message };
  }
}

// Creates a plan, or updates one of the user's own plans when planId is given.
export async function savePlan(
  db: pg.Pool,
  userId: number,
  plan: {
    planId?: number | null;
    name: string;
    fastnum?: string | null;
    inputs: unknown;
  },
): Promise<number> {
  const name = parsePlanName(plan.name);
  const inputs: PlanInputs = parsePlanInputs(plan.inputs);
  const fastnum =
    plan.fastnum && /^\d{7}$/u.test(plan.fastnum) ? plan.fastnum : null;
  const json = JSON.stringify(inputs);
  if (Buffer.byteLength(json) > 262_144)
    throw Error("Áætlunin er of stór til að vista.");
  try {
    if (plan.planId) {
      const r = await db.query<{ plan_id: number }>(
        `UPDATE app.maintenance_plans SET name = $3, fastnum = $4, inputs = $5::jsonb, updated_at = now()
         WHERE plan_id = $1 AND user_id = $2 RETURNING plan_id`,
        [plan.planId, userId, name, fastnum, json],
      );
      if (!r.rows[0]) throw Error("Áætlun fannst ekki.");
      return r.rows[0].plan_id;
    }
    const r = await db.query<{ plan_id: number }>(
      `INSERT INTO app.maintenance_plans (user_id, name, fastnum, inputs)
       SELECT $1, $2, $3, $4::jsonb
       WHERE (SELECT count(*) FROM app.maintenance_plans WHERE user_id = $1) < $5
       RETURNING plan_id`,
      [userId, name, fastnum, json, MAX_PLANS_PER_USER],
    );
    if (!r.rows[0])
      throw Error(
        `Hámark er ${MAX_PLANS_PER_USER} áætlanir. Eyddu eldri áætlun fyrst.`,
      );
    return r.rows[0].plan_id;
  } catch (e) {
    if ((e as { code?: string }).code === "23505")
      throw Error("Þú átt þegar áætlun með þessu heiti.");
    throw e;
  }
}

export async function deletePlan(
  db: Queryable,
  userId: number,
  planId: number,
) {
  const r = await db.query(
    "DELETE FROM app.maintenance_plans WHERE plan_id = $1 AND user_id = $2",
    [planId, userId],
  );
  return (r.rowCount ?? 0) > 0;
}

// ------------------------------------------------------------ register facts

export type RegisterUnit = {
  fastnum: string;
  label: string;
  area: number | null;
  type: string | null;
};
export type ComponentYear = {
  component: string;
  year: number;
  source: string;
  verified: boolean;
};
export type RegisterFacts = {
  fastnum: string;
  address: string | null;
  builtYear: number | null;
  // Units registered in the same building (landnúmer + matshluti). Only
  // units sold since Kaupskrá began (2006) are known, so this may be short.
  units: RegisterUnit[];
  years: ComponentYear[];
};

const SOURCE_LABEL: Record<string, string> = {
  listing: "fasteignaauglýsing",
  manual: "handskráð",
  permit: "byggingarleyfi",
  inspection: "ástandsskoðun",
  user: "notandi",
  historical: "söguleg heimild",
};

// Which planner components a renovation record may date. Only completed,
// full replacements (or the specific works named) count, and a record for
// one flat never dates another flat (scope 'unit' only for that fastnum).
function plannerComponents(component: Component, action: string) {
  if (component === "exterior")
    return action === "painting" ? ["Málun utanhúss"] : [];
  if (component === "cracks" || component === "rendering")
    return RENOVATION_TO_PLANNER[component] ?? [];
  return action === "replacement"
    ? (RENOVATION_TO_PLANNER[component] ?? [])
    : [];
}

export async function registerFacts(
  db: Queryable,
  fastnum: string,
): Promise<RegisterFacts | null> {
  if (!/^\d{7}$/u.test(fastnum)) return null;
  const unit = await db.query<{
    address_text: string | null;
    building_id: number | null;
    built_year: number | null;
    building_year: number | null;
  }>(
    `SELECT u.address_text, u.building_id, u.built_year, b.built_year AS building_year
     FROM core.property_units u LEFT JOIN core.buildings b USING (building_id)
     WHERE u.fastnum = $1`,
    [fastnum],
  );
  const row = unit.rows[0];
  if (!row) return null;
  const units = row.building_id
    ? (
        await db.query<{
          fastnum: string;
          fepilog: string | null;
          address_text: string | null;
          area_m2: number | null;
          property_type: string | null;
        }>(
          `SELECT fastnum, fepilog, address_text, area_m2, property_type FROM core.property_units
           WHERE building_id = $1 ORDER BY fepilog NULLS LAST, fastnum LIMIT 101`,
          [row.building_id],
        )
      ).rows
    : [];
  const events = await db.query<{
    component: Component;
    action: string;
    year: number;
    source_kind: string;
    verification_status: string;
  }>(
    `SELECT r.component, r.action, coalesce(r.year_to, r.year_from) AS year, r.source_kind, r.verification_status
     FROM core.renovation_events r
     WHERE r.stage = 'completed' AND r.extent <> 'partial' AND r.verification_status <> 'rejected'
       AND (r.source_kind <> 'user' OR r.verification_status = 'verified')
       AND coalesce(r.year_to, r.year_from) IS NOT NULL
       AND ((r.scope <> 'building' AND (r.fastnum = $1 OR r.listing_id IN (
               SELECT listing_id FROM core.listings WHERE fastnum = $1 AND NOT fixture)))
         OR (r.scope = 'building' AND r.building_id IS NOT NULL AND r.building_id = $2))
     ORDER BY year DESC`,
    [fastnum, row.building_id],
  );
  // Newest record per planner component; verified records win over others.
  const years = new Map<string, ComponentYear>();
  for (const e of events.rows)
    for (const component of plannerComponents(e.component, e.action)) {
      const verified = e.verification_status === "verified";
      const prior = years.get(component);
      if (prior && (prior.verified || !verified)) continue;
      years.set(component, {
        component,
        year: e.year,
        verified,
        source: SOURCE_LABEL[e.source_kind] ?? e.source_kind,
      });
    }
  return {
    fastnum,
    address: row.address_text,
    builtYear: row.building_year ?? row.built_year,
    units: units.slice(0, 100).map((u) => ({
      fastnum: u.fastnum,
      label:
        [u.fepilog, u.address_text].filter(Boolean).join(" · ") || u.fastnum,
      area: u.area_m2,
      type: u.property_type,
    })),
    years: [...years.values()],
  };
}

// --------------------------------------------------------------- assumptions

export async function assumptions(db: Queryable): Promise<Assumption[]> {
  const r = await db.query<{
    component: string;
    life_min: number;
    life_typical: number;
    life_max: number;
    basis: "assumption" | "verified";
    source: string;
    note: string | null;
  }>(
    `SELECT component, life_min, life_typical, life_max, basis, source, note
     FROM core.maintenance_assumptions`,
  );
  return mergeAssumptions(
    r.rows.map((o) => ({
      component: o.component,
      min: o.life_min,
      typical: o.life_typical,
      max: o.life_max,
      basis: o.basis,
      source: o.source,
      ...(o.note ? { note: o.note } : {}),
    })),
  );
}

// Monthly building cost index (Hagstofa VIS13001) as [YYYY-MM, value].
export async function constructionIndex(
  db: Queryable,
): Promise<[string, number][]> {
  const r = await db.query<{ month: string; value: number }>(
    `SELECT to_char(period, 'YYYY-MM') AS month, value FROM core.index_values
     WHERE series_code = 'construction_cost' AND period >= date '2000-01-01' ORDER BY period`,
  );
  return r.rows.map((x) => [x.month, Number(x.value)]);
}
