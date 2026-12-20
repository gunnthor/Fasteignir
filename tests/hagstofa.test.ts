// Hagstofa PX-Web parsing (no network).
import assert from "node:assert/strict";
import test from "node:test";
import { monthOf, parsePx } from "../lib/etl/sources/hagstofa";

test("PX month codes become first-of-month dates", () => {
  assert.equal(monthOf("2026M11"), "2026-11-01");
  assert.equal(monthOf("2026M13"), null);
  assert.equal(monthOf("CPI"), null);
});

test("PX JSON rows are read; missing values are skipped", () => {
  const rows = parsePx({
    columns: [],
    data: [
      { key: ["2026M10", "CPI", "index"], values: ["694.2"] },
      { key: ["2026M11", "CPI", "index"], values: ["696.6"] },
      { key: ["2026M12", "CPI", "index"], values: [".."] },
    ],
  });
  assert.deepEqual(rows, [
    { period: "2026-10-01", value: 694.2 },
    { period: "2026-11-01", value: 696.6 },
  ]);
  assert.throws(() => parsePx({ error: "x" }));
});
