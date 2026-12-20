// Saved maintenance plans, register prefill and assumption overrides against
// PostgreSQL. Synthetic register (Prófunargata, fastnum 91000xx) and users.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import {
  assumptions,
  constructionIndex,
  deletePlan,
  getPlan,
  listPlans,
  registerFacts,
  savePlan,
} from "../../lib/app/maintenance";
import { newBuilding, newProject } from "../../lib/maintenance";
import { DEFAULT_SOURCE } from "../../lib/maintenance-assumptions";
import { MAX_PLANS_PER_USER, PLAN_VERSION } from "../../lib/maintenance-plans";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
let alice = 0,
  bob = 0;

const inputs = (component = "Gler") => ({
  version: PLAN_VERSION,
  building: { ...newBuilding(), units: "3" },
  labels: [],
  scenarios: [{ name: "", projects: [{ ...newProject(), component }] }],
});

before(async () => {
  db = await freshDatabase([]);
  if (!db) return;
  const user = async (email: string) =>
    (
      await db!.query<{ user_id: number }>(
        "INSERT INTO app.users (email, role) VALUES ($1, 'user') RETURNING user_id",
        [email],
      )
    ).rows[0].user_id;
  alice = await user("alice@example.test");
  bob = await user("bob@example.test");
  await db.query(
    "INSERT INTO core.land_parcels (landnr) VALUES ('800001'), ('800002')",
  );
  const building = async (landnr: string) =>
    (
      await db!.query<{ building_id: number }>(
        "INSERT INTO core.buildings (landnr, matshluti, built_year) VALUES ($1, '01', 1966) RETURNING building_id",
        [landnr],
      )
    ).rows[0].building_id;
  const b1 = await building("800001");
  const b2 = await building("800002");
  await db.query(
    `INSERT INTO core.property_units (fastnum, building_id, fepilog, property_type, area_m2, address_text, built_year) VALUES
       ('9100001', $1, '010101', 'apartment', 80, 'Prófunargata 5', 1966),
       ('9100002', $1, '010201', 'apartment', 80, 'Prófunargata 5', 1966),
       ('9100003', $1, '010301', 'apartment', 120, 'Prófunargata 7', 1966),
       ('9100009', $2, '010101', 'house', 150, 'Prófunargata 9', 1980)`,
    [b1, b2],
  );
  const ev = (
    fastnum: string | null,
    buildingId: number | null,
    component: string,
    action: string,
    scope: string,
    extent: string,
    year: number,
    stage = "completed",
    status = "unverified",
  ) =>
    db!.query(
      `INSERT INTO core.renovation_events (source_kind, source_ref, fastnum, building_id, component, action, scope, stage, extent,
         year_from, year_to, confidence, verification_status)
       VALUES ('manual', $1, $2, $3, $4, $5, $6, $7, $8, $9, $9, 'high', $10)`,
      [
        `t-${component}-${fastnum}-${year}-${stage}`,
        fastnum,
        buildingId,
        component,
        action,
        scope,
        stage,
        extent,
        year,
        status,
      ],
    );
  await ev(null, b1, "covering", "replacement", "building", "full", 2019); // whole roof
  await ev(null, b1, "roof", "painting", "building", "unknown", 2023); // painting ≠ new roof
  await ev("9100002", b1, "kitchen", "replacement", "unit", "full", 2021); // another flat
  await ev("9100001", b1, "bathroom", "replacement", "unit", "full", 2018);
  await ev("9100001", b1, "windows", "replacement", "unit", "partial", 2020); // partial: ignored
  await ev(null, b1, "glass", "replacement", "building", "unknown", 2016);
  await ev(
    null,
    b1,
    "glass",
    "replacement",
    "building",
    "unknown",
    2012,
    "completed",
    "verified",
  );
  await ev(
    null,
    b1,
    "drainage",
    "replacement",
    "building",
    "full",
    2030,
    "planned",
  ); // not done
  await ev(
    null,
    b1,
    "sewer",
    "replacement",
    "building",
    "full",
    2015,
    "completed",
    "rejected",
  );
  await db.query(
    `INSERT INTO core.index_values (series_code, period, value) VALUES
       ('construction_cost', '2024-06-01', 180.5), ('construction_cost', '2026-11-01', 200.1),
       ('cpi', '2026-11-01', 696.6)`,
  );
});
after(async () => {
  await db?.end();
});

test("plans are private: listed, opened, renamed and deleted only by their owner", async (t) => {
  if (!db) return t.skip("no database");
  const id = await savePlan(db, alice, {
    name: "Húsfélagið",
    fastnum: "9100001",
    inputs: inputs(),
  });
  assert.equal((await listPlans(db, alice))[0].address, "Prófunargata 5");
  assert.deepEqual(await listPlans(db, bob), []);
  assert.equal(await getPlan(db, bob, id), null);
  assert.equal(
    (await getPlan(db, alice, id))?.inputs.scenarios[0].projects[0].component,
    "Gler",
  );
  // Bob cannot overwrite or delete Alice's plan by guessing its id.
  await assert.rejects(
    savePlan(db, bob, {
      planId: id,
      name: "Yfirtekið",
      inputs: inputs("Dren"),
    }),
    /fannst ekki/u,
  );
  assert.equal(await deletePlan(db, bob, id), false);
  assert.equal((await getPlan(db, alice, id))?.name, "Húsfélagið");
  // Updating keeps the id; names are unique per user, case-insensitively.
  assert.equal(
    await savePlan(db, alice, {
      planId: id,
      name: "Húsfélagið 2027",
      inputs: inputs("Dren"),
    }),
    id,
  );
  await savePlan(db, alice, { name: "Önnur leið", inputs: inputs() });
  await assert.rejects(
    savePlan(db, alice, { name: "húsfélagið 2027", inputs: inputs() }),
    /þegar áætlun/u,
  );
  await savePlan(db, bob, { name: "Húsfélagið 2027", inputs: inputs() }); // same name, other user
  assert.equal((await listPlans(db, alice)).length, 2);
  assert.equal(await deletePlan(db, alice, id), true);
  assert.equal(await getPlan(db, alice, id), null);
});

test("plans are validated and bounded before they reach the database", async (t) => {
  if (!db) return t.skip("no database");
  await assert.rejects(
    savePlan(db, alice, { name: "", inputs: inputs() }),
    /heiti/u,
  );
  await assert.rejects(
    savePlan(db, alice, { name: "Ógilt", inputs: { version: 9 } }),
    /útgáfa/u,
  );
  // An invalid fastnum is stored as none rather than trusted.
  const id = await savePlan(db, alice, {
    name: "Án eignar",
    fastnum: "12'; drop",
    inputs: inputs(),
  });
  assert.equal((await getPlan(db, alice, id))?.fastnum, null);
  // The database refuses oversized worksheets even if the code did not.
  await assert.rejects(
    db.query(
      "INSERT INTO app.maintenance_plans (user_id, name, inputs) VALUES ($1, 'Stórt', $2::jsonb)",
      [alice, JSON.stringify({ x: "y".repeat(270_000) })],
    ),
    /maintenance_plans_inputs_size/u,
  );
  const have = (await listPlans(db, bob)).length;
  for (let i = have; i < MAX_PLANS_PER_USER; i++)
    await savePlan(db, bob, { name: `Áætlun ${i}`, inputs: inputs() });
  await assert.rejects(
    savePlan(db, bob, { name: "Einni of mikið", inputs: inputs() }),
    /Hámark/u,
  );
});

test("register facts: units of the same building, built year and only applicable renovation years", async (t) => {
  if (!db) return t.skip("no database");
  const facts = await registerFacts(db, "9100001");
  assert.ok(facts);
  assert.equal(facts.builtYear, 1966);
  assert.deepEqual(
    facts.units.map((u) => [u.fastnum, u.label, u.area]),
    [
      ["9100001", "010101 · Prófunargata 5", 80],
      ["9100002", "010201 · Prófunargata 5", 80],
      ["9100003", "010301 · Prófunargata 7", 120],
    ],
  );
  const years = Object.fromEntries(facts.years.map((y) => [y.component, y]));
  assert.equal(years["Þakklæðning"].year, 2019);
  assert.equal(years["Baðherbergi"].year, 2018);
  assert.equal(years["Eldhús"], undefined, "another flat's kitchen");
  assert.equal(years["Gluggakarmar"], undefined, "partial window work");
  assert.equal(years["Dren"], undefined, "planned, not done");
  assert.equal(years["Skolplagnir"], undefined, "rejected record");
  // A verified record wins over a newer unverified one.
  assert.deepEqual([years["Gler"].year, years["Gler"].verified], [2012, true]);
  assert.equal(years["Gler"].source, "handskráð");
  // The neighbouring flat sees the building's roof but not this flat's bathroom.
  const other = await registerFacts(db, "9100002");
  const otherYears = new Set(other!.years.map((y) => y.component));
  assert.ok(otherYears.has("Þakklæðning") && otherYears.has("Eldhús"));
  assert.ok(!otherYears.has("Baðherbergi"));
  assert.equal((await registerFacts(db, "9100009"))!.units.length, 1);
  assert.equal(await registerFacts(db, "9199999"), null);
  assert.equal(await registerFacts(db, "abc"), null);
});

test("assumption overrides replace defaults; the building cost index is served monthly", async (t) => {
  if (!db) return t.skip("no database");
  const before = await assumptions(db);
  assert.equal(
    before.find((a) => a.component === "Gler")?.source,
    DEFAULT_SOURCE,
  );
  await db.query(
    `INSERT INTO core.maintenance_assumptions (component, life_min, life_typical, life_max, basis, source)
     VALUES ('Gler', 25, 30, 40, 'verified', 'Prófunarheimild')`,
  );
  await assert.rejects(
    db.query(
      `INSERT INTO core.maintenance_assumptions (component, life_min, life_typical, life_max, source)
       VALUES ('Dren', 50, 40, 60, 'Röng röð')`,
    ),
  );
  const after = await assumptions(db);
  assert.equal(after.length, before.length);
  assert.deepEqual(
    after.find((a) => a.component === "Gler"),
    {
      component: "Gler",
      min: 25,
      typical: 30,
      max: 40,
      basis: "verified",
      source: "Prófunarheimild",
    },
  );
  assert.deepEqual(await constructionIndex(db), [
    ["2024-06", 180.5],
    ["2026-11", 200.1],
  ]);
});

test("administrator edits of assumptions are audited and can be reset", async (t) => {
  if (!db) return t.skip("no database");
  const { resetAssumption, updateAssumption } =
    await import("../../lib/admin/operations");
  const edit = {
    component: "Þakrennur",
    min: "25",
    typical: "30",
    max: "45",
    basis: "assumption",
    source: "Prófun",
    note: "",
  };
  await updateAssumption(db, alice, edit);
  await updateAssumption(db, alice, { ...edit, typical: "35" });
  await assert.rejects(updateAssumption(db, alice, { ...edit, min: "50" }));
  const merged = await assumptions(db);
  assert.equal(merged.find((a) => a.component === "Þakrennur")?.typical, 35);
  const log = await db.query(
    "SELECT action, detail FROM app.audit_log WHERE entity_key = 'Þakrennur' ORDER BY audit_id",
  );
  assert.deepEqual(
    log.rows.map((r) => r.action),
    ["maintenance_assumption_changed", "maintenance_assumption_changed"],
  );
  assert.equal(log.rows[0].detail.from, null);
  assert.equal(log.rows[1].detail.from.life_typical, 30);
  assert.equal(await resetAssumption(db, alice, "Þakrennur"), true);
  assert.equal(await resetAssumption(db, alice, "Þakrennur"), false);
  assert.equal(
    (await assumptions(db)).find((a) => a.component === "Þakrennur")?.source,
    DEFAULT_SOURCE,
  );
});
