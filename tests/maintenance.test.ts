import test from "node:test";
import assert from "node:assert/strict";
import {
  allocateKr,
  forecast,
  newBuilding,
  newProject,
  parseKr,
  type Project,
} from "../lib/maintenance";

const now = "2026-12";
const house = newBuilding();
const job = (overrides: Partial<Project> = {}): Project => ({
  ...newProject(),
  component: "Gler",
  start: now,
  expected: "1.000",
  ...overrides,
});
const total = (numbers: number[]) => numbers.reduce((a, b) => a + b, 0);

test("whole krónur use Icelandic punctuation and reject ambiguous input", () => {
  assert.equal(parseKr("10.001.000", "Verð"), 10_001_000);
  for (const raw of [
    "1000.00",
    "1,1",
    "1.0.000",
    "-1",
    "",
    "1e3",
    "9007199254740992",
  ])
    assert.throws(() => parseKr(raw, "Verð"));
  assert.throws(() =>
    forecast(
      house,
      [job({ expected: "9007199254740991", quantity: "2" })],
      now,
    ),
  );
  assert.deepEqual(allocateKr(5, [1, 1, 1]), [2, 2, 1]);
  assert.deepEqual(allocateKr(11, [0, 1, 1]), [0, 6, 5]);
  assert.deepEqual(
    allocateKr(9_007_199_254_740_991, [3, 1]),
    [6_755_399_441_055_743, 2_251_799_813_685_248],
  );
  assert.throws(() => allocateKr(100, [-1, 2]));
  assert.throws(() => allocateKr(100, [0, 0]));
});

test("installation and replacement affect remaining life, a repair does not reset it", () => {
  const p = job({
    auto: true,
    installed: "1966",
    replaced: "2015",
    repaired: "2023",
    minimum: "10",
    typical: "15",
    maximum: "20",
  });
  const plan = forecast(house, [p], now);
  const j = plan.jobs[0];
  assert.equal(j.earliest, 0);
  assert.equal(j.remaining, 4);
  assert.equal(j.latest, 9);
  assert.equal(j.first, "2030-12");
  assert.equal(j.color, "yellow");
  assert.equal(plan.five, 1000);
  assert.equal(plan.today, 0);
  const old = forecast(house, [{ ...p, replaced: "" }], now);
  assert.equal(old.today, 1000);
  assert.equal(old.jobs[0].color, "orange");
  assert.equal(
    forecast(house, [{ ...p, condition: "confirmed" }], now).jobs[0].color,
    "red",
  );
  assert.equal(
    forecast(house, [{ ...p, minimum: "", typical: "18" }], now).jobs[0].color,
    "green",
  );
  for (const fields of [
    { minimum: "21" },
    { maximum: "12" },
    { installed: "2028" },
    { installed: "2022" },
    { repaired: "2027" },
  ])
    assert.throws(() => forecast(house, [{ ...p, ...fields }], now));
});

test("unknown life or price stays unknown and incomplete work is counted", () => {
  const result = forecast(
    house,
    [
      job({ auto: true, installed: "1966" }),
      job({ component: "Dren", expected: "" }),
      job({ component: "Þakvirki", start: "", condition: "inspect" }),
    ],
    now,
  );
  assert.equal(result.incomplete, 3);
  assert.equal(result.jobs[0].remaining, null);
  assert.equal(result.jobs[0].first, null);
  assert.equal(result.jobs[0].color, "grey");
  assert.equal(result.jobs[1].today, null);
  assert.equal(result.jobs[2].color, "orange");
  assert.equal(result.cash.rows.length, 0);
});

test("index, custom VAT, reserve and full years of growth are applied once, with one rounding", () => {
  const config = { ...house, reserve: "10", growth: "5" };
  const p = job({
    low: "500",
    high: "1250",
    vat: "24",
    quantity: "12,25",
    fromIndex: "100,2",
    toIndex: "120,24",
    start: "2028-12",
  });
  const price = (unit: number, years: number) =>
    Math.round(unit * 12.25 * 1.2 * 1.24 * 1.1 * 1.05 ** years);
  const main = forecast(config, [p], now);
  assert.equal(main.jobs[0].today, price(1000, 0));
  assert.equal(main.initial, price(1000, 2));
  assert.equal(main.low, price(500, 2));
  assert.equal(main.high, price(1250, 2));
  assert.equal(forecast(config, [p], now, "high").twenty, main.high);
  assert.equal(forecast(config, [p], now, "low").twenty, main.low);
  assert.equal(
    forecast(config, [{ ...p, start: "2027-11" }], now).initial,
    price(1000, 0),
  );
  assert.equal(
    forecast(house, [job({ expected: "1", quantity: "0,5" })], now).initial,
    1,
  );
  assert.throws(() => forecast(config, [{ ...p, fromIndex: "" }], now));
  assert.throws(() => forecast(config, [{ ...p, toIndex: "0" }], now));
  assert.throws(() => forecast(config, [{ ...p, low: "1001" }], now));
  assert.throws(() => forecast(config, [{ ...p, vat: "101" }], now));
  assert.throws(() => forecast(config, [{ ...p, start: "2026-11" }], now));
});

test("rolling periods exclude their end month, include later cash payments and do not assume repeats", () => {
  const plan = forecast(
    house,
    [
      job({ repeat: "5" }),
      job({ component: "Dren", start: "2046-11", months: "8" }),
      job({ component: "Flasningar", start: "2046-12" }),
    ],
    now,
  );
  assert.equal(plan.today, 1000);
  assert.equal(plan.initial, 2000);
  assert.equal(plan.five, 1000);
  assert.equal(plan.ten, 2000);
  assert.equal(plan.twenty, 5000);
  assert.equal(plan.annual[19].end, "2046-11");
  assert.equal(plan.cash.rows.at(-1)?.month, "2047-06");
  assert.equal(plan.cash.rows.at(-1)?.gross, 125);
  assert.equal(plan.incomplete, 0);
});

test("per-project rules allow ownership, common shares, custom, selected and private work", () => {
  const config = {
    ...house,
    units: "3",
    owned: ["20", "20", "60"],
    common: ["25", "25", "50"],
  };
  const result = forecast(
    config,
    [
      job({ allocation: "owned" }),
      job({ allocation: "common", component: "Dren" }),
      job({
        allocation: "custom",
        custom: ["100", "0", "0"],
        component: "Svalasteypa",
      }),
      job({
        allocation: "selected",
        selected: [true, true, false],
        component: "Flasningar",
      }),
      job({ allocation: "individual", individual: "3", component: "Eldhús" }),
    ],
    now,
  );
  assert.deepEqual(result.units, [1950, 950, 2100]);
  assert.deepEqual(result.cash.extra, result.units);
  const funded = forecast(
    { ...config, fund: "6.000" },
    [
      job({ allocation: "individual", individual: "2" }),
      job({ component: "Dren" }),
      job({ component: "Svalasteypa", useFund: false }),
    ],
    now,
  );
  assert.deepEqual(funded.cash.extra, [334, 1333, 333]);
  assert.equal(funded.cash.balance, 5000);
  assert.equal(funded.cash.used, 1000);
  for (const custom of [
    ["50", "50"],
    ["25", "10", "15"],
    ["100", "1", "1"],
    ["30", "40", "-10"],
  ])
    assert.throws(() =>
      forecast(config, [job({ allocation: "custom", custom })], now),
    );
  assert.throws(() =>
    forecast(config, [job({ allocation: "individual", individual: "4" })], now),
  );
  assert.throws(() => forecast(config, [job({ allocation: "selected" })], now));
  assert.throws(() => forecast(config, [job({ months: "0" })], now));
  assert.throws(() => forecast(config, [job(), job({ scope: "   " })], now));
});

test("shared fund credits are capped, charged once and apportioned in each payment month", () => {
  const config = { ...house, units: "2", monthly: "100", fund: "150" };
  const result = forecast(
    config,
    [
      job({ months: "2", start: "2027-01" }),
      job({ component: "Dren", expected: "200", start: "2027-01" }),
    ],
    now,
  );
  assert.deepEqual(
    result.cash.rows.map((r) => r.draw),
    [0, 350, 100],
  );
  assert.deepEqual(
    result.cash.rows.map((r) => r.balance),
    [250, 0, 0],
  );
  assert.deepEqual(
    result.cash.rows.map((r) => r.gross),
    [0, 700, 500],
  );
  assert.deepEqual(result.cash.extra, [375, 375]);
  assert.equal(result.cash.total, 750);
  assert.equal(result.cash.savings, 250);
  assert.equal(
    forecast(house, [job(), job({ component: "Dren", start: "2030-12" })], now)
      .cash.savings,
    1000,
  );
});

// Synthetic quote amounts and intervals. No property identifier or private data.
test("seven apartments, three alternative exterior scopes, eight reconciled installments", () => {
  const config = {
    ...house,
    units: "7",
    owned: ["10", "11", "12", "13", "14", "15", "25"],
  };
  const scenarios = [
    ["Sprunguviðgerðir og málun", "5000003", "5"],
    ["Heilmúrun", "13000001", "15"],
    ["Múrhúð og staðbundin viðgerð", "9000007", "10"],
  ];
  for (const [scope, expected, repeat] of scenarios) {
    const work = job({
      component: "Útveggir úr steinsteypu",
      scope,
      expected,
      months: "8",
      repeat,
      allocation: "owned",
    });
    const plan = forecast(config, [work], now);
    assert.equal(plan.initial, Number(expected));
    assert.equal(plan.ten, plan.initial * Math.ceil(10 / Number(repeat)));
    assert.equal(plan.twenty, plan.initial * Math.ceil(20 / Number(repeat)));
    const first = plan.cash.rows.slice(0, 8);
    assert.equal(total(first.map((r) => r.total)), plan.initial);
    assert.deepEqual(
      plan.units.map((_, i) => total(first.map((r) => r.required[i]))),
      allocateKr(plan.initial, [10, 11, 12, 13, 14, 15, 25]),
    );
    assert.ok(
      Math.max(...first.map((r) => r.total)) -
        Math.min(...first.map((r) => r.total)) <=
        1,
    );
  }
});

test("varied payment lengths and incomparable unit counts reconcile every króna", () => {
  for (const n of [1, 5, 7, 25])
    for (const months of [1, 7, 13, 60])
      for (const expected of ["0", "1", "11", "3456789123"]) {
        const plan = forecast(
          { ...house, units: String(n), monthly: "23", fund: "101" },
          [job({ expected, months: String(months) })],
          now,
        );
        const payments = plan.cash.rows.map((r) => r.gross);
        assert.equal(total(payments), Number(expected));
        assert.ok(Math.max(...payments) - Math.min(...payments) <= 1);
        assert.equal(total(plan.cash.extra) + plan.cash.used, plan.twenty);
        for (const row of plan.cash.rows)
          assert.equal(total(row.required) + row.draw, row.gross);
      }
});
