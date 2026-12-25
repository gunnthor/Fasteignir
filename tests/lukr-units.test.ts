// The Reykjavík register (LUKR, D44): parsing the unit layer, one unit per
// fastanúmer, its homes in the property index and on the property page.
import assert from "node:assert/strict";
import test from "node:test";
import {
  aggregateUnits,
  homeType,
  isResidentialUse,
  kaupskraRooms,
  parseFeatures,
  rawRows,
  type LukrAttributes,
  type LukrFeature,
} from "../lib/etl/sources/lukr-units-parse";
import { describeHistory, registerHistory } from "../lib/history";
import type { PropertyRecord } from "../lib/properties";
import { mergeIndex } from "../lib/register-homes";
import { unitFacts } from "../lib/valuation/estimate";
import { subjectFor, type UnitRow } from "../lib/valuation/jobs";

const space = (
  a: LukrAttributes,
  geometry: LukrFeature["geometry"] = { x: -21.9, y: 64.14 },
): LukrFeature => ({
  attributes: {
    OBJECTID: 1,
    LANDNR: 102000,
    MHLNR: "01",
    HEITI: "Prófgata",
    HNR: "3a",
    HAED: "02",
    EIN: "1",
    FASTANUMER: 2000001,
    FNUM: 1,
    FJHERB: 4,
    GERD: "3",
    NOTKTEXTI: "Íbúð",
    EINFLM: 90.5,
    FASTEIGNAMAT: 60000,
    LODAMAT: 8000,
    BRUNABOTAMAT: 55000,
    BYGGAR: "1998",
    ...a,
  },
  geometry,
});

test("the layer is read from a query response or a list of features", () => {
  const f = space({});
  assert.equal(parseFeatures({ features: [f, null, {}] }).length, 1);
  assert.equal(parseFeatures([f]).length, 1);
  assert.throws(() => parseFeatures({ error: { code: 400 } }), /features/);
});

test("raw rows have stable keys without OBJECTID; bad fastanúmer are rejected", () => {
  const a = space({ OBJECTID: 7 }),
    b = space({ OBJECTID: 8, EINFLM: 12, NOTKTEXTI: "Geymsla" }),
    bad = space({ FASTANUMER: 12 });
  const first = rawRows([a, b, bad]);
  const again = rawRows([
    { ...b, attributes: { ...b.attributes, OBJECTID: 99 } },
    a,
  ]);
  assert.deepEqual(
    first.rows.map((r) => r[0]),
    ["2000001|1|01|02|1", "2000001|1|01|02|1#2"],
  );
  // The same content gives the same keys and hashes in any order.
  assert.deepEqual(
    new Map(first.rows.map((r) => [r[0], r[1]])),
    new Map(again.rows.map((r) => [r[0], r[1]])),
  );
  assert.ok(!first.rows[0][2].includes("OBJECTID"));
  assert.match(first.rows[0][2], /"geometry":\{"x":-21.9,"y":64.14\}/u);
  assert.deepEqual(
    first.rejections.map((r) => r.reasons),
    [["invalid_fastanumer"]],
  );
});

test("homes are told from rooms, hotels and other uses", () => {
  assert.ok(isResidentialUse("Íbúð"));
  assert.ok(isResidentialUse("Einbýlishús"));
  assert.ok(isResidentialUse("Raðhús"));
  assert.ok(!isResidentialUse("Íbúðarherb í kjallara"));
  assert.ok(!isResidentialUse("Hótelíbúð"));
  assert.ok(!isResidentialUse("Bílskúr"));
  assert.ok(!isResidentialUse(null));
  assert.equal(homeType("1", "Íbúð"), "house");
  assert.equal(homeType("3", "Einbýlishús"), "apartment");
  assert.equal(homeType(null, "Parhús"), "house");
  assert.equal(homeType(null, "Íbúð"), "apartment");
});

test("LUKR's room count maps to Kaupskrá's by size and type", () => {
  assert.equal(kaupskraRooms(1, "apartment"), 1);
  assert.equal(kaupskraRooms(2, "apartment"), 1);
  assert.equal(kaupskraRooms(4, "apartment"), 3);
  assert.equal(kaupskraRooms(5, "apartment"), 3);
  assert.equal(kaupskraRooms(5, "house"), 4);
  assert.equal(kaupskraRooms(6, "house"), 4);
  assert.equal(kaupskraRooms(0, "house"), null);
  assert.equal(kaupskraRooms(null, "house"), null);
  assert.equal(kaupskraRooms(2.5, "house"), null);
});

test("a fasteign's spaces become one unit with summed area and values", () => {
  const [u] = aggregateUnits(
    [
      space({
        EINFLM: 22,
        NOTKTEXTI: "Bílskúr",
        FASTEIGNAMAT: 5000,
        LODAMAT: 0,
        FNUM: 2,
        HAED: "01",
        EIN: "3",
      }),
      space({}),
    ],
    2026,
  );
  assert.equal(u.fastnum, "2000001");
  assert.equal(u.rowCount, 2);
  assert.equal(u.areaM2, 112.5);
  // House + land value, thousands of krónur.
  assert.equal(u.fasteignamatIsk, 73_000_000);
  assert.equal(u.lodamatIsk, 8_000_000);
  assert.equal(u.brunabotamatIsk, 110_000_000);
  // The main space (largest value) gives floor, unit and type.
  assert.equal(u.fepilog, "010201");
  assert.equal(u.propertyType, "apartment");
  assert.equal(u.residential, true);
  assert.equal(u.homeSpaces, 1);
  assert.equal(u.registerRooms, 4);
  assert.equal(u.rooms, 3);
  assert.equal(u.builtYear, 1998);
  assert.equal(u.houseNumber, "3A");
  assert.deepEqual(u.uses, ["Bílskúr", "Íbúð"]);
  assert.equal(u.landnr, "102000");
});

test("implausible years, missing values and non-homes are left empty", () => {
  const units = aggregateUnits(
    [
      space({
        FASTANUMER: 2000002,
        BYGGAR: "3010",
        FASTEIGNAMAT: 0,
        LODAMAT: 0,
      }),
      space({ FASTANUMER: 2000003, NOTKTEXTI: "Verslun", GERD: "5" }),
      space({ FASTANUMER: 2000004, HAED: "K1" }),
    ],
    2026,
  );
  assert.equal(units[0].builtYear, null);
  assert.equal(units[0].fasteignamatIsk, null);
  assert.equal(units[1].propertyType, "other");
  assert.equal(units[1].rooms, null);
  assert.equal(units[2].fepilog, null);
  assert.equal(units[2].floorCode, "K1");
});

const record = (id: string, address: string, extra = {}): PropertyRecord => ({
  propertyId: id,
  address,
  postcode: "105",
  municipalityName: "Reykjavík",
  area: 80,
  rooms: 3,
  built: 2000,
  type: "apartment",
  unitCode: "010201",
  recordedAt: "2020-01-01",
  ...extra,
});

test("register homes join the index only where Kaupskrá lacks the unit", () => {
  const file = [record("2000001", "Bgata 1"), record("2000003", "Dgata 1")];
  const register = [
    record("2000001", "Bgata 1", { source: "register" }),
    record("2000002", "Agata 1", { source: "register", point: [-21.9, 64.1] }),
  ];
  const merged = mergeIndex(file, register);
  assert.deepEqual(
    merged.map((p) => p.propertyId),
    ["2000002", "2000001", "2000003"],
  );
  assert.equal(merged[1].source, undefined);
  assert.equal(mergeIndex(file, []), file);
});

test("a home without sales has an empty history with its own status", () => {
  const h = registerHistory(record("2000002", "Agata 1"));
  assert.equal(h.status, "none");
  assert.equal(h.latest, null);
  assert.deepEqual(h.steps, []);
  const one = describeHistory({ ...h, sales: [] });
  assert.equal(one.status, "none");
});

test("a home without sales takes its point and floor from its record", () => {
  const facts = unitFacts([], "2000002", {
    point: [-21.9, 64.14],
    unitCode: "010301",
  });
  assert.deepEqual(facts, { point: { lon: -21.9, lat: 64.14 }, floor: 3 });
  assert.deepEqual(unitFacts([], "2000002", null), {
    point: null,
    floor: null,
  });
});

test("a new register home without a year is valued as built this year", () => {
  const row: UnitRow = {
    fastnum: "2530000",
    postcode: "113",
    property_type: "apartment",
    area_m2: "95.2",
    rooms: 3,
    built_year: null,
    new_series: true,
  };
  const s = subjectFor(row, 2026, 2026);
  assert.ok("subject" in s);
  assert.equal(s.subject.built, 2026);
  assert.equal(s.subject.builtAssumed, true);
  // An older fastanúmer without a year has no estimate.
  const old = subjectFor({ ...row, new_series: false }, 2026, 2026);
  assert.deepEqual(old, { reason: "Byggingarár vantar í skrá" });
  // A known year is used and never marked as assumed.
  const known = subjectFor({ ...row, built_year: 2027 }, 2026, 2026);
  assert.ok("subject" in known);
  assert.equal(known.subject.built, 2026);
  assert.equal(known.subject.builtAssumed, undefined);
});
