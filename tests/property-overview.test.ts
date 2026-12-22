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
