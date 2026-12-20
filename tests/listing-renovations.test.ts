import { test } from "node:test";
import assert from "node:assert/strict";
import {
  EVIDENCE_MAX,
  extractRenovations,
  recordClaims,
  type Claim,
} from "../lib/listing-renovations";
import { matchesFilters } from "../lib/listing-filter";
import { listing } from "./fixtures/listings";

const text = (s: string) => extractRenovations(s, "2024-05-30T00:00:00Z");
// component, action, stage, scope, extent, from, to, estimated
const brief = (claims: Claim[]) =>
  claims.map((c) => [
    c.component,
    c.action,
    c.stage,
    c.scope,
    c.extent,
    c.from,
    c.to,
    c.estimated,
  ]);
const what = (claims: Claim[]) => claims.map((c) => [c.component, c.stage]);
test("Icelandic components retain action and scope, including glass vs windows", () => {
  for (const [sentence, component, action] of [
    ["Þak endurnýjað árið 2020", "roof", "replacement"],
    ["Skipt var um þakjárn árið 2019", "covering", "replacement"],
    ["Neysluvatnslagnir endurnýjaðar", "supply", "replacement"],
    ["Skolplagnir endurnýjaðar", "sewer", "replacement"],
    ["Skipt um alla glugga", "windows", "replacement"],
    ["Skipt var um gler í gluggum", "glass", "replacement"],
    ["Þak málað", "roof", "painting"],
    ["Húsið var tekið í gegn að utan", "exterior", "replacement"],
    ["Húsið heilmúrað", "rendering", "repair"],
    ["Sprunguviðgerðir framkvæmdar", "cracks", "repair"],
    ["Skipt um dren", "drainage", "replacement"],
    ["Svalir endurnýjaðar", "balconies", "replacement"],
    ["Rafmagn endurnýjað að hluta", "wiring", "replacement"],
    ["Nýtt eldhús", "kitchen", "replacement"],
    ["Baðherbergi endurnýjað", "bathroom", "replacement"],
    ["Húsið málað að utan", "exterior", "painting"],
    ["Skipt um ofna", "radiators", "replacement"],
    ["Ný hitaveitulögn", "heating", "replacement"],
  ]) {
    const found = text(sentence);
    assert.deepEqual(
      found.map((c) => [c.component, c.action, c.stage, c.verified]),
      [[component, action, "completed", false]],
      sentence,
    );
  }
  assert.equal(text("Skipt um alla glugga")[0].extent, "full");
  assert.equal(text("Nýir gluggar í suðurhlið")[0].extent, "partial");
  assert.equal(text("Rafmagn endurnýjað að hluta")[0].extent, "partial");
  assert.equal(text("Rafmagn í sameign endurnýjað")[0].scope, "building");
  assert.equal(text("Baðh. endurn. 2020")[0].scope, "unit");
  assert.equal(text("Skipt um alla glugga í íbúðinni")[0].scope, "unit");
  assert.deepEqual(text("Baðherbergi með glugga"), []);
});

test("relative years use publication, uncertain and negated work is not completed", () => {
  const relative = "Skipt var um glugga fyrir fimm árum";
  assert.equal(text(relative)[0].from, 2019);
  assert.equal(text(relative)[0].estimated, true);
  assert.equal(extractRenovations(relative, null)[0].from, null);
  for (const [s, stage] of [
    ["Ekki hefur verið skipt um glugga", "negated"],
    ["Fyrirhugað er að skipta um þak", "planned"],
    ["Hætt við að skipta um þak", "cancelled"],
    ["Verið er að skipta um þak", "underway"],
    ["Mælt er með að skipta um þak", "recommended"],
    ["Þarf að skipta um þak", "required"],
    ["Skipt um þak 2028", "unconfirmed"],
    ["Hugsanlega skipt um þak", "unconfirmed"],
  ])
    assert.equal(text(s)[0]?.stage, stage, s);
  const parts = text(
    "Ekki skipt um glugga en þak endurnýjað 2018–2019 og nýtt eldhús í fyrra.",
  );
  assert.deepEqual(
    parts.map((c) => [c.component, c.stage, c.from, c.to]),
    [
      ["windows", "negated", null, null],
      ["roof", "completed", 2018, 2019],
      ["kitchen", "completed", 2023, 2023],
    ],
  );
});

test("combined searches never infer missing, partial or conflicting replacements", () => {
  const firstSeen = "2026-01-01T00:00:00Z";
  const candidate = (s: string) => ({
    ...listing("A", { size: 105 }),
    firstSeen,
    renovations: recordClaims([], text(s), firstSeen),
  });
  const q = (s: string) =>
    matchesFilters(
      candidate(s),
      {
        postcode: "105,107,108",
        types: ["apartment"],
        minSize: 100,
        maxSize: 160,
        maxPrice: 110000000,
        projects: ["roof", "windows"],
        withinYears: 15,
      },
      Date.parse(firstSeen),
    );
  assert.ok(q("Skipt um alla glugga 2020. Þak endurnýjað 2015."));
  for (const s of [
    "",
    "Skipt um þak 2022.",
    "Skipt um þak. Gluggar endurnýjaðir 2020.",
    "Þak málað 2022. Gluggar endurnýjaðir 2020.",
    "Þak endurnýjað 2010. Gluggar endurnýjaðir 2020.",
    "Þak endurnýjað 2020. Nýir gluggar í suðurhlið 2021.",
    "Þak endurnýjað 2020. Gluggar endurnýjaðir 2020. Ekki skipt um glugga.",
  ])
    assert.equal(q(s), false, s);
  assert.ok(matchesFilters(candidate(""), { noHistory: true }));
  assert.equal(
    matchesFilters(candidate("Nýtt eldhús"), { noHistory: true }),
    false,
  );
});

test("grammatical variants, abbreviations and mixed capitalization", () => {
  for (const [sentence, expected] of [
    [
      "ÞAK ENDURNÝJAÐ ÁRIÐ 2020",
      [
        [
          "roof",
          "replacement",
          "completed",
          "building",
          "unknown",
          2020,
          2020,
          false,
        ],
      ],
    ],
    [
      "þakið var EndurNýjað á árinu 2012",
      [
        [
          "roof",
          "replacement",
          "completed",
          "building",
          "unknown",
          2012,
          2012,
          false,
        ],
      ],
    ],
    [
      "Gluggarnir voru endurnýjaðir",
      [
        [
          "windows",
          "replacement",
          "completed",
          "unknown",
          "unknown",
          null,
          null,
          false,
        ],
      ],
    ],
    [
      "Skipt var um þakið, gluggana og glerið 2016",
      [
        [
          "roof",
          "replacement",
          "completed",
          "building",
          "unknown",
          2016,
          2016,
          false,
        ],
        [
          "windows",
          "replacement",
          "completed",
          "unknown",
          "unknown",
          2016,
          2016,
          false,
        ],
        [
          "glass",
          "replacement",
          "completed",
          "unknown",
          "unknown",
          2016,
          2016,
          false,
        ],
      ],
    ],
    [
      "Neysluvatnslagnir voru endurnýjaðar árið 2012",
      [
        [
          "supply",
          "replacement",
          "completed",
          "unknown",
          "unknown",
          2012,
          2012,
          false,
        ],
      ],
    ],
    [
      "Skólplagnir endurnýjaðar",
      [
        [
          "sewer",
          "replacement",
          "completed",
          "unknown",
          "unknown",
          null,
          null,
          false,
        ],
      ],
    ],
    [
      "Þak endurn. 2015 skv. seljanda.",
      [
        [
          "roof",
          "replacement",
          "completed",
          "building",
          "unknown",
          2015,
          2015,
          false,
        ],
      ],
    ],
    [
      "Skipt um glugga ca. 2010. Þak gott.",
      [
        [
          "windows",
          "replacement",
          "completed",
          "unknown",
          "unknown",
          2010,
          2010,
          true,
        ],
      ],
    ],
    [
      "Gluggar endurnýjaðir u.þ.b. 2005",
      [
        [
          "windows",
          "replacement",
          "completed",
          "unknown",
          "unknown",
          2005,
          2005,
          true,
        ],
      ],
    ],
    [
      "Þak málað sl. sumar",
      [
        [
          "roof",
          "painting",
          "completed",
          "building",
          "unknown",
          2023,
          2023,
          true,
        ],
      ],
    ],
    [
      "Eldhúsið var tekið í gegn",
      [
        [
          "kitchen",
          "replacement",
          "completed",
          "unit",
          "unknown",
          null,
          null,
          false,
        ],
      ],
    ],
    [
      "Skólplagnir fóðraðar 2021",
      [
        [
          "sewer",
          "repair",
          "completed",
          "unknown",
          "unknown",
          2021,
          2021,
          false,
        ],
      ],
    ],
    [
      "Suðurgluggar endurnýjaðir 2012",
      [
        [
          "windows",
          "replacement",
          "completed",
          "unknown",
          "partial",
          2012,
          2012,
          false,
        ],
      ],
    ],
  ] as const)
    assert.deepEqual(brief(text(sentence)), expected, sentence);
  // The seller's word is weaker than a dated statement.
  assert.equal(text("Þak endurnýjað árið 2020")[0].confidence, "high");
  assert.equal(
    text("Að sögn seljanda var skipt um þak 2010")[0].confidence,
    "medium",
  );
});

test("negations and original parts are never completed work", () => {
  for (const [sentence, expected] of [
    ["Ekki hefur verið skipt um glugga", [["windows", "negated"]]],
    ["Gluggar eru upprunalegir", [["windows", "negated"]]],
    ["Óendurnýjað baðherbergi", [["bathroom", "negated"]]],
    [
      "Hvorki þak né gluggar hafa verið endurnýjuð",
      [
        ["roof", "negated"],
        ["windows", "negated"],
      ],
    ],
    ["Eldhús ekki endurnýjað", [["kitchen", "negated"]]],
    [
      "Þak var endurnýjað 2015 en ekki gluggar",
      [
        ["roof", "completed"],
        ["windows", "negated"],
      ],
    ],
    [
      "Ekki var skipt um glugga heldur gler",
      [
        ["windows", "negated"],
        ["glass", "completed"],
      ],
    ],
    [
      "Hvorki þak né gluggar hafa verið endurnýjuð en skipt var um gler 2019",
      [
        ["roof", "negated"],
        ["windows", "negated"],
        ["glass", "completed"],
      ],
    ],
    // "Not original" means replaced; "not only" is not a negation.
    ["Gluggar eru ekki upprunalegir", [["windows", "completed"]]],
    [
      "Ekki aðeins var skipt um glugga heldur líka þak",
      [
        ["windows", "completed"],
        ["roof", "completed"],
      ],
    ],
    // Not knowing, or not needing, is not a denial.
    ["Ekki er vitað hvenær skipt var um þak", [["roof", "unconfirmed"]]],
    ["Engin þörf á að skipta um glugga", [["windows", "unconfirmed"]]],
    // A negation without renovation wording is no claim at all.
    ["Þak lekur ekki", []],
  ] as const)
    assert.deepEqual(what(text(sentence)), expected, sentence);
  assert.equal(text("Gluggar eru upprunalegir")[0].action, "replacement");
});

test("planned, underway, required, recommended, cancelled and unconfirmed work", () => {
  for (const [sentence, expected] of [
    ["Fyrirhugað er að skipta um þak", [["roof", "planned"]]],
    [
      "Húsfélagið hefur samþykkt að mála húsið næsta sumar",
      [["exterior", "planned"]],
    ],
    ["Skipt verður um þak", [["roof", "planned"]]],
    ["Gluggar verða endurnýjaðir á næsta ári", [["windows", "planned"]]],
    ["Framkvæmdir við þak standa yfir", [["roof", "underway"]]],
    ["Verið er að endurnýja baðherbergi", [["bathroom", "underway"]]],
    ["Þarf að skipta um gler", [["glass", "required"]]],
    ["Kominn tími á að skipta um glugga", [["windows", "required"]]],
    ["Gæti þurft að skipta um glugga", [["windows", "required"]]],
    ["Mælt er með að drena", [["drainage", "recommended"]]],
    ["Æskilegt væri að endurnýja raflagnir", [["wiring", "recommended"]]],
    ["Hætt var við að skipta um glugga", [["windows", "cancelled"]]],
    ["Búið er að skipta um glugga", [["windows", "completed"]]],
    ["Var skipt um þak?", [["roof", "unconfirmed"]]],
    ["Líklega skipt um glugga fyrir 10 árum", [["windows", "unconfirmed"]]],
  ] as const)
    assert.deepEqual(what(text(sentence)), expected, sentence);
  const vote = text("Húsfélagið hefur samþykkt að mála húsið næsta sumar")[0];
  assert.deepEqual(
    [vote.action, vote.scope, vote.from, vote.estimated],
    ["painting", "building", 2025, true],
  );
  assert.equal(text("Gæti þurft að skipta um glugga")[0].confidence, "low");
  assert.equal(text("Var skipt um þak?")[0].confidence, "low");
});

test("relative dates are anchored to the publication date, never to today", () => {
  const at = (s: string, published: string | null) =>
    extractRenovations(s, published).map((c) => [c.from, c.to, c.estimated]);
  const may2024 = "2024-05-30T00:00:00Z",
    march2020 = "2020-03-01T00:00:00Z";
  for (const [s, published, expected] of [
    ["Skipt var um glugga fyrir fimm árum", may2024, [2019, 2019, true]],
    ["Skipt var um glugga fyrir fimm árum", march2020, [2015, 2015, true]],
    ["Nýtt eldhús í fyrra", may2024, [2023, 2023, true]],
    ["Skipt um þak fyrir 3 árum", may2024, [2021, 2021, true]],
    ["Þak málað sl. sumar", may2024, [2023, 2023, true]],
    ["Þak málað sl. sumar", march2020, [2019, 2019, true]],
    ["Skipt um þak í maí sl.", may2024, [2023, 2023, true]],
    ["Skipt var um glugga fyrir um 10 árum", may2024, [2013, 2015, true]],
    ["Gluggar endurnýjaðir fyrir rúmum 10 árum", may2024, [2013, 2014, true]],
    ["Þak endurnýjað fyrir 5-6 árum", may2024, [2018, 2019, true]],
    ["Skipt var um glugga fyrir fimm árum", null, [null, null, false]],
    [
      "Skipt var um glugga fyrir fimm árum",
      "ekki dagsetning",
      [null, null, false],
    ],
  ] as const)
    assert.deepEqual(at(s, published), [expected], `${s} @ ${published}`);
});

test("year ranges, approximations and years that are not renovation dates", () => {
  for (const s of [
    "Þak endurnýjað 2018-2019",
    "Þak endurnýjað 2018–2019",
    "Þak endurnýjað 2018 - 2019",
    "Þak endurnýjað á árunum 2018 til 2019",
    "Þak endurnýjað 2018-19",
  ]) {
    const [c] = text(s);
    assert.deepEqual([c.from, c.to, c.estimated], [2018, 2019, false], s);
  }
  for (const s of [
    "Þak endurnýjað um 2010",
    "Þak endurnýjað í kringum 2010",
    "Þak endurnýjað um árið 2010",
  ]) {
    const [c] = text(s);
    assert.deepEqual([c.from, c.to, c.estimated], [2010, 2010, true], s);
  }
  assert.deepEqual(brief(text("Húsið er byggt 1965 og þak endurnýjað 2010")), [
    [
      "roof",
      "replacement",
      "completed",
      "building",
      "unknown",
      2010,
      2010,
      false,
    ],
  ]);
  assert.deepEqual(
    text("Skipt um þak árið 2015 (kr. 2.500.000)").map((c) => c.from),
    [2015],
  );
  assert.deepEqual(
    text("Gluggar endurnýjaðir á níunda áratugnum").map((c) => [c.from, c.to]),
    [[1980, 1989]],
  );
});

test("glass is not a window replacement and paint is not a new roof", () => {
  assert.deepEqual(brief(text("Skipt var um gler")), [
    [
      "glass",
      "replacement",
      "completed",
      "unknown",
      "unknown",
      null,
      null,
      false,
    ],
  ]);
  assert.deepEqual(what(text("Skipt var um gler í öllum gluggum")), [
    ["glass", "completed"],
  ]);
  assert.deepEqual(brief(text("Þak málað")), [
    ["roof", "painting", "completed", "building", "unknown", null, null, false],
  ]);
  assert.deepEqual(
    text("Þak málað nýlega").map((c) => c.action),
    ["painting"],
  );
  const firstSeen = "2026-01-01T00:00:00Z";
  const found = (s: string, project: "roof" | "windows") =>
    matchesFilters(
      {
        ...listing("A"),
        firstSeen,
        renovations: recordClaims([], text(s), firstSeen),
      },
      { projects: [project], withinYears: 10 },
      Date.parse(firstSeen),
    );
  assert.equal(found("Skipt var um gler 2020", "windows"), false);
  assert.equal(found("Þak málað 2022", "roof"), false);
  assert.equal(found("Þak endurnýjað 2022", "roof"), true);
});

test("building or apartment scope, never building-level for kitchens and bathrooms unless stated", () => {
  for (const [sentence, expected] of [
    ["Í sameign var skipt um glugga", [["windows", "building"]]],
    ["Gluggar í blokkinni endurnýjaðir", [["windows", "building"]]],
    ["Húsfélagið lét skipta um ofna 2015", [["radiators", "building"]]],
    ["Skipt um ofna í íbúðinni", [["radiators", "unit"]]],
    ["Skipt um glugga", [["windows", "unknown"]]],
    ["Skipt um glugga í stofu og eldhúsi", [["windows", "unit"]]],
    ["Nýtt eldhús", [["kitchen", "unit"]]],
    ["Baðherbergi endurnýjað", [["bathroom", "unit"]]],
    ["Húsið var tekið í gegn og nýtt baðherbergi", [["bathroom", "unit"]]],
    [
      "Húsfélagið endurnýjaði baðherbergi og eldhús",
      [
        ["bathroom", "unit"],
        ["kitchen", "unit"],
      ],
    ],
    ["Baðherbergi í sameign endurnýjað", [["bathroom", "building"]]],
    ["Þak endurnýjað", [["roof", "building"]]],
  ] as const)
    assert.deepEqual(
      text(sentence).map((c) => [c.component, c.scope]),
      expected,
      sentence,
    );
});

test("several claims in one sentence keep their own years", () => {
  assert.deepEqual(brief(text("Þak og gluggar endurnýjaðir 2015")), [
    [
      "roof",
      "replacement",
      "completed",
      "building",
      "unknown",
      2015,
      2015,
      false,
    ],
    [
      "windows",
      "replacement",
      "completed",
      "unknown",
      "unknown",
      2015,
      2015,
      false,
    ],
  ]);
  assert.deepEqual(brief(text("Nýtt eldhús 2019 og baðherbergi 2021")), [
    [
      "kitchen",
      "replacement",
      "completed",
      "unit",
      "unknown",
      2019,
      2019,
      false,
    ],
    [
      "bathroom",
      "replacement",
      "completed",
      "unit",
      "unknown",
      2021,
      2021,
      false,
    ],
  ]);
  assert.deepEqual(brief(text("Skipt um þak 2015 og málað 2020")), [
    [
      "roof",
      "replacement",
      "completed",
      "building",
      "unknown",
      2015,
      2015,
      false,
    ],
    ["roof", "painting", "completed", "building", "unknown", 2020, 2020, false],
  ]);
  assert.deepEqual(brief(text("Húsið var sprunguviðgert og málað 2018")), [
    ["cracks", "repair", "completed", "building", "unknown", null, null, false],
    [
      "exterior",
      "painting",
      "completed",
      "building",
      "unknown",
      2018,
      2018,
      false,
    ],
  ]);
  // A described room after "og" is not part of the work.
  assert.deepEqual(
    what(text("Skipt var um þak 2015 og baðherbergi er rúmgott")),
    [["roof", "completed"]],
  );
  assert.deepEqual(
    what(text("Nýtt eldhús 2018, baðherbergi flísalagt í hólf og gólf")),
    [["kitchen", "completed"]],
  );
  // A garage or carport roof is not the building's roof.
  assert.deepEqual(text("Bílskúr með nýju þaki. Nýtt þak á bílskúr."), []);
  assert.deepEqual(what(text("Skipt um alla glugga og gler")), [
    ["windows", "completed"],
    ["glass", "completed"],
  ]);
  assert.deepEqual(
    text("Skipt um alla glugga og gler").map((c) => c.extent),
    ["full", "unknown"],
  );
  // Multi-component and undated claims are less certain than one dated claim.
  assert.equal(
    text("Þak og gluggar endurnýjaðir 2015")[0].confidence,
    "medium",
  );
});

test("a completion year after publication is unconfirmed", () => {
  const [late] = extractRenovations(
    "Skipt um þak 2028",
    "2024-05-30T00:00:00Z",
  );
  assert.deepEqual(
    [late.stage, late.confidence, late.from],
    ["unconfirmed", "low", 2028],
  );
  assert.equal(
    extractRenovations("Skipt um þak 2028", "2029-01-01T00:00:00Z")[0].stage,
    "completed",
  );
  assert.equal(text("Fyrirhugað er að skipta um þak 2026")[0].stage, "planned");
});

test("text without renovation content produces no claims", () => {
  for (const s of [
    "",
    "Gluggi í stofu",
    "Bjart eldhús",
    "Rúmgott baðherbergi",
    "Þak yfir bílastæði",
    "Baðherbergi með glugga",
    "Nýtt parket á stofu",
    "Svalir í suður með góðu útsýni.",
    "Íbúðin skiptist í forstofu, eldhús, baðherbergi og tvö svefnherbergi.",
    "Falleg og björt 3ja herbergja íbúð á 2. hæð. Stutt í skóla og þjónustu.",
    "Skólplagnir myndaðar 2020 og eru í góðu lagi.",
    "Húsið er byggt 1965.",
  ])
    assert.deepEqual(text(s), [], s);
});

test("a whole description yields short evidence for each claim and redacts contact details", () => {
  const description =
    "Falleg og björt 3ja herbergja íbúð á 2. hæð í góðu fjölbýlishúsi. " +
    "Eldhús með nýlegri innréttingu. Baðherbergi flísalagt, baðkar með sturtu. Gluggar og gler endurnýjað 2017. " +
    "Húsið var málað að utan sumarið 2021. Skipt um þakjárn 2015. Fyrirhugað er að skipta um svalahandrið. " +
    "Upprunalegar skolplagnir.";
  const claims = text(description);
  assert.deepEqual(brief(claims), [
    [
      "kitchen",
      "replacement",
      "completed",
      "unit",
      "unknown",
      null,
      null,
      false,
    ],
    [
      "windows",
      "replacement",
      "completed",
      "unknown",
      "unknown",
      2017,
      2017,
      false,
    ],
    [
      "glass",
      "replacement",
      "completed",
      "unknown",
      "unknown",
      2017,
      2017,
      false,
    ],
    [
      "exterior",
      "painting",
      "completed",
      "building",
      "unknown",
      2021,
      2021,
      false,
    ],
    [
      "covering",
      "replacement",
      "completed",
      "building",
      "unknown",
      2015,
      2015,
      false,
    ],
    [
      "balconies",
      "replacement",
      "planned",
      "unknown",
      "partial",
      null,
      null,
      false,
    ],
    [
      "sewer",
      "replacement",
      "negated",
      "unknown",
      "unknown",
      null,
      null,
      false,
    ],
  ]);
  assert.equal(claims[1].evidence, "Gluggar og gler endurnýjað 2017");
  for (const c of claims) {
    assert.ok(
      c.evidence &&
        c.evidence.length <= EVIDENCE_MAX &&
        description.includes(c.evidence),
      String(c.evidence),
    );
    assert.equal(c.verified, false);
  }

  const long =
    "Seljandi upplýsir að á árinu 2016 hafi að hans sögn og samkvæmt gögnum frá húsfélaginu " +
    "sem kaupendur geta fengið afhent hjá fasteignasala verið skipt um alla glugga í íbúðinni ásamt svalahurð";
  const [windows] = text(long);
  assert.equal(windows.component, "windows");
  assert.ok(
    windows.evidence!.length <= EVIDENCE_MAX &&
      windows.evidence!.includes("glugga"),
    String(windows.evidence),
  );

  const contact = text(
    "Skipt um ofna 2019, hafið samband í síma 899 1234 eða jon@example.is. Nýtt þak 2020 sjá www.example.is",
  );
  assert.deepEqual(what(contact), [
    ["radiators", "completed"],
    ["roof", "completed"],
  ]);
  for (const c of contact)
    assert.doesNotMatch(c.evidence ?? "", /899|1234|@|example/u);
});

test("a header list gives its items a stage without turning descriptions into claims", () => {
  const claims = text(
    "Framkvæmdir síðustu ára:\n- Þak 2015\n- Gluggar 2018\n- Bjart eldhús\n\nLýsing: Falleg íbúð.",
  );
  assert.deepEqual(
    claims.map((c) => [c.component, c.stage, c.from]),
    [
      ["roof", "completed", 2015],
      ["windows", "completed", 2018],
    ],
  );
  assert.equal(claims[0].evidence, "Framkvæmdir síðustu ára: Þak 2015");
  assert.deepEqual(
    text("Endurnýjað: þak 2015, gluggar og gler 2017.").map((c) => [
      c.component,
      c.action,
      c.from,
    ]),
    [
      ["roof", "replacement", 2015],
      ["windows", "replacement", 2017],
      ["glass", "replacement", 2017],
    ],
  );
});

test("extraction is deterministic and recordClaims ignores evidence when deduplicating", () => {
  const s =
    "Þak endurnýjað 2015. Skipt um glugga fyrir fimm árum. Fyrirhugað að mála húsið.";
  assert.deepEqual(text(s), text(s));
  const first = recordClaims(
    [],
    text("Þak endurnýjað 2015."),
    "2024-06-01T00:00:00Z",
  );
  // The excerpt is extracted, but kept out of the public listing snapshot.
  assert.equal(text("Þak endurnýjað 2015.")[0].evidence, "Þak endurnýjað 2015");
  assert.equal(first[0].evidence, undefined);
  const again = recordClaims(
    first,
    text("Á húsinu: þak endurnýjað 2015, vandað verk."),
    "2024-07-01T00:00:00Z",
  );
  assert.notEqual(
    text("Á húsinu: þak endurnýjað 2015, vandað verk.")[0].evidence,
    text("Þak endurnýjað 2015.")[0].evidence,
  );
  assert.equal(again.length, 1);
  assert.equal(again[0].discoveredAt, "2024-06-01T00:00:00Z");
});
