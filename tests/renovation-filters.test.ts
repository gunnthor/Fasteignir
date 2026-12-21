// Renovation search filters (§12) and website renovation entries (D29):
// parsing, canonical URLs, SQL parameterization and validation. Pure.
import assert from "node:assert/strict";
import test from "node:test";
import {
  claimLabel,
  parseManualClaim,
  parseSourceDate,
  parseText,
  previewClaims,
  sourceLabel,
} from "../lib/app/renovations";
import {
  buildConditions,
  describeSearch,
  parseSavedSearch,
  parseSearch,
  savedSearchKey,
  searchQuery,
} from "../lib/listing-search";
import { parseRenovationParams } from "../lib/renovation-filters";

const flags = { major: "", unknown: "", verified: "" };

test("renovation filters parse, ignore empty form values and reject nonsense", () => {
  const r = parseRenovationParams(
    [
      "",
      "thak:10",
      "",
      "gluggar:0",
      "thak:5",
      "sundlaug:5",
      "bad:7",
      "dren:abc",
    ],
    flags,
  );
  assert.deepEqual(r.filters.works, [
    { group: "thak", years: 10 },
    { group: "gluggar", years: 0 },
  ]);
  assert.equal(r.errors.length, 3);
  // Verified-only needs something to verify.
  assert.equal(
    parseRenovationParams([], { ...flags, verified: "1" }).filters.verifiedOnly,
    false,
  );
  // Unknown history excludes the other renovation filters.
  const u = parseRenovationParams(["thak:10"], { ...flags, unknown: "1" });
  assert.equal(u.filters.unknownHistory, true);
  assert.deepEqual(u.filters.works, []);
  assert.equal(u.errors.length, 1);
});

test("renovation filters survive the URL, saved searches and descriptions", () => {
  const { filters, errors } = parseSearch({
    pnr: "105,107,108",
    fm_fra: "100",
    fm_til: "160",
    verd_til: "110",
    tegund: "apartment",
    framkv: ["gluggar:15", "thak:15", ""],
    framkv_stadfest: "1",
  });
  assert.deepEqual(errors, []);
  const q = searchQuery(filters);
  assert.match(q, /framkv=thak%3A15&framkv=gluggar%3A15&framkv_stadfest=1/u);
  const key = savedSearchKey(filters);
  const back = parseSavedSearch(key);
  assert.ok(back);
  assert.deepEqual(back!.renovation, filters.renovation);
  assert.equal(
    describeSearch(parseSearch({ framkv: ["gluggar:15", "thak:0"] }).filters),
    "þak endurnýjað · gluggar síðustu 15 ár",
  );
  // A search with only a renovation filter can be saved.
  assert.ok(
    parseSavedSearch(
      savedSearchKey(parseSearch({ framkv_helstu: "1" }).filters),
    ),
  );
});

test("renovation conditions bind every value", () => {
  const f = parseSearch({
    framkv: ["thak:10", "frarennsli:0"],
    framkv_helstu: "1",
  }).filters;
  const { conditions, values } = buildConditions(f);
  const sql = conditions.map((c) => `${c.strict} ${c.possible}`).join(" ");
  assert.ok(sql.includes("analytics.renovation_evidence"));
  assert.ok(!sql.includes("'roof'") && !sql.includes("covering"));
  assert.ok(values.some((v) => Array.isArray(v) && v.includes("covering")));
  assert.ok(values.includes(10));
  // Unknown history is one known condition.
  const u = buildConditions(parseSearch({ framkv_othekkt: "1" }).filters);
  const last = u.conditions.at(-1)!;
  assert.equal(last.strict, last.possible);
  assert.match(last.strict, /^NOT EXISTS/u);
});

test("source dates: year, ISO or Icelandic, never in the future", () => {
  const today = new Date("2026-12-21T12:00:00Z");
  assert.deepEqual(parseSourceDate("", today), { ok: true, value: null });
  assert.deepEqual(parseSourceDate("2023", today), {
    ok: true,
    value: "2023-07-01",
  });
  assert.deepEqual(parseSourceDate("2023-05-14", today), {
    ok: true,
    value: "2023-05-14",
  });
  assert.deepEqual(parseSourceDate("14.5.2023", today), {
    ok: true,
    value: "2023-05-14",
  });
  for (const bad of ["31.2.2023", "2027", "1899", "maí 2023", "2023/05/14"])
    assert.equal(parseSourceDate(bad, today).ok, false, bad);
});

test("hand-entered claims: known values, sensible years", () => {
  const base = {
    component: "windows",
    action: "replacement",
    stage: "completed",
    extent: "full",
    scope: "unit",
    yearFrom: "2018",
    yearTo: "",
  };
  const ok = parseManualClaim(base, 2026);
  assert.ok(ok.ok);
  assert.deepEqual(ok.ok && [ok.value.from, ok.value.to, ok.value.confidence], [
    2018,
    null,
    "high",
  ]);
  // Years in either field and order; equal years collapse.
  const swapped = parseManualClaim(
    { ...base, yearFrom: "2019", yearTo: "2017" },
    2026,
  );
  assert.ok(
    swapped.ok && swapped.value.from === 2017 && swapped.value.to === 2019,
  );
  const only = parseManualClaim(
    { ...base, yearFrom: "", yearTo: "2015" },
    2026,
  );
  assert.ok(only.ok && only.value.from === 2015 && only.value.to === null);
  for (const bad of [
    { component: "pool" },
    { action: "demolition" },
    { stage: "unconfirmed" },
    { extent: "most" },
    { scope: "street" },
    { yearFrom: "19" },
    { yearFrom: "1700" },
    { yearFrom: "2028" }, // completed in the future
    { stage: "planned", yearFrom: "2001" },
  ])
    assert.equal(
      parseManualClaim({ ...base, ...bad }, 2026).ok,
      false,
      JSON.stringify(bad),
    );
});

test("pasted text: bounded, previewed without unconfirmed claims, labelled", () => {
  assert.equal(parseText("stutt").ok, false);
  assert.equal(parseText("x".repeat(8001)).ok, false);
  const claims = previewClaims(
    "Þak endurnýjað 2019. Líklega var skipt um glugga. Fyrirhugað er að skipta um skolplagnir.",
    "2024-01-01",
  );
  assert.ok(claims.length >= 2);
  assert.ok(claims.every((c) => c.stage !== "unconfirmed"));
  const roof = claims.find((c) => c.component === "roof");
  assert.ok(roof);
  assert.match(claimLabel(roof!), /^Þak: endurnýjun .*Lokið · 2019$/u);
  assert.equal(
    sourceLabel("astandsskyrsla", "  Verkís  2023 "),
    "Ástandsskýrsla: Verkís 2023",
  );
  assert.equal(sourceLabel("permit", ""), "Byggingarleyfi");
});
