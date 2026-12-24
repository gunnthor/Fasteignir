// Fasteignamat as a valuation input (lib/valuation/assessment.ts, D42), the
// forest that reads it (forest.ts) and advertisements valued from their own
// facts (listing-valuations.ts, D43).
import assert from "node:assert/strict";
import test from "node:test";
import type { TimeIndex } from "../lib/analytics";
import {
  assessmentAdjuster,
  assessmentFeature,
  assessmentLevel,
  assessmentLevels,
  assessmentYear,
  currentAssessmentYear,
  floorFromDesignation,
  floorFromUnitCode,
  placedAssessment,
  saleAssessment,
} from "../lib/valuation/assessment";
import { blendEstimate } from "../lib/valuation/blend";
import {
  forestValue,
  trainForest,
  type ForestSale,
} from "../lib/valuation/forest";
import {
  listingSubject,
  NEW_BUILDING_YEARS,
  type ListingRow,
} from "../lib/valuation/listing-valuations";
import type { Estimate } from "../lib/analytics";

const flat: TimeIndex = new Map();
for (let y = 2018; y <= 2027; y++)
  for (let m = 1; m <= 12; m++)
    flat.set(`${y}-${String(m).padStart(2, "0")}`, 100);

test("a new assessment year takes effect on 31 December", () => {
  assert.equal(assessmentYear("2025-12-30"), 2025);
  assert.equal(assessmentYear("2025-12-31"), 2026);
  assert.equal(assessmentYear("2026-01-05"), 2026);
  // The value in effect at registration, not at the contract.
  assert.deepEqual(
    saleAssessment({
      valuation: 60e6,
      registered: "2026-01-08",
      date: "2025-12-20",
    }),
    { value: 60e6, year: 2026 },
  );
  assert.deepEqual(
    saleAssessment({ valuation: 60e6, registered: null, date: "2025-06-01" }),
    { value: 60e6, year: 2025 },
  );
  assert.equal(
    saleAssessment({ valuation: 0, registered: null, date: "2025-06-01" }),
    null,
  );
});

test("floors from FEPILOG and from an advertisement's flat number", () => {
  assert.equal(floorFromUnitCode("010705"), 7);
  assert.equal(floorFromUnitCode("010001"), 0);
  assert.equal(floorFromUnitCode("0107"), null);
  assert.equal(floorFromUnitCode(null), null);
  assert.equal(floorFromDesignation("705"), 7);
  assert.equal(floorFromDesignation("0201"), 2);
  assert.equal(floorFromDesignation("1203"), 12);
  assert.equal(floorFromDesignation(" 304 "), 3);
  for (const other of ["A", "12", "íbúð 3", "12345", "", null])
    assert.equal(floorFromDesignation(other), null);
});

test("assessment levels, a missing year placed by the index, and the previous value", () => {
  const rows = (year: number, ratio: number, n: number) =>
    Array.from({ length: n }, (_, i) => ({
      type: "apartment",
      area: 100,
      y: Math.log(800_000 + i),
      assessment: { value: 100 * (800_000 + i) * ratio, year },
    }));
  const levels = assessmentLevels(
    [...rows(2024, 0.9, 200), ...rows(2025, 0.95, 200), ...rows(2026, 1, 20)],
    150,
  );
  assert.ok(Math.abs(levels.apartment["2024"] - Math.log(0.9)) < 1e-6);
  assert.ok(Math.abs(levels.apartment["2025"] - Math.log(0.95)) < 1e-6);
  // Too few sales for 2026: no level of its own.
  assert.equal(levels.apartment["2026"], undefined);
  assert.deepEqual(levels.house, {});
  // 2026 placed from 2025 by the index between their reference months
  // (February 2025 against February 2024): 10 % up.
  const rising = new Map(flat);
  rising.set("2025-02", 110);
  const placed = assessmentLevel(levels, rising, "apartment", 2026)!;
  assert.ok(Math.abs(placed - (Math.log(0.95) + Math.log(1.1))) < 1e-9);
  assert.equal(assessmentLevel(levels, undefined, "apartment", 2026), null);
  // The register's previous value is used while the new year has no level.
  const unit = {
    type: "apartment" as const,
    area: 100,
    assessment: { value: 90e6, year: 2026 },
    previousAssessment: { value: 80e6, year: 2025 },
  };
  assert.deepEqual(placedAssessment(levels, unit), unit.previousAssessment);
  assert.deepEqual(
    placedAssessment(levels, { ...unit, previousAssessment: null }),
    unit.assessment,
  );
  const x = assessmentFeature(levels, flat, unit)!;
  assert.ok(Math.abs(x - (Math.log(800_000) - Math.log(0.95))) < 1e-9);
});

test("the register's year is the one recent sales share with their unit's current value", () => {
  const pair = (registered: string, same: boolean) => ({
    registered,
    atSale: 50e6,
    current: same ? 50e6 : 55e6,
  });
  // The register still holds 2026 values in January 2027.
  assert.equal(
    currentAssessmentYear(
      [
        pair("2026-03-01", true),
        pair("2026-08-01", true),
        pair("2026-12-31", false),
        pair("2025-01-01", true), // older than 13 months: ignored
      ],
      "2027-01-10",
    ),
    2026,
  );
  // No evidence: the year in effect.
  assert.equal(currentAssessmentYear([], "2027-01-10"), 2027);
});

test("comparables are moved by how their assessment compares with the subject's", () => {
  const levels = { apartment: { "2025": 0 }, house: {} };
  const subject = {
    type: "apartment" as const,
    area: 100,
    assessment: { value: 110e6, year: 2025 },
  };
  const adjust = assessmentAdjuster(levels, flat, subject, 0.75)!;
  const comparable = {
    type: "apartment",
    area: 50,
    valuation: 50e6,
    registered: "2025-05-01",
    date: "2025-04-20",
  };
  assert.ok(Math.abs(adjust(comparable) - 1.1 ** 0.75) < 1e-12);
  assert.equal(adjust({ ...comparable, valuation: null }), 1);
  assert.equal(
    assessmentAdjuster(levels, flat, { ...subject, assessment: null }),
    null,
  );
});

// A market where a hidden quality (±15 %) moves prices and the assessment
// sees it, as HMS's model sees position in the building and finish.
type MarketSale = ForestSale & {
  type: "apartment";
  rooms: number;
  built: number;
  quality: number;
};
function market(n: number): MarketSale[] {
  let seed = 11;
  const rand = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  return Array.from({ length: n }, (_, i) => {
    const postcode = i % 2 ? "101" : "200";
    const area = 40 + Math.floor(rand() * 120);
    const built = 1950 + Math.floor(rand() * 70);
    const quality = 1 + (rand() - 0.5) * 0.3;
    const floor = Math.floor(rand() * 6);
    const ppm =
      600_000 *
      (postcode === "101" ? 1.3 : 1) *
      (1 + (built - 1985) / 200) *
      quality *
      (1 + (rand() - 0.5) * 0.02);
    const year = 2021 + (i % 5);
    const date = `${year}-${String(1 + (i % 11)).padStart(2, "0")}-15`;
    return {
      date,
      postcode,
      type: "apartment" as const,
      area,
      rooms: Math.max(1, Math.round(area / 30)),
      built,
      ppm,
      point:
        postcode === "101"
          ? { lon: -21.94, lat: 64.146 }
          : { lon: -21.95, lat: 64.07 },
      // Assessed at 90 % of value, with 3 % noise of its own.
      assessment: {
        value: 0.9 * ppm * area * (1 + (rand() - 0.5) * 0.06),
        year,
      },
      floor,
      quality,
    };
  });
}

const PARAMS = {
  trees: 30,
  minLeaf: 5,
  maxFeatures: 0.5,
  validationMonths: 6,
  windowMonths: 60,
  postcodePrior: 20,
};

test("the assessed forest learns from the assessment and beats the plain one", () => {
  const sales = market(4000);
  const train = sales.slice(0, 3500);
  const unseen = sales.slice(3500);
  const { model, info } = trainForest(
    train,
    { apartment: flat },
    "2026-01-01",
    PARAMS,
    3,
  );
  assert.ok(model.assessed && info.assessed);
  // Levels against kr./m² deflated by the index (100 here): 90 % of value.
  for (const y of ["2021", "2022", "2023", "2024", "2025"])
    assert.ok(
      Math.abs(model.assessed.levels.apartment[y] - Math.log(0.9 * 100)) < 0.02,
    );
  const err = (use: boolean) => {
    const e: number[] = [];
    for (const s of unseen) {
      const v = forestValue(
        model,
        use ? s : { ...s, assessment: null },
        s.point,
        flat,
        "2026-01-10",
      )!;
      assert.equal(v.assessed, use);
      e.push(Math.abs(v.central / (s.ppm * s.area) - 1));
    }
    return e.sort((a, b) => a - b)[e.length >> 1];
  };
  const plain = err(false),
    assessed = err(true);
  assert.ok(plain > 0.04, `plain ${plain}`);
  assert.ok(assessed < plain / 2, `assessed ${assessed} plain ${plain}`);
  // An assessment year the model has no level for, with the index: placed.
  const s = unseen[0];
  const later = forestValue(
    model,
    { ...s, assessment: { value: s.assessment!.value, year: 2027 } },
    s.point,
    flat,
    "2026-01-10",
  )!;
  assert.equal(later.assessed, true);

  // The blend says it used the assessment, and the subject's assessment
  // moves the estimate the way the assessment does.
  const comparables = {
    available: true,
    lookback: 24,
    count: 30,
    central: 70e6,
    low: 63e6,
    high: 77e6,
    ppm: 70e6 / s.area,
    timeAdjusted: true,
    diagnostics: {},
  } as unknown as Estimate;
  const args = {
    model: { id: 1, trainedOn: "2026-01-01", model },
    timeIndex: flat,
    point: s.point,
    asOf: "2026-01-10",
  };
  const subject = {
    postcode: s.postcode,
    type: "apartment" as const,
    area: s.area,
    rooms: s.rooms,
    built: s.built,
    assessment: s.assessment,
    floor: s.floor,
  };
  const low = blendEstimate(comparables, subject, args);
  const high = blendEstimate(
    comparables,
    {
      ...subject,
      assessment: { ...s.assessment!, value: s.assessment!.value * 1.15 },
    },
    args,
  );
  assert.ok(low.available && low.blend?.assessed);
  assert.ok(high.available && high.central > low.central * 1.05);
});

const AD: ListingRow = {
  listing_id: 1,
  postcode: "105",
  property_type: "apartment",
  area_m2: "92.4",
  rooms: "3",
  built_year: 1978,
  unit_designation: "0402",
  source_fastnum: "2012345",
  fasteignamat: "71250000",
  lon: -21.9,
  lat: 64.14,
};

test("an advertisement's facts become a subject, or the reason they cannot", () => {
  const r = listingSubject(AD, 2026, 2026);
  assert.ok("subject" in r);
  assert.equal(r.builtAssumed, false);
  assert.deepEqual(r.subject, {
    propertyId: "2012345",
    postcode: "105",
    type: "apartment",
    area: 92.4,
    rooms: 3,
    built: 1978,
    assessment: { value: 71_250_000, year: 2026 },
    floor: 4,
  });
  const reason = (l: Partial<ListingRow>) => {
    const x = listingSubject({ ...AD, ...l }, 2026, 2026);
    return "reason" in x ? x.reason : null;
  };
  assert.equal(reason({ built_year: null }), "Byggingarár vantar í auglýsingu");
  // Without a year, a fastanúmer of the newest series means a new building.
  const building = listingSubject(
    { ...AD, built_year: null, new_series: true },
    2026,
    2026,
  );
  assert.ok("subject" in building && building.builtAssumed);
  assert.equal(building.subject.built, 2026);
  assert.equal(building.subject.assessment, null);
  assert.equal(reason({ built_year: 2028 }), "Byggingarár vantar í auglýsingu");
  assert.equal(reason({ property_type: "other" }), "Ekki íbúðarhúsnæði");
  assert.equal(
    reason({ area_m2: "5" }),
    "Stærð vantar eða er óvenjuleg í auglýsingu",
  );
  assert.equal(reason({ rooms: null }), "Herbergjafjölda vantar í auglýsingu");
  assert.equal(reason({ postcode: null }), "Póstnúmer vantar í auglýsingu");
  // Terraced houses are Sérbýli; a house has no floor; a fastanúmer that
  // is not one is dropped; a placeholder assessment is ignored.
  const house = listingSubject(
    {
      ...AD,
      property_type: "terraced",
      source_fastnum: "x",
      fasteignamat: "0",
    },
    2026,
    2026,
  );
  assert.ok("subject" in house);
  assert.equal(house.subject.type, "house");
  assert.equal(house.subject.floor, null);
  assert.equal(house.subject.propertyId, undefined);
  assert.equal(house.subject.assessment, null);
  // A building finished next year is valued as new this year, without the
  // assessment of a building stage.
  for (const built of [2027, 2026 - NEW_BUILDING_YEARS + 1]) {
    const nb = listingSubject({ ...AD, built_year: built }, 2026, 2026);
    assert.ok("subject" in nb);
    assert.equal(nb.subject.built, Math.min(built, 2026));
    assert.equal(nb.subject.assessment, null);
  }
  const older = listingSubject(
    { ...AD, built_year: 2026 - NEW_BUILDING_YEARS },
    2026,
    2026,
  );
  assert.ok("subject" in older && older.subject.assessment);
});

test("houses and flats get bands of their own width", () => {
  // Flats as before; every third sale a house with ±40 % more noise.
  const sales = market(6000).map((s, i) =>
    i % 3
      ? s
      : {
          ...s,
          type: "house" as const,
          ppm: s.ppm * (1 + (((i * 7919) % 1000) / 1000 - 0.5) * 0.8),
          assessment: null,
        },
  );
  const { model } = trainForest(
    sales as ForestSale[],
    { apartment: flat, house: flat },
    "2026-01-01",
    PARAMS,
    5,
  );
  const { apartment, house } = model.bands!;
  assert.ok(apartment && house);
  const width = (b: [number, number]) => b[1] - b[0];
  assert.ok(
    width(house) > 1.5 * width(apartment),
    `${width(house)} ${width(apartment)}`,
  );
  const s = sales[0];
  const v = forestValue(
    model,
    { ...s, type: "house", rooms: s.rooms!, built: s.built! },
    s.point,
    flat,
    "2026-01-10",
  )!;
  assert.ok(Math.abs(Math.log(v.high / v.central) - house[1]) < 1e-9);
});
