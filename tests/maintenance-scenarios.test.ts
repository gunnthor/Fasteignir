// MASTER_PROMPT §13.5: a seven-flat building from 1966 comparing three
// exterior approaches. All amounts, shares and intervals are SYNTHETIC test
// values chosen for arithmetic, not prices or facts about any real building.
import test from "node:test";
import assert from "node:assert/strict";
import {
  allocateKr,
  forecast,
  newBuilding,
  newProject,
  type Project,
} from "../lib/maintenance";
import { areaShares } from "../lib/maintenance-plans";

const now = "2027-01";
const areas = [95, 95, 110, 64, 64, 88, 120];
const building = {
  ...newBuilding(),
  units: "7",
  owned: areaShares(areas)!,
  fund: "2.000.000",
  monthly: "70.000",
  reserve: "10",
};
const work = (p: Partial<Project>): Project => ({
  ...newProject(),
  start: "2027-05",
  months: "8",
  allocation: "owned",
  ...p,
});
// Scaffolding is shared work: entered once per scenario, never per project.
const scaffold = work({ component: "Vinnupallar", expected: "3.000.000" });
const scenarios = {
  A: [
    scaffold,
    work({
      component: "Sprungur",
      scope: "Staðbundnar viðgerðir",
      expected: "4.000.000",
      repeat: "8",
    }),
    work({ component: "Málun utanhúss", expected: "5.000.000", repeat: "8" }),
  ],
  B: [
    scaffold,
    work({
      component: "Múrhúð",
      scope: "Allar hliðar",
      expected: "18.000.000",
    }),
    work({
      component: "Málun utanhúss",
      expected: "5.000.000",
      start: "2037-05",
    }),
  ],
  C: [
    scaffold,
    work({
      component: "Múrhúð",
      scope: "Suður- og vesturhlið",
      expected: "10.000.000",
    }),
    work({
      component: "Sprungur",
      scope: "Norður- og austurhlið",
      expected: "2.000.000",
      repeat: "8",
    }),
    work({ component: "Málun utanhúss", expected: "5.000.000", repeat: "10" }),
  ],
};

test("three exterior approaches: costs, intervals, flat shares and eight monthly payments reconcile", () => {
  const results = Object.fromEntries(
    Object.entries(scenarios).map(([k, projects]) => [
      k,
      forecast(building, projects, now),
    ]),
  );
  const { A, B, C } = results;
  // Initial outlay is highest for full rendering, lowest for local repairs.
  assert.ok(B.initial > C.initial && C.initial > A.initial);
  // Local repairs recur: by 20 years they cost more than their first round.
  assert.ok(A.twenty > A.initial * 2);
  assert.equal(B.twenty, B.initial); // repaint in 2037 is part of the initial set
  for (const plan of [A, B, C]) {
    // The reserve (10 %) is applied once to every event.
    assert.equal(plan.initial % 11, 0);
    // Every króna is assigned to a flat and covered by fund or payments.
    assert.equal(
      plan.units.reduce((a, b) => a + b, 0),
      plan.twenty,
    );
    assert.equal(plan.cash.total + plan.cash.used, plan.twenty);
    // Each of the eight payment months reconciles: payments plus the fund
    // draw equal the month's gross charge.
    const first = plan.cash.rows.slice(4, 12);
    assert.equal(first.length, 8);
    for (const row of first) assert.equal(row.total + row.draw, row.gross);
  }
  // Flat shares follow floor area through the rounded percentage strings.
  const shares = building.owned.map((s) =>
    Math.round(Number(s.replace(",", ".")) * 10_000),
  );
  assert.deepEqual(
    forecast(building, [scaffold], now).units,
    allocateKr(3_300_000, shares),
  );
});

test("scenario C counts shared scaffolding once and keeps flat-level work private", () => {
  const withKitchen = forecast(
    building,
    [
      ...scenarios.C,
      work({
        component: "Eldhús",
        allocation: "individual",
        individual: "3",
        expected: "2.500.000",
        months: "1",
      }),
    ],
    now,
  );
  const base = forecast(building, scenarios.C, now);
  const kitchen = 2_750_000; // with the 10 % reserve
  assert.equal(withKitchen.twenty - base.twenty, kitchen);
  assert.equal(withKitchen.units[2] - base.units[2], kitchen);
  // The private kitchen is never paid from the shared fund.
  assert.equal(withKitchen.cash.used, base.cash.used);
  assert.throws(
    () => forecast(building, [...scenarios.C, scaffold], now),
    /Sami verkþáttur/u,
  );
});
