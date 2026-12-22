// Quarterly and annual price development with the consumer price index
// (§17, lib/explore.ts periodTrend).
import assert from "node:assert/strict";
import test from "node:test";
import { periodTrend } from "../lib/explore";
import type { Sale } from "../lib/types";

let next = 0;
const sale = (date: string, ppm: number): Sale =>
  ({
    id: String(++next),
    date,
    ppm,
    price: ppm * 80,
    area: 80,
    type: "apartment",
  }) as Sale;
const many = (date: string, ppm: number, n: number) =>
  Array.from({ length: n }, () => sale(date, ppm));

test("quarters: median, mean, change, sparse and partial periods", () => {
  const rows = periodTrend(
    [
      ...many("2025-02-10", 500_000, 10),
      ...many("2025-05-10", 550_000, 12),
      ...many("2025-08-10", 600_000, 6), // sparse: no change
      ...many("2025-11-10", 630_000, 3), // too few for a price
    ],
    "quarter",
    "2025-02-01",
    "2025-12-31",
  );
  assert.deepEqual(
    rows.map((r) => [r.period, r.count, r.ppm, r.sparse, r.partial]),
    [
      ["2025-Q1", 10, 500_000, false, true], // starts before 1 February
      ["2025-Q2", 12, 550_000, false, false],
      ["2025-Q3", 6, 600_000, true, false],
      ["2025-Q4", 3, null, true, false],
    ],
  );
  assert.ok(Math.abs(rows[1].change! - 10) < 1e-9);
  assert.equal(rows[2].change, null);
  assert.equal(rows[1].mean, 550_000);
  assert.equal(rows[0].real, null, "no index: no real price");
});

test("years in today's money with the consumer price index", () => {
  const cpi = new Map([
    ["2024-06", 100],
    ["2025-06", 110],
    ["2025-12", 120],
  ]);
  const rows = periodTrend(
    [...many("2024-06-15", 500_000, 10), ...many("2025-06-15", 550_000, 10)],
    "year",
    "2024-01-01",
    "2025-12-31",
    cpi,
  );
  assert.equal(rows[0].real, 600_000); // 500 000 × 120/100
  assert.equal(rows[1].real, 600_000); // 550 000 × 120/110
  assert.ok(Math.abs(rows[1].change! - 10) < 1e-9);
  assert.ok(Math.abs(rows[1].realChange!) < 1e-9, "flat in real terms");
  // A sale month missing from the index takes the nearest month before it.
  const later = periodTrend(
    many("2025-08-15", 550_000, 5),
    "year",
    "2025-01-01",
    "2025-12-31",
    cpi,
  );
  assert.equal(later[0].real, 600_000);
});
