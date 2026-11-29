import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  buildAddressIndex,
  geocode,
  listingType,
  parseDetailCoordinates,
  parsePrice,
  parseResultsPage,
  splitAddress,
} from "../lib/listings-scrape";
import {
  parseListingFilters,
  serializeListingFilters,
} from "../lib/listing-filters";

test("parses a Visir results page into unique listing cards", () => {
  const html = readFileSync("tests/fixtures/visir-results.html", "utf8");
  const { cards, total, pages } = parseResultsPage(html);
  assert.equal(total, 13379);
  assert.equal(pages, 558);
  assert.equal(new Set(cards.map((c) => c.id)).size, cards.length);
  assert.ok(cards.length >= 24);
  const c = cards.find((c) => c.id === "1160533")!;
  assert.deepEqual(
    {
      address: c.address,
      street: c.street,
      houseNumber: c.houseNumber,
      postcode: c.postcode,
      town: c.town,
      category: c.category,
      type: c.type,
      size: c.size,
      rooms: c.rooms,
      bathrooms: c.bathrooms,
      bedrooms: c.bedrooms,
      price: c.price,
    },
    {
      address: "Naustavör 9",
      street: "Naustavör",
      houseNumber: "9",
      postcode: "200",
      town: "Kópavogur",
      category: "Fjölbýli",
      type: "apartment",
      size: 135.9,
      rooms: 4,
      bathrooms: 1,
      bedrooms: 3,
      price: 132_500_000,
    },
  );
  assert.ok(c.image && !c.image.includes("staticmap"));
});

test("price, address and category parsing", () => {
  assert.equal(parsePrice("77.900.000 kr."), 77_900_000);
  assert.equal(parsePrice("Tilboð"), null);
  assert.equal(parsePrice(""), null);
  assert.deepEqual(splitAddress("Hraunbær 102b"), {
    street: "Hraunbær",
    houseNumber: "102b",
  });
  assert.deepEqual(splitAddress("Vorbraut 14 íb 302"), {
    street: "Vorbraut",
    houseNumber: "14",
  });
  assert.deepEqual(splitAddress("Naustavör 9 íbúð 301"), {
    street: "Naustavör",
    houseNumber: "9",
  });
  assert.deepEqual(splitAddress("Ástún"), {
    street: "Ástún",
    houseNumber: null,
  });
  assert.equal(listingType("Raðhús/Parhús"), "house");
  assert.equal(listingType("Hæð"), "apartment");
  assert.equal(listingType("Sumarhús"), "summer");
  assert.equal(listingType("Atvinnuhúsnæði"), "other");
});

test("detail page coordinates", () => {
  assert.deepEqual(
    parseDetailCoordinates("var x = {lat: 64.11566223, lng: -21.9269631};"),
    [-21.9269631, 64.11566223],
  );
  assert.equal(parseDetailCoordinates("lat: 10.1, lng: 10.1"), null);
});

test("geocodes only unambiguous Staðfangaskrá addresses", () => {
  const row = (o: Record<string, string>) => ({
    yfirfarid: "1",
    bokst: "",
    heiti_tgf: o.heiti_nf,
    ...o,
  });
  const index = buildAddressIndex([
    row({
      heiti_nf: "Naustavör",
      husnr: "9",
      postnr: "200",
      n_hnit_wgs84: "64.1156",
      e_hnit_wgs84: "-21.9269",
    }),
    row({
      heiti_nf: "Aðalgata",
      husnr: "1",
      postnr: "600",
      n_hnit_wgs84: "65.68",
      e_hnit_wgs84: "-18.09",
    }),
    // Same key, far apart → ambiguous, rejected.
    row({
      heiti_nf: "Aðalgata",
      husnr: "1",
      postnr: "600",
      n_hnit_wgs84: "65.70",
      e_hnit_wgs84: "-18.09",
    }),
    row({
      heiti_nf: "Hraunbær",
      husnr: "102",
      bokst: "B",
      postnr: "110",
      n_hnit_wgs84: "64.12",
      e_hnit_wgs84: "-21.8",
    }),
  ]);
  assert.deepEqual(
    geocode(index, { street: "naustavör", houseNumber: "9", postcode: "200" }),
    [-21.9269, 64.1156],
  );
  assert.equal(
    geocode(index, { street: "Aðalgata", houseNumber: "1", postcode: "600" }),
    null,
  );
  assert.deepEqual(
    geocode(index, {
      street: "Hraunbær",
      houseNumber: "102b",
      postcode: "110",
    }),
    [-21.8, 64.12],
  );
  assert.equal(
    geocode(index, { street: "Hraunbær", houseNumber: "102", postcode: "110" }),
    null,
  );
  assert.equal(
    geocode(index, { street: "Ástún", houseNumber: null, postcode: "200" }),
    null,
  );
});

test("listing filters round-trip through the URL", () => {
  const f = parseListingFilters({
    q: "Kópavogur",
    type: "house",
    maxPrice: "120",
    rooms: "9",
    sort: "bogus",
    inView: "0",
  });
  assert.equal(f.type, "house");
  assert.equal(f.rooms, 5);
  assert.equal(f.sort, "new");
  assert.equal(f.inView, false);
  assert.deepEqual(
    parseListingFilters(
      Object.fromEntries(new URLSearchParams(serializeListingFilters(f))),
    ),
    f,
  );
  assert.equal(serializeListingFilters(parseListingFilters({})), "");
});
