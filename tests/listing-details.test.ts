// Advertisement page parser (D31): photos, description, facts and features
// from a fasteignir.visir.is /property/<id>/ page. Synthetic fixture.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  htmlToText,
  parseIcelandicDate,
  parseKronur,
  parseVisirDetail,
  photosOf,
} from "../lib/listing-details";
import { extractRenovations } from "../lib/listing-renovations";

const html = readFileSync("tests/fixtures/visir-property.html", "utf8");

test("parses the facts, features and dates of an advertisement page", () => {
  const d = parseVisirDetail(html, "9000001");
  assert.ok(d);
  assert.deepEqual(
    {
      fastnum: d.fastnum,
      builtYear: d.builtYear,
      areaM2: d.areaM2,
      rooms: d.rooms,
      bathrooms: d.bathrooms,
      bedrooms: d.bedrooms,
      fasteignamat: d.fasteignamat,
      brunabotamat: d.brunabotamat,
      encumbrances: d.encumbrances,
      listedOn: d.listedOn,
      agency: d.agency,
      category: d.category,
      title: d.title,
      price: d.price,
      features: d.features,
    },
    {
      fastnum: "2012345",
      builtYear: 1962,
      areaM2: 82.4,
      rooms: 3,
      bathrooms: 1,
      bedrooms: 2,
      fasteignamat: 58_150_000,
      brunabotamat: 41_000_000,
      encumbrances: null, // "0 kr."
      listedOn: "2026-07-04",
      agency: "Prófun fasteignasala",
      category: "fjölbýlishús",
      title: "Prófunargata 5",
      price: 64_900_000,
      features: ["Lyfta", "Sameiginl. inngangur"],
    },
  );
});

test("keeps only this advertisement's photos, largest and small size of each", () => {
  const { images, thumbnails } = photosOf(html, "9000001");
  const base = "https://api-beta.fasteignir.is/pictures/9000001/";
  assert.deepEqual(images, [
    `${base}${"a".repeat(32)}-970x620.jpg`,
    `${base}${"b".repeat(32)}-970x620.jpg`,
    `${base}${"c".repeat(32)}-810x524.jpg`,
  ]);
  assert.deepEqual(thumbnails, [
    `${base}${"a".repeat(32)}-310x200.jpg`,
    `${base}${"b".repeat(32)}-310x200.jpg`,
    `${base}${"c".repeat(32)}-310x200.jpg`,
  ]);
  // The static map and other advertisements' photos are left out.
  assert.ok(
    !images.some((u) => u.includes("staticmap") || u.includes("9000099")),
  );
});

test("description becomes plain text with line breaks and no markup", () => {
  const d = parseVisirDetail(html, "9000001")!;
  assert.equal(
    d.description,
    [
      "Prófun fasteignasala kynnir: bjarta íbúð á 2. hæð.",
      "Þak var endurnýjað árið 2019 og gluggar 2021.",
      "Nánari lýsing:",
      "Eldhús: ný innrétting.",
      "",
      "• Geymsla",
      "• Svalir",
    ].join("\n"),
  );
  assert.ok(!d.description!.includes("alert"));
  // The renovation extractor reads it.
  const claims = extractRenovations(d.description!, "2026-07-04T12:00:00Z");
  assert.ok(claims.some((c) => c.component === "roof" && c.to === 2019));
  assert.equal(htmlToText("a&nbsp;b<br>c<p>d</p>"), "a b\nc\nd");
});

test("a page that is not an advertisement gives null", () => {
  assert.equal(
    parseVisirDetail(
      "<html><body><h1>Síða fannst ekki</h1></body></html>",
      "1",
    ),
    null,
  );
});

test("Icelandic dates and krónur", () => {
  assert.equal(parseIcelandicDate("Skráð 21. des. 2026"), "2026-12-21");
  assert.equal(parseIcelandicDate("27. ágú. 2026"), "2026-08-27");
  assert.equal(parseIcelandicDate("3. maí 2025"), "2025-05-03");
  assert.equal(parseIcelandicDate("1. foo. 2026"), null);
  assert.equal(parseKronur("54.900.000 kr."), 54_900_000);
  assert.equal(parseKronur("0 kr."), null);
  assert.equal(parseKronur(""), null);
});
