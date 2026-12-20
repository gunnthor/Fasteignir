// Synthetic matching scenarios. Identifiers below are invented test values,
// not real properties.
import assert from "node:assert/strict";
import test from "node:test";
import {
  candidateKeys,
  expandRange,
  parseAddress,
  streetKey,
  unitMatchesFepilog,
} from "../lib/matching/address";
import {
  matchProperty,
  type AddressCandidate,
  type UnitCandidate,
} from "../lib/matching/property";

test("Icelandic address variations parse to the same key", () => {
  const forms = [
    "Búðagerði 5",
    "BÚÐAGERÐI 5",
    "búðagerði  5",
    "Búðagerði 5, 108 Reykjavík",
    "Búðagerði 5,108 Reykjavík",
    "Búðagerði 5, íbúð 0201",
    "Búðagerði 5 (0201)",
  ];
  for (const f of forms) assert.equal(parseAddress(f)?.key, "búðagerði 5", f);
  assert.equal(parseAddress("Búðagerði 5, 108 Reykjavík")?.postcode, "108");
  assert.equal(parseAddress("Búðagerði 5, 108 Reykjavík")?.town, "Reykjavík");
  assert.equal(parseAddress("Búðagerði 5, íbúð 0201")?.unit, "0201");
  assert.equal(parseAddress("Búðagerði 5 (0201)")?.unit, "0201");
  assert.equal(parseAddress("Búðagerði 5, íb. 201")?.unit, "201");
});

test("ranges with any dash character expand by side of the street", () => {
  for (const f of [
    "Búðagerði 5-7",
    "Búðagerði 5–7",
    "Búðagerði 5—7",
    "Búðagerði 5 - 7",
    "Búðagerði 5\u22127",
  ]) {
    const p = parseAddress(f);
    assert.equal(p?.number, 5, f);
    assert.equal(p?.numberTo, 7, f);
    assert.deepEqual(candidateKeys(p!), ["búðagerði 5", "búðagerði 7"], f);
  }
  assert.deepEqual(expandRange(10, 14), [10, 12, 14]);
  assert.deepEqual(expandRange(5, 8), [5, 8]);
  assert.deepEqual(expandRange(5, null), [5]);
});

test("letters, Icelandic characters and case are kept apart correctly", () => {
  assert.equal(parseAddress("Þórsgata 3a")?.key, "þórsgata 3a");
  assert.equal(parseAddress("ÞÓRSGATA 3A")?.key, "þórsgata 3a");
  assert.notEqual(
    parseAddress("Þórsgata 3a")?.key,
    parseAddress("Þórsgata 3")?.key,
  );
  assert.equal(streetKey("Ásvallagata"), "ásvallagata");
  assert.notEqual(streetKey("Ásvallagata"), streetKey("Asvallagata"));
  // Decomposed (NFD) input from a copy-paste still matches.
  assert.equal(
    parseAddress("Ásvallagata 2".normalize("NFD"))?.key,
    "ásvallagata 2",
  );
  assert.equal(parseAddress("Kópavogsbraut 1B, 200 Kópavogur")?.letter, "B");
  assert.equal(parseAddress("Laugavegur")?.number, null);
  assert.equal(parseAddress(""), null);
});

test("unit designations compare against the floor and position of FEPILOG", () => {
  assert.equal(unitMatchesFepilog("0201", "010201"), true);
  assert.equal(unitMatchesFepilog("201", "010201"), true);
  assert.equal(unitMatchesFepilog("0201", "010202"), false);
  assert.equal(unitMatchesFepilog("0201", "01"), false); // two-digit codes are never interpreted
  assert.equal(unitMatchesFepilog(null, "010201"), false);
});

// A synthetic building: two entrances (5 and 7) on one parcel, seven
// apartments, a garage registered separately at number 5.
const addresses: AddressCandidate[] = [
  {
    heinum: "9000005",
    key: "búðagerði 5",
    postcode: "108",
    lon: -21.86,
    lat: 64.13,
  },
  {
    heinum: "9000007",
    key: "búðagerði 7",
    postcode: "108",
    lon: -21.8601,
    lat: 64.1301,
  },
  {
    heinum: "9000100",
    key: "langahlíð 1",
    postcode: "105",
    lon: -21.9,
    lat: 64.13,
  },
];
const units: UnitCandidate[] = [
  {
    fastnum: "9100001",
    heinum: "9000005",
    fepilog: "010101",
    propertyType: "apartment",
    areaM2: 82.4,
  },
  {
    fastnum: "9100002",
    heinum: "9000005",
    fepilog: "010201",
    propertyType: "apartment",
    areaM2: 82.4,
  },
  {
    fastnum: "9100003",
    heinum: "9000005",
    fepilog: "010202",
    propertyType: "apartment",
    areaM2: 64.1,
  },
  {
    fastnum: "9100004",
    heinum: "9000007",
    fepilog: "010101",
    propertyType: "apartment",
    areaM2: 95.0,
  },
  {
    fastnum: "9100005",
    heinum: "9000007",
    fepilog: "010201",
    propertyType: "apartment",
    areaM2: 95.0,
  },
  {
    fastnum: "9100006",
    heinum: "9000007",
    fepilog: "010301",
    propertyType: "apartment",
    areaM2: 120.2,
  },
  {
    fastnum: "9100007",
    heinum: "9000005",
    fepilog: "020001",
    propertyType: "other",
    areaM2: 24.0,
  }, // garage
  {
    fastnum: "9100100",
    heinum: "9000100",
    fepilog: "010101",
    propertyType: "house",
    areaM2: 210,
  },
];
const lookups = {
  addressesByKey: (k: string) => addresses.filter((a) => a.key === k),
  unitsByHeinum: (h: string) => units.filter((u) => u.heinum === h),
  unitByFastnum: (f: string) => units.find((u) => u.fastnum === f) ?? null,
  nearestAddresses: () => [],
};

test("an official fastanúmer wins over everything else", () => {
  const m = matchProperty(
    { fastnum: "9100003", address: "Rangt heimilisfang 99" },
    lookups,
  );
  assert.equal(m.method, "official_id");
  assert.equal(m.fastnum, "9100003");
  assert.equal(m.status, "auto_accepted");
});

test("multiple apartments in one building are told apart by unit code", () => {
  const m = matchProperty(
    { address: "Búðagerði 5, íbúð 0201", postcode: "108" },
    lookups,
  );
  assert.equal(m.fastnum, "9100002");
  assert.equal(m.status, "auto_accepted");
  // Same code at another entrance resolves to that entrance's unit.
  assert.equal(
    matchProperty({ address: "Búðagerði 7, íbúð 0201" }, lookups).fastnum,
    "9100005",
  );
});

test("a range address across entrances is ambiguous without a unit code", () => {
  const m = matchProperty({ address: "Búðagerði 5–7", areaM2: 95 }, lookups);
  // Two apartments of 95 m² at number 7 → review, never merged.
  assert.equal(m.fastnum, null);
  assert.equal(m.status, "pending_review");
  assert.ok(
    m.candidates.some((c) => c.key === "9100004") &&
      m.candidates.some((c) => c.key === "9100005"),
  );
});

test("a range with a unit code that exists in both entrances is ambiguous", () => {
  const m = matchProperty({ address: "Búðagerði 5-7, íbúð 0101" }, lookups);
  assert.equal(m.fastnum, null);
  assert.equal(m.status, "pending_review");
});

test("a unique floor area is only a suggestion, never auto-accepted", () => {
  const m = matchProperty({ address: "Búðagerði 5", areaM2: 64 }, lookups);
  assert.equal(m.fastnum, "9100003");
  assert.equal(m.method, "address_area");
  assert.equal(m.status, "pending_review");
});

test("garages and other separately registered units are not taken for apartments", () => {
  const m = matchProperty(
    { address: "Búðagerði 5", areaM2: 24, propertyType: "apartment" },
    lookups,
  );
  assert.notEqual(m.fastnum, "9100007");
});

test("a detached house with one unit matches by address", () => {
  const m = matchProperty(
    {
      address: "Langahlíð 1, 105 Reykjavík",
      areaM2: 205,
      propertyType: "house",
    },
    lookups,
  );
  assert.equal(m.fastnum, "9100100");
  assert.equal(m.method, "address_single_unit");
  assert.equal(m.status, "auto_accepted");
  const far = matchProperty(
    { address: "Langahlíð 1", areaM2: 120, propertyType: "house" },
    lookups,
  );
  assert.equal(far.status, "pending_review");
});

test("a postcode that contradicts the address prevents a match", () => {
  const m = matchProperty({ address: "Búðagerði 5, 200 Kópavogur" }, lookups);
  assert.equal(m.status, "unmatched");
});

test("an unknown address is reported unmatched with a reason", () => {
  const m = matchProperty({ address: "Óþekktagata 12" }, lookups);
  assert.equal(m.status, "unmatched");
  assert.equal(m.method, "none");
  assert.match(m.note, /fannst ekki/u);
});

test("advertisement headings: unit codes and notes after the house number", () => {
  const cases: [string, string, number, string | null, string | null][] = [
    ["Breiðhöfði 15 (202)", "Breiðhöfði", 15, null, "202"],
    ["Borgartún 24B 207", "Borgartún", 24, "B", "207"],
    ["Laugavegur 170 íb313 Heklureitur", "Laugavegur", 170, null, "313"],
    ["Risadalur 2 - Íb. 102", "Risadalur", 2, null, "102"],
    ["Bjarkardalur 25 - 0103", "Bjarkardalur", 25, null, "0103"],
    ["Ásvellir 1B Endi (201)", "Ásvellir", 1, "B", "201"],
    ["Hnjúkamói 16 ÞAKÍBÚÐ 502 m bílskúr", "Hnjúkamói", 16, null, "502"],
    ["Vaðstígur 5 einbýlishús", "Vaðstígur", 5, null, null],
    ["HRAFNABORG 8 HMS (202)", "HRAFNABORG", 8, null, "202"],
    ["Dísardalur 6F - Leiga", "Dísardalur", 6, "F", null],
  ];
  for (const [text, street, number, letter, unit] of cases) {
    const p = parseAddress(text);
    assert.ok(p, text);
    assert.deepEqual(
      [p.street, p.number, p.letter, p.unit, p.numberTo],
      [street, number, letter, unit, null],
      text,
    );
  }
  // A real range is still a range.
  assert.equal(parseAddress("Búðagerði 5-7")?.numberTo, 7);
});
