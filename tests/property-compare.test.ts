// Property comparison (§16): id parsing, ownership cost arithmetic without
// double counting, monthly savings, difference marks, quote comparison.
import assert from "node:assert/strict";
import { test } from "node:test";
import { compareQuotes, type PropertyRecordRow } from "../lib/app/records";
import {
  annualRate,
  marks,
  monthlySavings,
  ownershipCost,
  parseCompareIds,
  parseCostInputs,
} from "../lib/property-compare";

test("comparison ids: repeated or comma separated, deduplicated, at most five", () => {
  assert.deepEqual(parseCompareIds(["2000001", "2000002, 2000003", ""]), {
    ids: ["2000001", "2000002", "2000003"],
  });
  assert.deepEqual(parseCompareIds("2000001,2000001"), { ids: ["2000001"] });
  assert.deepEqual(parseCompareIds(undefined), { ids: [] });
  assert.ok("error" in parseCompareIds("200001"));
  assert.ok("error" in parseCompareIds("2000001,<script>"));
  const six = Array.from({ length: 6 }, (_, i) => String(2000001 + i));
  assert.match(
    (parseCompareIds(six) as { error: string }).error,
    /mest 5 eignir/u,
  );
});

test("ownership cost adds offer, renovation and ten years once", () => {
  const base = {
    offer: 80_000_000,
    immediate: 3_000_000,
    five: 1_200_000,
    ten: 2_400_000,
    offerReflectsRenovation: false,
  };
  const r = ownershipCost(base);
  assert.equal(r.total, 85_400_000);
  assert.equal(r.renovationCounted, 3_000_000);
  assert.equal(r.monthlyMaintenance, Math.round(5_400_000 / 120));
  // The five-year figure is inside the ten-year one: never added on top.
  assert.equal(ownershipCost({ ...base, five: 9_999_999 }).total, 85_400_000);
  // An offer already lowered for the renovation does not count it again.
  const reflected = ownershipCost({ ...base, offerReflectsRenovation: true });
  assert.equal(reflected.total, 82_400_000);
  assert.equal(reflected.renovationCounted, 0);
  // Missing figures give no total, and say what is missing.
  const partial = ownershipCost({ ...base, offer: null, ten: null });
  assert.equal(partial.total, null);
  assert.deepEqual(partial.missing, ["kauptilboð", "viðhald næstu 10 ár"]);
});

test("cost inputs are validated and unknown properties dropped", () => {
  const ids = ["2000001", "2000002"];
  assert.deepEqual(
    parseCostInputs(
      {
        "2000001": { offer: "79.900.000", ten: 1000, extra: "x" },
        "9999999": { offer: 1 },
      },
      ids,
    ),
    {
      "2000001": {
        offer: 79_900_000,
        immediate: null,
        five: null,
        ten: 1000,
        offerReflectsRenovation: false,
      },
    },
  );
  assert.throws(
    () => parseCostInputs({ "2000001": { offer: -5 } }, ids),
    /Kauptilboð/u,
  );
  assert.throws(
    () => parseCostInputs({ "2000001": { five: 10, ten: 5 } }, ids),
    /10 ára/u,
  );
  assert.deepEqual(parseCostInputs([1, 2], ids), {});
});

test("monthly savings are against the most expensive known maintenance", () => {
  const r = (m: number | null) =>
    m === null
      ? null
      : {
          acquisition: 1,
          renovationCounted: 0,
          maintenanceTen: m * 120,
          total: 1,
          monthlyMaintenance: m,
          missing: [],
        };
  assert.deepEqual(monthlySavings([r(50_000), r(20_000), null]), [
    0,
    30_000,
    null,
  ]);
  assert.deepEqual(monthlySavings([r(50_000), null]), [null, null]);
});

test("marks only meaningful differences", () => {
  assert.deepEqual(marks([100, 104, null], { share: 0.05 }), [
    null,
    null,
    null,
  ]);
  assert.deepEqual(marks([100, 120, 110], { share: 0.05 }), [
    "low",
    "high",
    null,
  ]);
  assert.deepEqual(marks([1966, 1972], { absolute: 10 }), [null, null]);
  assert.deepEqual(marks([1966, 2005, 1966], { absolute: 10 }), [
    "low",
    "high",
    "low",
  ]);
  assert.deepEqual(marks([5, null]), [null, null]);
});

test("annual rate", () => {
  assert.equal(annualRate(100, 121, 2)!.toFixed(6), "10.000000");
  assert.equal(annualRate(100, 121, 0.2), null);
  assert.equal(annualRate(0, 121, 2), null);
});

test("quotes for the same work are compared from the cheapest open one", () => {
  const q = (
    id: number,
    amount: number | null,
    extra: Partial<PropertyRecordRow> = {},
  ): PropertyRecordRow => ({
    record_id: id,
    user_property_id: 1,
    kind: "quote",
    title: "Tilboð",
    component: "Gluggar",
    happened_on: null,
    amount_isk: amount,
    status: "planned",
    contractor: `Verktaki ${id}`,
    notes: null,
    ...extra,
  });
  const groups = compareQuotes([
    q(1, 4_000_000),
    q(2, 3_000_000, { status: "declined" }),
    q(3, 3_600_000, { component: " gluggar " }),
    q(4, null),
    q(5, 900_000, { component: "Þak" }), // a single quote: not compared
    q(6, 1, { kind: "renovation" }),
  ]);
  assert.equal(groups.length, 1);
  const [g] = groups;
  assert.equal(g.lowest, 3_600_000);
  assert.deepEqual(
    g.quotes.map((x) => [x.row.record_id, x.diff]),
    [
      [3, 0],
      [1, 400_000],
      [4, null],
      [2, -600_000],
    ],
  );
  assert.equal(g.quotes[1].diffPct!.toFixed(2), "11.11");
});
