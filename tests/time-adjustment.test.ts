// Index-based time adjustment of comparable sales (synthetic data).
import assert from "node:assert/strict";
import test from "node:test";
import { estimate, timeFactor } from "../lib/analytics";
import type { Sale } from "../lib/types";

test("time factor uses only index months published by the valuation date", () => {
  const idx = new Map([
    ["2026-01", 100],
    ["2026-06", 110],
    ["2026-09", 121],
    ["2026-10", 125],
  ]);
  // Valuing on 20 Nov: September is the latest known month (October is not yet published).
  assert.equal(timeFactor(idx, "2026-01-15", "2026-11-20"), 1.21);
  // A sale newer than the latest known month is not adjusted.
  assert.equal(timeFactor(idx, "2026-10-03", "2026-11-20"), 1);
  // Missing months or no index: unchanged.
  assert.equal(timeFactor(idx, "2025-03-01", "2026-11-20"), 1);
  assert.equal(timeFactor(undefined, "2026-01-15", "2026-11-20"), 1);
});

test("an index moves comparable prices to the valuation month", () => {
  const sales: Sale[] = Array.from({ length: 8 }, (_, i) => ({
    id: `s${i}`,
    propertyId: `p${i}`,
    date: "2026-01-10",
    registered: "2026-01-20",
    price: 50_000_000,
    area: 80,
    ppm: 625_000,
    rooms: 3,
    built: 1970,
    type: "apartment",
    postcode: "108",
    capital: true,
    usable: true,
    residential: true,
    reasons: [],
  })) as unknown as Sale[];
  const subject = {
    postcode: "108",
    type: "apartment" as const,
    area: 80,
    rooms: 3,
    built: 1970,
  };
  const plain = estimate(sales, subject, "2026-11-20");
  const adjusted = estimate(sales, subject, "2026-11-20", {
    timeIndex: new Map([
      ["2026-01", 100],
      ["2026-09", 110],
    ]),
  });
  assert.ok(plain.available && adjusted.available);
  assert.equal(plain.central, 50_000_000);
  assert.ok(Math.abs(adjusted.central - 55_000_000) < 1);
  assert.equal(adjusted.timeAdjusted, true);
  assert.ok(Math.abs(adjusted.comparables[0].factor - 1.1) < 1e-9);
});
