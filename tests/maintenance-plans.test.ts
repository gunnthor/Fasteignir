import test from "node:test";
import assert from "node:assert/strict";
import { forecast, newBuilding, newProject } from "../lib/maintenance";
import {
  DEFAULT_ASSUMPTIONS,
  DEFAULT_SOURCE,
  mergeAssumptions,
  RENOVATION_TO_PLANNER,
} from "../lib/maintenance-assumptions";
import { componentGroups } from "../lib/maintenance";
import {
  areaShares,
  indexPair,
  parsePlanInputs,
  parsePlanName,
  PLAN_VERSION,
} from "../lib/maintenance-plans";

const valid = () => ({
  version: PLAN_VERSION,
  building: { ...newBuilding(), units: "2", owned: ["40", "60"] },
  labels: ["0101 · Prófunargata 1", "0201 · Prófunargata 1"],
  scenarios: [
    { name: "Leið A", projects: [{ ...newProject(), component: "Gler" }] },
  ],
});

test("a saved plan round-trips unchanged, including unfinished input strings", () => {
  const plan = valid();
  plan.scenarios[0].projects[0].expected = "1.2"; // unfinished, still kept
  const parsed = parsePlanInputs(JSON.parse(JSON.stringify(plan)));
  assert.deepEqual(parsed, plan);
});

test("plan validation drops unknown fields and defaults missing ones", () => {
  const raw = valid() as Record<string, unknown>;
  raw.evil = "<script>";
  (raw.scenarios as { projects: Record<string, unknown>[] }[])[0].projects[0] =
    { component: "Dren", extra: 1, condition: "nonsense", allocation: "x" };
  const parsed = parsePlanInputs(raw);
  assert.equal("evil" in parsed, false);
  const p = parsed.scenarios[0].projects[0];
  assert.equal("extra" in p, false);
  assert.equal(p.component, "Dren");
  assert.equal(p.condition, "unknown");
  assert.equal(p.allocation, "equal");
  assert.equal(p.months, newProject().months);
});

test("plan validation rejects wrong types, versions and oversized content", () => {
  const cases: [string, (p: ReturnType<typeof valid>) => unknown][] = [
    ["version", (p) => ({ ...p, version: 2 })],
    ["no scenarios", (p) => ({ ...p, scenarios: [] })],
    [
      "four scenarios",
      (p) => ({ ...p, scenarios: Array(4).fill(p.scenarios[0]) }),
    ],
    ["number field", (p) => ({ ...p, building: { ...p.building, units: 7 } })],
    [
      "long text",
      (p) => ({
        ...p,
        scenarios: [{ name: "x", projects: [{ scope: "x".repeat(141) }] }],
      }),
    ],
    [
      "too many projects",
      (p) => ({
        ...p,
        scenarios: [{ name: "", projects: Array(51).fill({}) }],
      }),
    ],
    [
      "too many units",
      (p) => ({
        ...p,
        building: { ...p.building, owned: Array(101).fill("1") },
      }),
    ],
    ["not an object", () => "plan"],
  ];
  for (const [label, make] of cases)
    assert.throws(() => parsePlanInputs(make(valid())), Error, label);
  assert.equal(parsePlanName("  Húsfélagið   2027 "), "Húsfélagið 2027");
  assert.throws(() => parsePlanName("   "));
  assert.throws(() => parsePlanName("x".repeat(81)));
});

test("area shares have at most four decimals and add up to exactly 100 %", () => {
  const shares = areaShares([95.4, 95.4, 112.1, 64.3, 64.3, 88, 121.7])!;
  assert.equal(shares.length, 7);
  const total = shares
    .map((s) => Math.round(Number(s.replace(",", ".")) * 10_000))
    .reduce((a, b) => a + b, 0);
  assert.equal(total, 1_000_000);
  for (const s of shares) assert.match(s, /^\d+(,\d{1,4})?$/u);
  assert.deepEqual(areaShares([50, 50]), ["50", "50"]);
  assert.deepEqual(areaShares([1, 1, 1]), ["33,3334", "33,3333", "33,3333"]);
  assert.equal(areaShares([50, 0]), null);
  assert.equal(areaShares([]), null);
  // The shares are accepted by the planner's ownership allocation.
  const plan = forecast(
    { ...newBuilding(), units: "3", owned: areaShares([1, 1, 1])! },
    [
      {
        ...newProject(),
        component: "Dren",
        start: "2026-12",
        expected: "100",
        allocation: "owned",
      },
    ],
    "2026-12",
  );
  assert.deepEqual(plan.units, [34, 33, 33]);
});

test("assumptions are labelled, ordered and overridable one component at a time", () => {
  const planner = new Set(Object.values(componentGroups).flat());
  for (const a of DEFAULT_ASSUMPTIONS) {
    assert.ok(planner.has(a.component), a.component);
    assert.ok(a.min <= a.typical && a.typical <= a.max, a.component);
    assert.equal(a.basis, "assumption");
    assert.equal(a.source, DEFAULT_SOURCE);
  }
  for (const targets of Object.values(RENOVATION_TO_PLANNER))
    for (const t of targets ?? []) assert.ok(planner.has(t), t);
  // Glass is never mapped to frames, painting never to a roof covering.
  assert.deepEqual(RENOVATION_TO_PLANNER.glass, ["Gler"]);
  const merged = mergeAssumptions([
    {
      component: "Gler",
      min: 25,
      typical: 30,
      max: 40,
      basis: "verified",
      source: "Prófunarheimild",
    },
    {
      component: "Dren",
      min: 50,
      typical: 40,
      max: 60,
      basis: "verified",
      source: "Röng röð",
    },
  ]);
  assert.equal(merged.length, DEFAULT_ASSUMPTIONS.length);
  assert.equal(
    merged.find((a) => a.component === "Gler")?.source,
    "Prófunarheimild",
  );
  assert.equal(
    merged.find((a) => a.component === "Dren")?.source,
    DEFAULT_SOURCE,
  );
});

test("index pair uses the price month and the latest month, never a future month", () => {
  const series: [string, number][] = [
    ["2020-01", 150.1],
    ["2024-06", 180.12345],
    ["2026-11", 200],
  ];
  assert.deepEqual(indexPair(series, "2024-06"), {
    from: "180,123",
    to: "200",
    latestMonth: "2026-11",
  });
  assert.equal(indexPair(series, "2023-01"), null);
  assert.equal(indexPair(series, ""), null);
  assert.equal(indexPair([], "2024-06"), null);
});

test("administrator assumption edits are validated", async () => {
  const { parseAssumption } = await import("../lib/admin/rules");
  const base = {
    component: "Gler",
    min: "20",
    typical: "25",
    max: "35",
    basis: "verified",
    source: "Heimild X",
    note: "",
  };
  const ok = parseAssumption(base);
  assert.ok(ok.ok && ok.value.basis === "verified" && ok.value.note === null);
  for (const bad of [
    { component: "Vinnupallar" }, // no default to override
    { min: "30" }, // min > typical
    { max: "201" },
    { typical: "2,5" },
    { source: " " },
    { note: "x".repeat(501) },
  ])
    assert.equal(
      parseAssumption({ ...base, ...bad }).ok,
      false,
      JSON.stringify(bad),
    );
  const other = parseAssumption({ ...base, basis: "anything" });
  assert.ok(other.ok && other.value.basis === "assumption");
});
