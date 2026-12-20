// Listing analytics and advertisement search against PostgreSQL
// (migration 0011, lib/listing-analytics.ts, lib/listing-search.ts).
// Synthetic data only: Prófunargata, fastnum 91000xx.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import { listingMarket, type MarketRow } from "../../lib/listing-analytics";
import { parseSearch, searchListings } from "../../lib/listing-search";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
const NOW = new Date("2026-12-20T12:00:00Z");
const START = "2026-10-01T00:00:00Z"; // the source's first sync
const LAST = "2026-12-20T10:00:00Z";
const day = 86_400_000;
const iso = (t: string | number) => new Date(t).toISOString();
const plus = (t: string, days: number) => iso(Date.parse(t) + days * day);
const ANALYTICS_SCOPE = "101-110";
const SEARCH_SCOPE = "101-229";

type L = {
  id: string;
  key: string;
  postcode: string;
  type?: string;
  status?: string;
  first: string;
  last?: string;
  removedAt?: string;
  prices: [string, number | null][];
  fastnum?: string;
  heinum?: string;
  area?: number;
  bedrooms?: number;
  sold?: { date: string; price: number };
  fixture?: boolean;
  lonlat?: [number, number];
};

async function add(l: L) {
  const prices = l.prices.filter((p) => p[1] !== null).map((p) => p[1]);
  const r = await db!.query<{ listing_id: number }>(
    `INSERT INTO core.listings (source_code, provider_listing_id, fixture, url, status, first_seen_at, last_seen_at, removed_at,
       original_price, current_price, address_text, street, house_number, postcode, municipality, property_type, area_m2, bedrooms,
       fastnum, heinum, match_status, property_key, payload_hash, sold_price, sold_date, geom)
     VALUES ('listings_fixture', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'Prófunargata', '5', $11, 'Reykjavík', $12, $13, $14,
       $15, $16, $17, $18, 'h', $19, $20, CASE WHEN $21::float8 IS NULL THEN NULL ELSE ST_SetSRID(ST_MakePoint($21, $22), 4326) END)
     RETURNING listing_id`,
    [
      l.id,
      l.fixture ?? false,
      `https://example.test/${l.id}`,
      l.status ?? "active",
      l.first,
      l.last ?? LAST,
      l.removedAt ?? null,
      prices[0] ?? null,
      prices.at(-1) ?? null,
      `Prófunargata 5 (${l.id}), ${l.postcode} Reykjavík`,
      l.postcode,
      l.type ?? "apartment",
      l.area ?? 80,
      l.bedrooms ?? 2,
      l.fastnum ?? null,
      l.heinum ?? null,
      l.fastnum || l.heinum ? "auto_accepted" : "unmatched",
      l.key,
      l.sold?.price ?? null,
      l.sold?.date ?? null,
      l.lonlat?.[0] ?? null,
      l.lonlat?.[1] ?? null,
    ],
  );
  const id = r.rows[0].listing_id;
  let previous: number | null = null;
  for (const [at, price] of l.prices) {
    await db!.query(
      "INSERT INTO core.listing_price_history (listing_id, observed_at, price, previous_price) VALUES ($1, $2, $3, $4)",
      [id, at, price, previous],
    );
    previous = price;
  }
  return id;
}

before(async () => {
  db = await freshDatabase();
  if (!db) return;
  // Register: one unit (1966) and an address whose units are all from 1975.
  await db.query(
    "INSERT INTO core.land_parcels (landnr) VALUES ('810001'), ('810002')",
  );
  const b = await db.query<{ building_id: number }>(
    `INSERT INTO core.buildings (landnr, matshluti, built_year) VALUES ('810001', '01', 1966), ('810002', '01', 1975)
     RETURNING building_id`,
  );
  await db.query(
    `INSERT INTO core.addresses (heinum, landnr, street, house_number, postcode, normalized_key, location_status)
     VALUES ('9100001', '810001', 'Prófunargata', 5, '105', 'profunargata 5', 'single'),
            ('9100002', '810002', 'Prófunargata', 7, '105', 'profunargata 7', 'single')`,
  );
  await db.query(
    `INSERT INTO core.property_units (fastnum, heinum, building_id, built_year) VALUES
       ('9100001', '9100001', $1, 1966), ('9100011', '9100002', $2, 1975), ('9100012', '9100002', $2, 1975)`,
    [b.rows[0].building_id, b.rows[1].building_id],
  );

  // P1: on the market when collection began, advertised by two agencies;
  // both cut to 58 m. on the same day (one reduction of the property).
  await add({
    id: "L1",
    key: "fn:9100001",
    postcode: "105",
    first: START,
    fastnum: "9100001",
    heinum: "9100001",
    prices: [
      [START, 60e6],
      ["2026-12-10T09:00:00Z", 58e6],
    ],
    lonlat: [-21.9, 64.14],
  });
  await add({
    id: "L2",
    key: "fn:9100001",
    postcode: "105",
    first: "2026-11-05T09:00:00Z",
    fastnum: "9100001",
    heinum: "9100001",
    prices: [
      ["2026-11-05T09:00:00Z", 59e6],
      ["2026-12-10T09:00:00Z", 58e6],
    ],
  });
  // P3: new in October, matched to the address only, cut twice.
  await add({
    id: "L3",
    key: "ad:9100002|",
    postcode: "105",
    type: "house",
    first: "2026-10-10T09:00:00Z",
    heinum: "9100002",
    area: 160,
    bedrooms: 4,
    prices: [
      ["2026-10-10T09:00:00Z", 80e6],
      ["2026-11-15T09:00:00Z", 76e6],
      ["2026-12-05T09:00:00Z", 73e6],
    ],
  });
  // R1–R5: new, seen 10–50 days, removed in November.
  for (const [i, d] of [10, 20, 30, 40, 50].entries()) {
    const first = "2026-10-01T06:00:00Z";
    await add({
      id: `R${i + 1}`,
      key: `src:listings_fixture:R${i + 1}`,
      postcode: "108",
      first,
      last: plus(first, d),
      removedAt: "2026-11-25T06:00:00Z",
      status: "removed",
      prices: [[first, 50e6]],
    });
  }
  // P4: new in late November, removed in December after 7 days.
  await add({
    id: "L4",
    key: "src:listings_fixture:L4",
    postcode: "108",
    first: "2026-11-25T06:00:00Z",
    last: "2026-12-02T06:00:00Z",
    removedAt: "2026-12-04T06:00:00Z",
    status: "removed",
    prices: [["2026-11-25T06:00:00Z", 40e6]],
  });
  // P10: on the market at the start, cut 50 → 48 m., sold for 47 m.
  await add({
    id: "L10",
    key: "fn:9100010",
    postcode: "105",
    first: START,
    status: "sold_confirmed",
    fastnum: "9100010",
    prices: [
      [START, 50e6],
      ["2026-10-15T09:00:00Z", 48e6],
    ],
    sold: { date: "2026-11-20", price: 47e6 },
  });
  // S1–S5: new on 5 October, asking 100 m., sold for 95–99 m. in December.
  for (let i = 0; i < 5; i++)
    await add({
      id: `S${i + 1}`,
      key: `fn:91000${20 + i}`,
      postcode: "110",
      first: "2026-10-05T00:00:00Z",
      last: "2026-12-10T00:00:00Z",
      status: "sold_confirmed",
      fastnum: `91000${20 + i}`,
      prices: [["2026-10-05T00:00:00Z", 100e6]],
      sold: { date: `2026-12-0${i + 1}`, price: (95 + i) * 1e6 },
    });
  // P11: missed the latest sync.
  await add({
    id: "L11",
    key: "src:listings_fixture:L11",
    postcode: "101",
    first: START,
    last: "2026-12-19T10:00:00Z",
    status: "unavailable",
    prices: [[START, 30e6]],
  });
  // Outside both scopes, and a fixture: never counted.
  await add({
    id: "L12",
    key: "src:listings_fixture:L12",
    postcode: "300",
    first: START,
    prices: [[START, 10e6]],
  });
  await add({
    id: "F1",
    key: "src:listings_fixture:F1",
    postcode: "105",
    first: START,
    fixture: true,
    prices: [[START, 10e6]],
  });
  // RC (postcode 200: search scope only): cut 10 % three days ago.
  const now = Date.now();
  await add({
    id: "RC",
    key: "src:listings_fixture:RC",
    postcode: "200",
    first: iso(now - 10 * day),
    last: iso(now - 3600_000),
    prices: [
      [iso(now - 10 * day), 50e6],
      [iso(now - 3 * day), 45e6],
    ],
  });
});

after(async () => {
  await db?.end();
});

const month = (rows: MarketRow[], m: string) =>
  rows.find((r) => r.month === m)!;

test("the view exposes derived facts and the site role may read it", async (t) => {
  if (!db) return t.skip("no database server");
  const r = await db.query(
    `SELECT provider_listing_id AS id, in_first_sync, days_known, days_on_market, reductions, built_year, built_year_source, price_per_m2
     FROM analytics.listing_facts ORDER BY provider_listing_id`,
  );
  const by = Object.fromEntries(r.rows.map((x) => [x.id, x]));
  assert.equal(by.F1, undefined, "fixtures are excluded");
  assert.equal(by.L1.in_first_sync, true);
  assert.equal(by.L1.days_known, false);
  assert.equal(by.L1.days_on_market, 80); // a lower bound
  assert.equal(by.L1.built_year, 1966);
  assert.equal(by.L1.built_year_source, "unit");
  assert.equal(by.L1.price_per_m2, 725_000);
  assert.equal(by.L3.days_known, true);
  assert.equal(by.L3.reductions, 2);
  assert.equal(by.L3.built_year, 1975);
  assert.equal(by.L3.built_year_source, "address");
  assert.equal(by.R3.days_on_market, 30);
  assert.equal(by.RC.built_year, null);
  const role = await db.query(
    "SELECT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web') AS e",
  );
  if (role.rows[0].e) {
    const p = await db.query(
      "SELECT has_table_privilege('fasteign_web', 'analytics.listing_facts', 'SELECT') AS ok",
    );
    assert.equal(p.rows[0].ok, true);
  }
});

test("listing market: counts per property, months, suppression", async (t) => {
  if (!db) return t.skip("no database server");
  const m = (await listingMarket(
    db,
    { dimension: "postcode", period: "allt" },
    { now: NOW, scope: ANALYTICS_SCOPE },
  ))!;
  assert.ok(m);
  assert.equal(m.window.startedAt, iso(START));
  assert.equal(m.window.publishedKnown, 0);
  assert.deepEqual(m.current, {
    properties: 2, // P1 (two ads) and P3
    ads: 3,
    unavailable: 1,
    baseline: 1,
    newSinceStart: 12,
    reducedProperties: 3, // P1, P3, P10
    sold: 6,
    age: {
      median: { n: 1, value: null, flag: "suppressed" },
      censored: 1,
    },
  });
  assert.deepEqual(
    m.months.map((r) => r.month),
    ["2026-12", "2026-11", "2026-10"],
  );
  const oct = month(m.months, "2026-10"),
    nov = month(m.months, "2026-11"),
    dec = month(m.months, "2026-12");
  assert.equal(oct.inventory, 11);
  assert.equal(nov.inventory, 9);
  assert.equal(dec.inventory, 2);
  assert.deepEqual(
    [oct.newListings, nov.newListings, dec.newListings],
    [11, 1, 0],
  );
  assert.deepEqual([oct.removed, nov.removed, dec.removed], [0, 5, 1]);
  assert.deepEqual([oct.sold, nov.sold, dec.sold], [0, 1, 5]);
  // November: five removed spells of 10–50 days (shown, flagged as few).
  assert.deepEqual(nov.daysOnMarket.median, { n: 5, value: 30, flag: "low" });
  assert.deepEqual(nov.daysOnMarket.mean, { n: 5, value: 30, flag: "low" });
  assert.equal(nov.daysOnMarket.censored, 1); // P10 started before collection
  // December: 7 days (P4) and 57–61 days (S1–S5).
  assert.deepEqual(dec.daysOnMarket.median, { n: 6, value: 58.5, flag: "low" });
  // Sales vs asking: a percentage, never a mixed price.
  assert.deepEqual(dec.saleVsLast, { n: 5, value: -3, flag: "low" });
  assert.deepEqual(dec.saleVsOriginal, { n: 5, value: -3, flag: "low" });
  assert.equal(nov.saleVsLast.flag, "suppressed"); // a single sale
  assert.equal(nov.saleVsLast.value, null);
  // Reductions: the same cut on two ads of P1 counts once.
  assert.deepEqual(
    [oct, nov, dec].map((r) => [r.reductions.events, r.reductions.properties]),
    [
      [1, 1],
      [1, 1],
      [2, 2],
    ],
  );
  assert.equal(dec.reductions.medianPct.flag, "suppressed");

  const g = Object.fromEntries(m.groups.map((r) => [r.group, r]));
  assert.deepEqual(Object.keys(g).sort(), ["101", "105", "108", "110"]);
  assert.equal(g["105"].label, "105 Reykjavík");
  assert.equal(g["105"].inventory, 2);
  assert.equal(g["105"].reductions.events, 4);
  assert.equal(g["108"].removed, 6);
  assert.deepEqual(g["108"].daysOnMarket.median, {
    n: 6,
    value: 25,
    flag: "low",
  });
  assert.equal(g["110"].sold, 5);
  assert.deepEqual(g["110"].saleVsLast, { n: 5, value: -3, flag: "low" });
  assert.equal(g["101"].inventory, 0);
});

test("listing market: periods, groups and an empty scope", async (t) => {
  if (!db) return t.skip("no database server");
  const short = (await listingMarket(
    db,
    { dimension: "type", period: "3" },
    { now: NOW, scope: ANALYTICS_SCOPE },
  ))!;
  assert.deepEqual(
    short.months.map((r) => r.month),
    ["2026-12", "2026-11", "2026-10"],
  );
  const types = Object.fromEntries(short.groups.map((r) => [r.group, r]));
  assert.equal(types.house.label, "Einbýli");
  assert.equal(types.house.inventory, 1);
  assert.equal(types.apartment.inventory, 1);
  const one = (await listingMarket(
    db,
    { dimension: "all", period: "allt" },
    { now: NOW, scope: ANALYTICS_SCOPE },
  ))!;
  assert.equal(one.groups.length, 1);
  assert.equal(one.groups[0].inventory, 2);
  assert.equal(one.groups[0].newListings, 12);
  assert.equal(
    await listingMarket(db, undefined, { now: NOW, scope: "900-999" }),
    null,
  );
});

const search = (p: Record<string, string | string[]>) =>
  searchListings(db!, parseSearch(p).filters, { scope: SEARCH_SCOPE });

test("search: one row per property, scope, fixtures and status", async (t) => {
  if (!db) return t.skip("no database server");
  const r = await search({});
  assert.equal(r.total, 3); // P1, P3, RC
  assert.equal(r.ads, 4);
  assert.equal(r.unknown, 0);
  const p1 = r.rows.find((x) => x.fastnum === "9100001")!;
  assert.equal(p1.ads, 2);
  assert.equal(p1.daysKnown, false);
  assert.equal(p1.builtYear, 1966);
  assert.ok(!r.rows.some((x) => x.postcode === "300"));
  assert.equal(r.rows[0].providerListingId, "RC"); // newest first
  const sold = await search({ stada: "seld" });
  assert.equal(sold.total, 6);
  assert.ok(sold.rows.every((x) => x.status === "sold_confirmed"));
  const cheap = await search({ rada: "verd_upp", verd_til: "60" });
  assert.deepEqual(
    cheap.rows.map((x) => x.price),
    [45e6, 58e6],
  );
});

test("search: unknown data is not false", async (t) => {
  if (!db) return t.skip("no database server");
  // > 90 days: P1 has been seen 80 days but was listed before we started.
  const long = await search({ yfir90: "1" });
  assert.equal(long.total, 0);
  assert.equal(long.unknown, 1);
  const longAll = await search({ yfir90: "1", othekkt: "1" });
  assert.equal(longAll.total, 1);
  assert.equal(longAll.rows[0].fastnum, "9100001");
  // Two or more reductions: certain for P3, unknown for P1.
  const many = await search({ margar: "1" });
  assert.deepEqual(
    many.rows.map((x) => x.providerListingId),
    ["L3"],
  );
  assert.equal(many.unknown, 1);
  // Large recent cut: RC certainly; nobody else is unknown.
  const recent = await search({ nyleg: "1" });
  assert.deepEqual(
    recent.rows.map((x) => x.providerListingId),
    ["RC"],
  );
  assert.equal(recent.unknown, 0);
  // Construction year from the register; RC has none, so it is unknown.
  const newer = await search({ ar_fra: "1970" });
  assert.deepEqual(
    newer.rows.map((x) => [x.providerListingId, x.builtYearSource]),
    [["L3", "address"]],
  );
  assert.equal(newer.unknown, 1);
  // Days at most 30: RC is certain, P1 is certainly longer (≥ 80).
  const fresh = await search({ dagar_til: "30" });
  assert.deepEqual(
    fresh.rows.map((x) => x.providerListingId),
    ["RC"],
  );
  assert.equal(fresh.unknown, 0);
});

test("search: paging past the end, filters and the map", async (t) => {
  if (!db) return t.skip("no database server");
  const far = await search({ sida: "7" });
  assert.equal(far.page, 1);
  assert.equal(far.rows.length, 3);
  const street = await search({ gata: "prófun", pnr: "105, 200" });
  assert.equal(street.total, 3);
  const none = await search({ gata: "Engin" });
  assert.equal(none.total, 0);
  assert.equal(none.rows.length, 0);
  const typed = await search({ tegund: "house", fm_fra: "100" });
  assert.deepEqual(
    typed.rows.map((x) => x.providerListingId),
    ["L3"],
  );
  const map = await search({ synd: "kort" });
  assert.equal(map.total, 3);
  assert.equal(map.mapped, 1); // only L1 has a location
});
