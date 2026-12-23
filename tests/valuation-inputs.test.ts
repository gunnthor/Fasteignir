// A user's own valuation inputs (D40): validation, the /verdmat URL form of
// the assumptions, and the corrected register facts the own estimate uses.
import assert from "node:assert/strict";
import { test } from "node:test";
import { correctedUnit, hasCorrections } from "../lib/app/personal-valuation";
import type { PropertyRecord } from "../lib/properties";
import {
  assumptionsParam,
  assumptionTotal,
  hasInputs,
  parseAssumptionsParam,
  parseMillions,
  validInputs,
} from "../lib/valuation-inputs";

test("inputs are validated: keys, counts and whole krónur", () => {
  assert.deepEqual(validInputs(null), { exclude: [], assumptions: {} });
  const v = validInputs({
    exclude: ["2001234", "2001234", "S-17"],
    assumptions: { kitchen: 2_500_000, roof: 0, unknown: 5 },
  });
  // Duplicates and zero amounts drop; unknown assumption keys are ignored.
  assert.deepEqual(v, {
    exclude: ["2001234", "S-17"],
    assumptions: { kitchen: 2_500_000 },
  });
  assert.throws(() => validInputs({ exclude: ["a b"] }), /Ógildur/u);
  assert.throws(
    () =>
      validInputs({ exclude: Array.from({ length: 51 }, (_, i) => `${i}`) }),
    /50/u,
  );
  assert.throws(
    () => validInputs({ assumptions: { kitchen: 2.5 } }),
    /krónum/u,
  );
  assert.throws(
    () => validInputs({ assumptions: { kitchen: 2e9 } }),
    /krónum/u,
  );
  assert.equal(hasInputs(v), true);
  assert.equal(hasInputs(validInputs({})), false);
  assert.equal(
    assumptionTotal({ kitchen: 2_500_000, condition: -3_000_000 }),
    -500_000,
  );
});

test("assumptions travel to /verdmat in millions and come back as form values", () => {
  const p = assumptionsParam({ kitchen: 2_500_000, condition: -3_000_000 });
  assert.equal(p, "kitchen:2.5,condition:-3");
  const back = parseAssumptionsParam(p);
  assert.deepEqual(back, { kitchen: "2,5", condition: "−3" });
  // The /verdmat form parses them to the same krónur.
  assert.equal(parseMillions(back.kitchen!), 2_500_000);
  assert.equal(parseMillions(back.condition!), -3_000_000);
  // Malformed parts are dropped.
  assert.deepEqual(parseAssumptionsParam("kitchen:abc,evil:1,roof:2"), {
    roof: "2",
  });
  assert.deepEqual(parseAssumptionsParam(null), {});
});

test("corrections replace register facts; a corrected area clears the bundle flag", () => {
  const unit = {
    propertyId: "2001234",
    address: "Prófunargata 5",
    postcode: "108",
    municipalityName: "Reykjavíkurborg",
    area: 294,
    rooms: 3,
    built: 1965,
    type: "apartment",
    unitCode: "010101",
    recordedAt: "2020-01-01",
    bundle: true,
  } as PropertyRecord;
  assert.equal(hasCorrections({}), false);
  assert.equal(hasCorrections({ note: "x" }), false);
  assert.equal(hasCorrections({ rooms: 4 }), true);
  const same = correctedUnit(unit, { rooms: 4 });
  assert.equal(same.rooms, 4);
  assert.equal(same.area, 294);
  assert.equal(same.bundle, true);
  const fixed = correctedUnit(unit, { area_m2: 82.4, built_year: 1966 });
  assert.equal(fixed.area, 82.4);
  assert.equal(fixed.built, 1966);
  assert.equal(fixed.bundle, false);
});
