// The property page overview (§19, D33): which estimate it shows, the
// register checks before valuing, the area index since the last sale and
// the maintenance outlook of the major building parts.
import assert from "node:assert/strict";
import test from "node:test";
import {
  FRESH_DAYS,
  headlineEstimate,
  indexChangeSince,
  maintenanceLevel,
  partOutlook,
  unitSubjectProblem,
  type UnitEstimate,
  priceDevelopment,
} from "../lib/property-overview";

const stored = (on: string, available = true) => ({
  on,
  model: "comparables-v1-index",
  available,
  central: available ? 80e6 : null,
  low: available ? 70e6 : null,
  high: available ? 90e6 : null,
  ppm: available ? 800_000 : null,
  comparables: 30,
  confidence: "moderate" as const,
});
const live = {
  result: {
    central: 82e6,
    low: 72e6,
    high: 92e6,
    ppm: 820_000,
    count: 40,
    confidence: "low",
    timeAdjusted: false,
  },
  reason: null,
} as unknown as UnitEstimate;

test("the overview shows the stored daily estimate while it is recent, else the page's own", () => {
  const recent = headlineEstimate([stored("2026-12-01")], live, "2026-12-22");
  assert.equal(recent?.stored, true);
  assert.equal(recent?.central, 80e6);
  assert.equal(recent?.timeAdjusted, true);
  assert.equal(recent?.on, "2026-12-01");
  // Older than FRESH_DAYS: computed for the page.
  const old = headlineEstimate([stored("2026-11-01")], live, "2026-12-22");
  assert.ok(FRESH_DAYS < 51);
  assert.equal(old?.stored, false);
  assert.equal(old?.central, 82e6);
  assert.equal(old?.on, "2026-12-22");
  // The latest stored row has no estimate: the page's own, if any.
  assert.equal(
    headlineEstimate(
      [stored("2026-12-01"), stored("2026-12-20", false)],
      live,
      "2026-12-22",
    )?.stored,
    false,
  );
  assert.equal(
    headlineEstimate([], { result: null, reason: "x" }, "2026-12-22"),
    null,
  );
});

test("register facts that cannot be valued give a reason", () => {
  const ok = {
    postcode: "108",
    type: "apartment" as const,
    area: 95,
    rooms: 3,
    built: 1965,
    bundle: false,
  };
  assert.equal(unitSubjectProblem(ok, 2026), null);
  assert.match(unitSubjectProblem({ ...ok, type: "other" }, 2026)!, /íbúðir/u);
  assert.match(
    unitSubjectProblem({ ...ok, bundle: true }, 2026)!,
    /fleiri eignir/u,
  );
  assert.match(unitSubjectProblem({ ...ok, rooms: null }, 2026)!, /Herbergja/u);
  assert.match(
    unitSubjectProblem({ ...ok, built: null }, 2026)!,
    /Byggingarár/u,
  );
  assert.match(
    unitSubjectProblem({ ...ok, built: 2030 }, 2026)!,
    /Byggingarár/u,
  );
  assert.match(unitSubjectProblem({ ...ok, area: 5 }, 2026)!, /stærð/u);
});

test("the area index change runs from the sale month to the latest published month", () => {
  const index = new Map([
    ["2024-03", 100],
    ["2026-09", 130],
    ["2026-10", 132],
    ["2026-11", 133],
  ]);
  // On 22 December the latest month treated as published is October.
  const c = indexChangeSince(index, "2024-03-15", "2026-12-22")!;
  assert.equal(c.from, "2024-03");
  assert.equal(c.to, "2026-10");
  assert.ok(Math.abs(c.pct - 32) < 1e-9);
  // Without the index, the sale month or after the latest month: none.
  assert.equal(indexChangeSince(undefined, "2024-03-15", "2026-12-22"), null);
  assert.equal(indexChangeSince(index, "2023-01-10", "2026-12-22"), null);
  assert.equal(indexChangeSince(index, "2026-11-10", "2026-12-22"), null);
});

test("each major part reaches its life from the construction year or the latest renewal", () => {
  const parts = partOutlook(
    [
      { g: "gluggar", last: 2015, life: 40 }, // renewed: due 2055
      { g: "thak", last: 1970, life: 40 }, // due 2010
      { g: "dren", last: 1970, life: 60 }, // due 2030
      { g: "rafmagn", last: 1970, life: 62 }, // due 2032
      { g: "unknown", last: 1970, life: 10 }, // not a major part: dropped
    ],
    1970,
    2026,
  );
  assert.deepEqual(
    parts.map((p) => [p.group, p.due, p.status, p.renewed]),
    [
      ["thak", 2010, "due", false],
      ["gluggar", 2055, "later", true],
      ["dren", 2030, "soon", false],
      ["rafmagn", 2032, "decade", false],
    ],
  );
  assert.equal(maintenanceLevel(parts), "nokkur");
  assert.equal(
    maintenanceLevel(parts.map((p) => ({ ...p, status: "later" as const }))),
    "litil",
  );
  assert.equal(
    maintenanceLevel(parts.map((p) => ({ ...p, status: "due" as const }))),
    "mikil",
  );
});

test("priceDevelopment follows the index from the first sale with an index month", () => {
  const index = new Map([
    ["2020-01", 100],
    ["2020-02", 102],
    ["2020-03", 104],
    ["2021-06", 120],
    ["2026-10", 150],
  ]);
  const sale = (
    id: string,
    date: string,
    price: number,
    extra: Partial<{ area: number; bundle: number; unsuitable: boolean }> = {},
  ) => ({ id, date, price, area: 80, bundle: 0, unsuitable: false, ...extra });
  const d = priceDevelopment(
    [
      sale("c", "2021-06-10", 70e6),
      sale("a", "2019-05-01", 40e6), // no index month: plotted, not the anchor
      sale("b", "2020-02-15", 51e6),
      sale("x", "2020-03-01", 90e6, { bundle: 2 }), // several units: left out
      sale("y", "2020-03-02", 10e6, { unsuitable: true }), // left out
    ],
    index,
    "2026-12-22",
  )!;
  assert.deepEqual(d.anchor, { date: "2020-02-15", price: 51e6 });
  assert.equal(d.to, "2026-10");
  // Months with an index value only, from the anchor's month.
  assert.deepEqual(
    d.line.map((p) => [p.month, Math.round(p.value)]),
    [
      ["2020-02", 51e6],
      ["2020-03", 52e6],
      ["2021-06", 60e6],
      ["2026-10", 75e6],
    ],
  );
  assert.deepEqual(
    d.sales.map((s) => [s.id, s.implied && Math.round(s.implied)]),
    [
      ["a", null],
      ["b", 51e6],
      ["c", 60e6],
    ],
  );
  assert.equal(d.areaChanged, false);
  const resized = priceDevelopment(
    [
      sale("b", "2020-02-15", 51e6),
      sale("c", "2021-06-10", 70e6, { area: 95 }),
    ],
    index,
    "2026-12-22",
  )!;
  assert.equal(resized.areaChanged, true);
  assert.equal(
    priceDevelopment([sale("b", "2020-02-15", 51e6)], undefined, "2026-12-22"),
    null,
  );
  assert.equal(
    priceDevelopment(
      [sale("x", "2020-02-15", 51e6, { bundle: 1 })],
      index,
      "2026-12-22",
    ),
    null,
  );
});
