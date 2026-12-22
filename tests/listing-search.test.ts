// Pure logic of the listing analytics and the advertisement search:
// parameter parsing and validation, suppression rules and the SQL builder.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  observationSpan,
  parseMarketParams,
  periodStart,
  scopeRanges,
  stat,
} from "../lib/listing-analytics";
import {
  activeFilterCount,
  areaParam,
  buildConditions,
  DEFAULT_FILTERS,
  describeSearch,
  MAX_PAGE,
  parseNumber,
  parseSavedSearch,
  parseSearch,
  savedSearchKey,
  savedSearchMatchSql,
  searchQuery,
  searchSql,
} from "../lib/listing-search";

test("stat: suppressed below 5 observations, flagged below 10", () => {
  assert.deepEqual(stat(0, null), { n: 0, value: null, flag: "suppressed" });
  assert.deepEqual(stat(4, 12), { n: 4, value: null, flag: "suppressed" });
  assert.deepEqual(stat(5, 12), { n: 5, value: 12, flag: "low" });
  assert.deepEqual(stat(9, -1.5), { n: 9, value: -1.5, flag: "low" });
  assert.deepEqual(stat(10, 0), { n: 10, value: 0, flag: "ok" });
  // A missing value is never shown as zero.
  assert.equal(stat(50, null).flag, "suppressed");
  assert.equal(stat(50, Number.NaN).value, null);
});

test("market parameters fall back to defaults", () => {
  assert.deepEqual(parseMarketParams({}), { dimension: "all", period: "12" });
  assert.deepEqual(parseMarketParams({ ag: "postcode", at: "3" }), {
    dimension: "postcode",
    period: "3",
  });
  assert.deepEqual(parseMarketParams({ ag: "toString", at: "constructor" }), {
    dimension: "all",
    period: "12",
  });
  assert.deepEqual(parseMarketParams({ ag: ["type", "x"], at: "allt" }), {
    dimension: "type",
    period: "allt",
  });
});

test("period start is the first day of the first month", () => {
  const now = new Date("2026-12-20T17:00:00Z");
  assert.equal(periodStart("3", now), "2026-10-01");
  assert.equal(periodStart("12", now), "2026-01-01");
  assert.equal(periodStart("36", now), "2024-01-01");
  assert.equal(periodStart("allt", now), null);
});

test("scope ranges for SQL", () => {
  assert.deepEqual(scopeRanges("101-229,270-271"), {
    lo: [101, 270],
    hi: [229, 271],
  });
  assert.deepEqual(scopeRanges("105"), { lo: [105], hi: [105] });
  assert.equal(scopeRanges("all"), null);
  assert.throws(() => scopeRanges("1-2"));
});

test("observation span says plainly how short the window is", () => {
  const s = observationSpan("2026-12-20T00:51:23Z", "2026-12-20T17:28:21Z");
  assert.equal(s.text, "16 klukkustundir");
  assert.equal(s.short, true);
  assert.equal(
    observationSpan("2026-12-20T00:00:00Z", "2026-12-20T21:30:00Z").text,
    "21 klukkustund",
  );
  assert.equal(
    observationSpan("2026-12-20T00:00:00Z", "2026-12-20T00:20:00Z").text,
    "innan við klukkustund",
  );
  const long = observationSpan("2026-10-01T00:00:00Z", "2026-12-20T00:00:00Z");
  assert.equal(long.text, "80 dagar");
  assert.equal(long.short, false);
  assert.equal(
    observationSpan("2026-11-01T00:00:00Z", "2026-12-22T00:00:00Z").text,
    "51 dagur",
  );
});

test("parseNumber accepts Icelandic and plain decimals", () => {
  assert.equal(parseNumber("49,9"), 49.9);
  assert.equal(parseNumber("49.9"), 49.9);
  assert.equal(parseNumber("1.200"), 1200);
  assert.equal(parseNumber("1.200,5"), 1200.5);
  assert.equal(parseNumber(" 85 "), 85);
  assert.equal(parseNumber("-5"), null);
  assert.equal(parseNumber("1e9"), null);
  assert.equal(parseNumber("abc"), null);
  assert.equal(parseNumber(""), null);
});

test("parseSearch validates every field and reports what it ignored", () => {
  const { filters: f, errors } = parseSearch({
    pnr: "101, 105;1x5 105",
    sveitarfelag: "Reykjavík",
    gata: "Hverfisg",
    tegund: ["apartment", "castle", "apartment"],
    verd_fra: "49,9",
    verd_til: "abc",
    fm_fra: "120",
    fm_til: "60",
    svefnh: "2",
    ar_fra: "1500",
    fmverd_til: "900",
    dagar_fra: "30",
    laekkanir: "1",
    yfir90: "1",
    margar: "0",
    nyleg: "1",
    stada: "seld",
    rada: "DROP TABLE",
    sida: "999",
    synd: "kort",
  });
  assert.deepEqual(f.postcodes, ["101", "105"]);
  assert.equal(f.municipality, "Reykjavík");
  assert.equal(f.street, "Hverfisg");
  assert.deepEqual(f.types, ["apartment"]);
  assert.equal(f.priceMin, 49_900_000);
  assert.equal(f.priceMax, null);
  assert.equal(f.areaMin, 60); // swapped
  assert.equal(f.areaMax, 120);
  assert.equal(f.bedroomsMin, 2);
  assert.equal(f.builtMin, null); // out of range
  assert.equal(f.ppmMax, 900_000);
  assert.equal(f.daysMin, 30);
  assert.equal(f.reductionsMin, 1);
  assert.equal(f.longListed, true);
  assert.equal(f.multipleReductions, false);
  assert.equal(f.recentCut, true);
  assert.equal(f.status, "seld");
  assert.equal(f.sort, "nyjast");
  assert.equal(f.page, MAX_PAGE);
  assert.equal(f.view, "kort");
  assert.equal(errors.length, 6);
  assert.ok(errors.some((e) => e.includes("1x5")));
  assert.ok(errors.some((e) => e.includes("víxlað")));
});

test("parseSearch rejects unsafe text and defaults cleanly", () => {
  const { filters, errors } = parseSearch({
    gata: "x'; DROP TABLE core.listings; --",
    sveitarfelag: "<script>",
    stada: "__proto__",
  });
  assert.equal(filters.street, null);
  assert.equal(filters.municipality, null);
  assert.equal(filters.status, "virk");
  assert.equal(errors.length, 3);
  assert.deepEqual(parseSearch({}).filters, DEFAULT_FILTERS);
  assert.equal(activeFilterCount(DEFAULT_FILTERS), 0);
});

test("searchQuery round-trips through parseSearch", () => {
  const { filters } = parseSearch({
    pnr: "105",
    tegund: ["house", "terraced"],
    verd_fra: "60,5",
    fmverd_fra: "750",
    gata: "Laugav",
    margar: "1",
    othekkt: "1",
    rada: "verd_upp",
    sida: "3",
  });
  const again = parseSearch(
    Object.fromEntries(
      [...new URLSearchParams(searchQuery(filters))].reduce(
        (m, [k, v]) => m.set(k, m.has(k) ? [...[m.get(k)!].flat(), v] : v),
        new Map<string, string | string[]>(),
      ),
    ),
  ).filters;
  assert.deepEqual(again, filters);
  assert.equal(activeFilterCount(filters), 6);
  assert.equal(searchQuery(DEFAULT_FILTERS), "");
  assert.match(searchQuery(filters, { page: 1 }), /^(?!.*sida)/u);
});

test("conditions: every value is a bind parameter; unknown is not false", () => {
  const { filters: parsed } = parseSearch({
    gata: "Hverfis_gata%", // rejected by the parser; escaped if it got through
    verd_til: "80",
    ar_fra: "1990",
    dagar_til: "30",
    yfir90: "1",
    margar: "1",
    nyleg: "1",
  });
  assert.equal(parsed.street, null);
  const filters = { ...parsed, street: "Hverfis_gata%" };
  const { conditions, values } = buildConditions(filters, 2);
  const all = conditions.map((c) => c.strict + c.possible).join(" ");
  assert.ok(!all.includes("Hverfis"));
  assert.ok(!all.includes("80000000"));
  assert.ok(values.includes("hverfis\\_gata\\%%"));
  assert.ok(values.includes(80_000_000));
  // Nullable fields: unknown passes only the "possible" condition.
  const price = conditions.find((c) => c.strict.includes("current_price"))!;
  assert.match(price.possible, /current_price IS NULL OR/u);
  assert.doesNotMatch(price.strict, /IS NULL/u);
  // Days: > 90 and ≤ 30 can never both hold for known spells; a lower bound
  // never makes a certain match when a maximum is set.
  const days = conditions.find((c) => c.strict.includes("days_on_market"))!;
  assert.match(days.strict, /NOT days_known AND false/u);
  assert.ok(values.includes(91) && values.includes(30));
  const cuts = conditions.find((c) => c.strict.startsWith("reductions"))!;
  assert.match(cuts.possible, /NOT days_known/u);
  assert.ok(values.includes(2));
  const recent = conditions.find((c) => c.strict.includes("max_cut_pct_30d"))!;
  assert.match(recent.possible, /NOT days_known/u);
  // Placeholders start after the caller's own parameters.
  assert.match(conditions[0].strict, /\$3/u);
});

test("search SQL is parameterized and capped", () => {
  const { filters } = parseSearch({ pnr: "101", rada: "laekkun" });
  const { sql, params } = searchSql(filters, "101-229,270-271", 50, 100);
  assert.match(sql, /LIMIT \$\d+ OFFSET \$\d+/u);
  assert.deepEqual(params.slice(0, 2), [
    [101, 270],
    [229, 271],
  ]);
  assert.deepEqual(params.slice(-2), [50, 100]);
  assert.ok(!sql.includes("'101'"));
  assert.match(sql, /ORDER BY reduced_pct DESC NULLS LAST/u);
  const all = searchSql(DEFAULT_FILTERS, "all", 50, 0);
  assert.equal(all.params[0], null);
});

test("saved searches: canonical key without display options, strict validation", () => {
  const { filters } = parseSearch({
    pnr: "105, 101",
    tegund: ["apartment", "house"],
    verd_fra: "40",
    verd_til: "69,9",
    yfir90: "1",
    rada: "verd_upp",
    sida: "3",
    synd: "kort",
    stada: "allar",
    othekkt: "1",
  });
  const key = savedSearchKey(filters);
  assert.equal(
    key,
    "pnr=105%2C101&tegund=apartment&tegund=house&verd_fra=40&verd_til=69.9&yfir90=1",
  );
  const back = parseSavedSearch(key);
  assert.ok(back);
  assert.deepEqual(back.types, ["apartment", "house"]);
  assert.equal(back.priceMax, 69_900_000);
  assert.equal(savedSearchKey(back), key);
  // No filters, junk, a non-canonical order or a display option: refused.
  assert.equal(parseSavedSearch(""), null);
  assert.equal(parseSavedSearch("rada=verd_upp"), null);
  assert.equal(parseSavedSearch("pnr=1x5"), null);
  assert.equal(parseSavedSearch("verd_fra=40&pnr=105"), null);
  assert.equal(parseSavedSearch("pnr=105&sida=2"), null);
  assert.equal(parseSavedSearch("pnr=105&" + "x".repeat(700)), null);
  assert.equal(
    describeSearch(back),
    "105, 101 · fjölbýli, sérbýli · 40 m.kr.–69,9 m.kr. · yfir 90 daga á markaði",
  );
});

test("saved searches: match SQL ignores status and numbers its parameters", () => {
  const f = parseSavedSearch("pnr=105&verd_til=60")!;
  const { where, values } = savedSearchMatchSql(f, "101-229,270-271", 3);
  assert.match(where, /^\(\$4::int\[\] IS NULL/u);
  assert.match(where, /status = ANY\(\$6::text\[\]\)/u);
  assert.deepEqual(values.slice(0, 2), [
    [101, 270],
    [229, 271],
  ]);
  assert.deepEqual(values[2], [
    "active",
    "reserved",
    "unavailable",
    "removed",
    "sold_reported",
    "sold_confirmed",
  ]);
  assert.ok(values.includes(60_000_000));
  // Every placeholder has a value and nothing user-given is inlined.
  const used = [...where.matchAll(/\$(\d+)/gu)].map((m) => Number(m[1]));
  assert.equal(Math.max(...used), 3 + values.length);
  assert.doesNotMatch(where, /60000000|105/u);
});

test("estimate and assessment filters: unknown is not false, values are bound", () => {
  const { filters, errors } = parseSearch({
    mat_fra: "50",
    mat_til: "40",
    fmat_til: "70,5",
    undir_mati: "1",
  });
  assert.equal(errors.length, 1); // swapped range is reported
  assert.equal(filters.estMin, 40_000_000);
  assert.equal(filters.estMax, 50_000_000);
  assert.equal(filters.assessMax, 70_500_000);
  assert.ok(filters.belowEstimate);
  assert.equal(activeFilterCount(filters), 4);
  const { conditions, values } = buildConditions(filters);
  const below = conditions.find((c) => c.strict.includes("< est_central"))!;
  assert.match(below.possible, /est_central IS NULL/u);
  assert.ok(conditions.some((c) => /assessment <= \$\d+/u.test(c.strict)));
  assert.ok(values.includes(70_500_000));
  assert.equal(
    savedSearchKey(filters),
    "mat_fra=40&mat_til=50&fmat_til=70.5&undir_mati=1",
  );
  assert.ok(describeSearch(filters).includes("undir áætluðu verði"));
});

test("search areas: circle and polygon round-trip; invalid areas are reported", () => {
  const circle = parseSearch({
    svaedi: "c:-21.85412,64.12345,800",
    stadur: "Búðagerði 7, 108",
  }).filters;
  assert.deepEqual(circle.area, {
    kind: "circle",
    center: [-21.85412, 64.12345],
    radius: 800,
  });
  assert.equal(circle.place, "Búðagerði 7, 108");
  const q = searchQuery(circle);
  assert.equal(
    new URLSearchParams(q).get("svaedi"),
    "c:-21.85412,64.12345,800",
  );
  assert.match(describeSearch(circle), /innan 800 m frá Búðagerði 7, 108/u);
  // A saved search with an area is a valid canonical key.
  const key = savedSearchKey(circle);
  assert.deepEqual(parseSavedSearch(key)?.area, circle.area);

  const ring = "p:-21.9,64.14;-21.88,64.14;-21.88,64.15;-21.9,64.15";
  const poly = parseSearch({ svaedi: ring }).filters;
  assert.equal(poly.area?.kind, "polygon");
  assert.equal(areaParam(poly.area!), ring);
  assert.equal(poly.place, null, "a place name belongs to circles only");
  assert.equal(describeSearch(poly), "teiknað svæði");
  assert.ok(parseSavedSearch(savedSearchKey(poly)));

  for (const bad of [
    "c:0,0,800", // outside Iceland
    "c:-21.9,64.1,50", // radius below the minimum
    "p:-21.9,64.14;-21.88,64.15", // two corners
    "p:-21.9,64.14;-21.88,64.15;-21.88,64.14;-21.9,64.15", // self-intersecting
    "x:1,2,3",
    "c:-21.9,64.1,800);DROP TABLE x",
  ]) {
    const r = parseSearch({ svaedi: bad });
    assert.equal(r.filters.area, null, bad);
    assert.ok(
      r.errors.some((e) => /svæði/u.test(e)),
      bad,
    );
  }
  const many = Array.from({ length: 41 }, (_, i) => {
    const a = (i / 41) * 2 * Math.PI;
    return `${(-21.9 + 0.01 * Math.cos(a)).toFixed(5)},${(64.14 + 0.005 * Math.sin(a)).toFixed(5)}`;
  }).join(";");
  assert.equal(parseSearch({ svaedi: `p:${many}` }).filters.area, null);
});

test("search areas: SQL binds coordinates and treats missing locations as unknown", () => {
  const f = parseSearch({ svaedi: "c:-21.85,64.12,500" }).filters;
  const { conditions, values } = buildConditions(f, 2);
  const c = conditions.find((x) => /ST_DWithin/u.test(x.strict))!;
  assert.ok(c, "circle condition");
  assert.match(c.possible, /^\(loc_lat IS NULL OR /u);
  assert.ok(
    values.includes(-21.85) && values.includes(64.12) && values.includes(500),
  );
  assert.doesNotMatch(c.strict, /-21\.85|64\.12/u, "values are bound");
  const p = parseSearch({
    svaedi: "p:-21.9,64.14;-21.88,64.14;-21.88,64.15;-21.9,64.15",
  }).filters;
  const pc = buildConditions(p, 0);
  const cond = pc.conditions.find((x) => /ST_Covers/u.test(x.strict))!;
  assert.ok(cond);
  assert.ok(
    pc.values.includes(
      "POLYGON((-21.9 64.14, -21.88 64.14, -21.88 64.15, -21.9 64.15, -21.9 64.14))",
    ),
  );
});

test("parsed filters never share arrays with the defaults (D31 feature filter)", () => {
  const garage = parseSearch({ eiginleiki: ["bilskur", "lyfta"] }).filters;
  assert.deepEqual(garage.features, ["bilskur", "lyfta"]);
  assert.deepEqual(parseSearch({}).filters.features, []);
  assert.deepEqual(DEFAULT_FILTERS.features, []);
  assert.equal(parseSearch({ eiginleiki: "sundlaug" }).errors.length, 1);
});
