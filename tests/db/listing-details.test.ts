// Advertisement pages against PostgreSQL (D31, migration 0018): stored
// photos, description and facts, the stated fastanúmer matching the unit,
// renovation claims from the description, retry and refresh rules, cover
// photos from the search, and the feature filter. Synthetic data only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import type pg from "pg";
import {
  readDetails,
  refreshDescribed,
  type PageFetcher,
} from "../../lib/etl/listings/details";
import { DESCRIBED_VERSION } from "../../lib/listing-features";
import { syncProvider } from "../../lib/etl/listings/sync";
import { runJob, syncJobDefinitions, type Job } from "../../lib/etl/runner";
import { loadKaupskra } from "../../lib/etl/sources/kaupskra";
import { buildAddresses } from "../../lib/etl/sources/stadfangaskra";
import { loadAd } from "../../lib/listing-ad";
import { parseSearch, searchListings } from "../../lib/listing-search";
import { buildListingsResponse } from "../../lib/listing-api";
import { databaseHistory, databaseSnapshot } from "../../lib/til-solu-db";
import type {
  FetchResult,
  ListingProvider,
  ProviderListing,
} from "../../lib/listing-types";
import { freshDatabase, kaupskraFile } from "./helpers";

const SOURCE = "listings_fixture";
const page = readFileSync("tests/fixtures/visir-property.html", "utf8");
let db: pg.Pool | null = null;
let result: FetchResult;
let fetcher: PageFetcher;
let summary: Awaited<ReturnType<typeof readDetails>> | null = null;
const provider: ListingProvider = {
  info: {
    id: "fixture",
    name: "Prófun",
    attribution: "Prófun",
    homepage: "https://example.test/",
    expectedIntervalHours: 3,
    fixture: false,
  },
  configured: () => true,
  fetch: async () => result,
};
const syncJob: Job = {
  name: "test_sync",
  description: "t",
  frequency: "every_3h",
  async run(ctx) {
    const o = await syncProvider(ctx, provider, result);
    if (o.status === "failed") throw Error(o.error);
  },
};
const detailsJob: Job = {
  name: "test_details",
  description: "t",
  frequency: "every_3h",
  async run(ctx) {
    summary = await readDetails(ctx, fetcher, { pauseMs: 0, source: SOURCE });
  },
};
const listing = (
  id: string,
  price: number,
  extra: Partial<ProviderListing> = {},
): ProviderListing => ({
  providerId: id,
  url: `https://example.test/property/${id}/`,
  status: "active",
  providerStatus: null,
  address: {
    street: "Prófunargata",
    number: "5",
    unit: null,
    postcode: "108",
    municipality: "Reykjavík",
  },
  location: { coordinates: [-21.86, 64.13], precision: "exact" },
  price,
  type: "apartment",
  size: 82.4,
  rooms: 3,
  bedrooms: 2,
  built: null,
  fastnum: null,
  openHouse: null,
  image: `https://api-beta.fasteignir.is/pictures/${id}/cover-469x310.jpg`,
  sourceUpdated: null,
  ...extra,
});
const sync = (listings: ProviderListing[], at: string) => {
  result = { ok: true, listings, rejected: 0, fetchedAt: at, observedAt: at };
  return runJob(syncJob, { trigger: "manual" }, db!);
};
const id = async (provider: string) =>
  Number(
    (
      await db!.query(
        "SELECT listing_id FROM core.listings WHERE source_code = $1 AND provider_listing_id = $2",
        [SOURCE, provider],
      )
    ).rows[0].listing_id,
  );

before(async () => {
  db = await freshDatabase([syncJob, detailsJob]);
  if (!db) return;
  await db.query(
    "UPDATE ops.data_sources SET enabled = true WHERE source_code = $1",
    [SOURCE],
  );
  const { addresses } = buildAddresses([
    {
      hnitnum: "1",
      heinum: "9000005",
      landnr: "800001",
      svfnr: "0000",
      postnr: "108",
      heiti_nf: "Prófunargata",
      heiti_tgf: "Prófunargötu",
      husnr: "5",
      bokst: "",
      vidsk: "",
      serheiti: "",
      n_hnit_wgs84: "64.13",
      e_hnit_wgs84: "-21.86",
      yfirfarid: "1",
      teghnit: "2",
      nakv_xy: "",
    },
  ]);
  await db.query("INSERT INTO core.land_parcels (landnr) VALUES ('800001')");
  for (const a of addresses)
    await db.query(
      "INSERT INTO core.addresses (heinum, landnr, street, house_number, postcode, normalized_key, location_status, geom) VALUES ($1, $2, $3, $4, $5, $6, 'single', ST_SetSRID(ST_MakePoint(-21.86, 64.13), 4326))",
      [a.heinum, a.landnr, a.street, a.houseNumber, a.postcode, a.key],
    );
  // Two flats at the address; the advertisement page names 2012345.
  const k: Job = {
    name: "test_k",
    description: "t",
    source: "hms_kaupskra",
    frequency: "daily",
    run: (ctx) =>
      loadKaupskra(
        ctx,
        {
          bytes: kaupskraFile([
            {
              id: "5001",
              fastnum: "2012345",
              fepilog: "010201",
              area: "82.4",
              date: "2025-03-01",
              registered: "2025-03-10",
            },
            {
              id: "5002",
              fastnum: "2012346",
              fepilog: "010202",
              area: "82.4",
              date: "2025-04-01",
              registered: "2025-04-10",
            },
          ]),
          url: null,
          retrievedAt: new Date().toISOString(),
        },
        { today: "2026-12-20" },
      ).then(() => undefined),
  };
  await syncJobDefinitions([k], db);
  const r = await runJob(k, { trigger: "manual" }, db);
  assert.equal(r.status, "succeeded", r.error ?? "");
});
after(async () => {
  await db?.end();
});

test("search covers are stored; pages are read, matched and mined for renovations", async (t) => {
  if (!db) return t.skip("no database");
  const s = await sync(
    [
      listing("9000001", 64_900_000),
      listing("9000002", 59_900_000),
      listing("9000003", 55_000_000),
    ],
    "2026-12-21T09:00:00Z",
  );
  assert.equal(s.status, "succeeded", s.error ?? "");
  const covers = await db.query(
    "SELECT count(*)::int AS n FROM core.listings WHERE image_url LIKE 'https://api-beta.fasteignir.is/pictures/%'",
  );
  assert.equal(covers.rows[0].n, 3);
  // Same address, two flats of equal size: not certain before the page.
  const before = await db.query(
    "SELECT fastnum FROM core.listings WHERE listing_id = $1",
    [await id("9000001")],
  );
  assert.equal(before.rows[0].fastnum, null);

  fetcher = async (p) =>
    p === "9000001"
      ? { status: 200, html: page }
      : p === "9000002"
        ? { status: 404, html: null }
        : { status: 200, html: "<html><body>Viðhald</body></html>" };
  const r = await runJob(detailsJob, { trigger: "manual" }, db);
  assert.equal(r.status, "succeeded", r.error ?? "");
  assert.equal(summary!.read, 1);
  assert.equal(summary!.failed, 2);
  assert.equal(summary!.gone, 1);
  assert.ok(summary!.claims >= 2); // roof 2019, windows 2021

  const a = await id("9000001");
  const l = await db.query(
    "SELECT source_fastnum, fastnum, match_status, agency FROM core.listings WHERE listing_id = $1",
    [a],
  );
  assert.deepEqual(l.rows[0], {
    source_fastnum: "2012345",
    fastnum: "2012345",
    match_status: "auto_accepted",
    agency: "Prófun fasteignasala",
  });
  const d = await db.query(
    "SELECT fetch_status, array_length(images, 1) AS n, features, described_features, described_version, fasteignamat, listed_on::text AS listed_on FROM core.listing_details WHERE listing_id = $1",
    [a],
  );
  assert.deepEqual(d.rows[0], {
    fetch_status: "ok",
    n: 3,
    features: ["Lyfta", "Sameiginl. inngangur"],
    // Named in the description (lib/listing-features.ts, 0019).
    described_features: ["Svalir"],
    described_version: DESCRIBED_VERSION,
    fasteignamat: 58150000,
    listed_on: "2026-07-04",
  });
  const claims = await db.query(
    "SELECT component, year_to FROM core.renovation_events WHERE listing_id = $1 AND source_kind = 'listing' ORDER BY component",
    [a],
  );
  assert.deepEqual(
    claims.rows.map((c) => `${c.component} ${c.year_to}`),
    ["kitchen null", "roof 2019", "windows 2021"],
  );
  const failed = await db.query(
    "SELECT fetch_status, http_status, failures FROM core.listing_details WHERE listing_id = $1",
    [await id("9000002")],
  );
  assert.deepEqual(failed.rows[0], {
    fetch_status: "failed",
    http_status: 404,
    failures: 1,
  });

  // The page as the site shows it.
  const ad = await loadAd(db, a);
  assert.ok(ad);
  assert.equal(ad.photos.length, 3);
  assert.match(ad.photos[0].thumb, /-310x200\.jpg$/u);
  assert.equal(ad.details?.features.includes("Lyfta"), true);
  assert.deepEqual(ad.details?.described, ["Svalir"]);
  assert.equal(ad.fastnum, "2012345");
  assert.ok(ad.works.some((w) => w.label === "Þak" && w.year === 2019));
  // Without a page, the search cover is the only photo.
  const other = await loadAd(db, await id("9000003"));
  assert.equal(other?.photos.length, 1);
  assert.equal(other?.details?.description, null);
  // Not matched to a unit: the estimate from its own facts (D43).
  assert.equal(other?.fastnum, null);
  await db.query(
    `INSERT INTO analytics.listing_valuations (listing_id, valued_on, model, available, central, low, high, ppm,
       comparables, inputs)
     VALUES ($1, '2026-12-20', 'ensemble-v3', true, 60000000, 55000000, 66000000, 700000, 30,
       '{"built_assumed": true, "assessed": false}')`,
    [await id("9000003")],
  );
  const valued = await loadAd(db, await id("9000003"));
  assert.deepEqual(valued?.estimate, {
    central: 60_000_000,
    low: 55_000_000,
    high: 66_000_000,
    on: "2026-12-20",
    basis: "listing",
    builtAssumed: true,
    assessed: false,
  });
});

test("nothing is re-read until the price changes or a retry is due", async (t) => {
  if (!db) return t.skip("no database");
  let calls: string[] = [];
  fetcher = async (p) => {
    calls.push(p);
    return { status: 200, html: page };
  };
  await runJob(detailsJob, { trigger: "manual" }, db);
  assert.deepEqual(calls, []); // failures wait 3 h, the read page is fresh
  await sync(
    [
      listing("9000001", 62_900_000),
      listing("9000002", 59_900_000),
      listing("9000003", 55_000_000),
    ],
    "2026-12-21T12:00:00Z",
  );
  calls = [];
  await runJob(detailsJob, { trigger: "manual" }, db);
  assert.deepEqual(calls, ["9000001"]);
  assert.equal(summary!.refreshed, 1);
  assert.equal(summary!.changed, 0); // same page: no new claims
  // A failed read is retried after its backoff (3 h, then 6 h).
  await db.query(
    "UPDATE core.listing_details SET fetched_at = now() - interval '4 hours' WHERE fetch_status = 'failed'",
  );
  calls = [];
  fetcher = async (p) => {
    calls.push(p);
    return { status: 404, html: null };
  };
  await runJob(detailsJob, { trigger: "manual" }, db);
  assert.deepEqual(calls.sort(), ["9000002", "9000003"]);
  const f = await db.query(
    "SELECT max(failures) AS n FROM core.listing_details WHERE fetch_status = 'failed'",
  );
  assert.equal(f.rows[0].n, 2);
  calls = [];
  await db.query(
    "UPDATE core.listing_details SET fetched_at = now() - interval '4 hours' WHERE fetch_status = 'failed'",
  );
  await runJob(detailsJob, { trigger: "manual" }, db);
  assert.deepEqual(calls, []);
});

test("refused requests stop the run and fail it", async (t) => {
  if (!db) return t.skip("no database");
  await db.query(
    "UPDATE core.listing_details SET fetched_at = now() - interval '40 days'",
  );
  let calls = 0;
  fetcher = async () => {
    calls++;
    return { status: 429, html: null };
  };
  const r = await runJob(detailsJob, { trigger: "manual" }, db);
  assert.equal(calls, 1);
  assert.equal(summary!.stopped, "HTTP 429");
  // The test job does not throw; the real job does when nothing was read.
  assert.equal(r.status, "succeeded");
});

test("feature filter: certain with the feature, unknown without a read page", async (t) => {
  if (!db) return t.skip("no database");
  const search = (p: Record<string, string | string[]>) =>
    searchListings(db!, parseSearch(p).filters, { scope: "101-299" });
  const lift = await search({ eiginleiki: "lyfta" });
  assert.equal(lift.total, 1);
  assert.match(lift.rows[0].photo ?? "", /-310x200\.jpg$/u);
  assert.ok(lift.rows[0].photoCount >= 3);
  const garage = await search({ eiginleiki: "bilskur" });
  assert.equal(garage.total, 0);
  // Svalir is only in the description; with Lyfta from the page, both hold.
  assert.equal((await search({ eiginleiki: "svalir" })).total, 1);
  assert.equal((await search({ eiginleiki: ["svalir", "lyfta"] })).total, 1);
  // Descriptions read by older rules are read again without fetching.
  await db.query(
    "UPDATE core.listing_details SET described_features = '{}', described_version = 0 WHERE content_hash IS NOT NULL",
  );
  assert.equal((await search({ eiginleiki: "svalir" })).total, 0);
  assert.ok((await refreshDescribed(db)) >= 1);
  assert.equal((await search({ eiginleiki: "svalir" })).total, 1);
  // 9000002 and 9000003 have no page yet: possible matches.
  const unknown = await search({ eiginleiki: "bilskur", othekkt: "1" });
  assert.equal(unknown.total, 2);
});

test("/til-solu from the database: listings, photos, works and history (D32)", async (t) => {
  if (!db) return t.skip("no database");
  // A fourth advertisement appears after the first sync.
  await sync(
    [
      listing("9000001", 62_900_000),
      listing("9000002", 59_900_000),
      listing("9000003", 55_000_000),
      listing("9000004", 49_900_000, {
        address: {
          street: "Prófunargata",
          number: "7",
          unit: null,
          postcode: "108",
          municipality: "Reykjavík",
        },
      }),
    ],
    "2026-12-21T15:00:00Z",
  );
  const snap = await databaseSnapshot(db, { source: SOURCE, scope: "101-299" });
  const a = snap.listings.find((l) => l.providerId === "9000001");
  assert.ok(a);
  assert.equal(a.key, "visir:9000001");
  assert.equal(a.canonical, "fn:2012345");
  assert.equal(a.adPage, `/auglysingar/${await id("9000001")}`);
  assert.equal(a.status, "active");
  assert.equal(a.price, 62_900_000);
  assert.deepEqual(
    a.priceHistory.map((p) => p.price),
    [64_900_000, 62_900_000],
  );
  assert.equal(a.location?.precision, "exact");
  assert.equal(a.built, 1962); // from the advertisement page
  assert.match(a.image ?? "", /^https:\/\/api-beta\.fasteignir\.is\//u);
  assert.ok(
    a.renovations?.some((w) => w.component === "roof" && w.to === 2019),
  );
  // In the first sync: on the market already, so not "new" and no day count.
  assert.equal(a.baseline, true);
  assert.equal(a.statusHistory, undefined);
  const later = snap.listings.find((l) => l.providerId === "9000004");
  assert.equal(later?.baseline, undefined);
  assert.deepEqual(later?.statusHistory, [
    { at: "2026-12-21T15:00:00.000Z", status: "active" },
  ]);
  // The last sync observed at 15:00; stale after six hours.
  const r = buildListingsResponse(snap, false, "2026-12-21T16:00:00Z");
  assert.equal(
    buildListingsResponse(snap, false, "2026-12-21T22:00:00Z").state,
    "stale",
  );
  assert.equal(r.state, "ok");
  assert.equal(r.sources[0].id, "visir");
  assert.equal(r.listings.length, snap.listings.length);

  const byNumber = await databaseHistory(
    db,
    { fastnum: "2012345" },
    { source: SOURCE },
  );
  assert.deepEqual(
    byNumber.listings.map((l) => l.key),
    ["visir:9000001"],
  );
  const byKey = await databaseHistory(
    db,
    { key: "visir:9000002" },
    { source: SOURCE },
  );
  assert.equal(byKey.listings.length, 1);
  assert.equal(
    (await databaseHistory(db, { key: "profun:1" }, { source: SOURCE }))
      .listings.length,
    0,
  );
});
