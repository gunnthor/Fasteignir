import assert from "node:assert/strict";
import test from "node:test";
import { accuracy } from "../lib/valuation-accuracy";

test("accuracy reports the §8.3 metrics", () => {
  const m = accuracy([
    { actual: 100e6, central: 104e6, low: 95e6, high: 110e6 }, // +4 %
    { actual: 50e6, central: 45e6, low: 40e6, high: 48e6 }, // −10 %, outside
    { actual: 80e6, central: 92e6, low: null, high: null }, // +15 %
    { actual: 60e6, central: null, low: null, high: null }, // not estimated
  ]);
  assert.equal(m.tested, 4);
  assert.equal(m.estimated, 3);
  assert.equal(m.meanAbsoluteError, 7e6); // (4 + 5 + 12) / 3 m.kr.
  assert.equal(m.medianAbsoluteError, 5e6);
  assert.equal(m.medianAbsolutePercentageError, 10);
  assert.equal(m.within5Percent, 1 / 3);
  assert.equal(m.within10Percent, 2 / 3);
  assert.equal(m.within15Percent, 1);
  assert.equal(m.medianSignedPercentageError, 4);
  // Only valuations with a band count towards coverage.
  assert.equal(m.bandCoverage, 1 / 2);
  // Median band width relative to the centre: 15/104 and 8/45.
  assert.ok(Math.abs(m.medianBandWidth! - (15 / 104 + 8 / 45) / 2) < 1e-12);
});

test("accuracy of nothing is empty, not zero", () => {
  const m = accuracy([]);
  assert.equal(m.tested, 0);
  assert.equal(m.meanAbsoluteError, null);
  assert.equal(m.medianAbsolutePercentageError, null);
  assert.equal(m.within10Percent, null);
  assert.equal(m.bandCoverage, null);
  assert.equal(m.medianBandWidth, null);
});
