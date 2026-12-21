// Listing collection against PostgreSQL: lifecycle, history, matching and
// sale confirmation. Synthetic data only.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import { confirmSales, syncProvider } from "../../lib/etl/listings/sync";
import { runJob, type Job } from "../../lib/etl/runner";
import { loadKaupskra } from "../../lib/etl/sources/kaupskra";
import { buildAddresses } from "../../lib/etl/sources/stadfangaskra";
import type {
  FetchResult,
  ListingProvider,
  ProviderListing,
} from "../../lib/listing-types";
import { freshDatabase, kaupskraFile } from "./helpers";

let db: pg.Pool | null = null;
let result: FetchResult;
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
let lastOutcome: Awaited<ReturnType<typeof syncProvider>> | null = null;
const job: Job = {
  name: "test_listings",
  description: "test",
  frequency: "every_3h",
  async run(ctx) {
    lastOutcome = await syncProvider(ctx, provider, result);
    if (lastOutcome.status === "failed") throw Error(lastOutcome.error);
  },
};
const listing = (
  id: string,
  price: number | null,
  extra: Partial<ProviderListing> = {},
): ProviderListing => ({
  providerId: id,
  url: `https://example.test/${id}`,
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
  built: 1966,
  fastnum: null,
  openHouse: null,
  image: null,
  sourceUpdated: null,
  ...extra,
});
const sync = (listings: ProviderListing[], at: string) => {
  result = { ok: true, listings, rejected: 0, fetchedAt: at, observedAt: at };
  return runJob(job, { trigger: "manual" }, db!);
};
const rows = async <T extends pg.QueryResultRow>(
  sql: string,
  p: unknown[] = [],
) => (await db!.query<T>(sql, p)).rows;

before(async () => {
  db = await freshDatabase([job]);
  if (!db) return;
  // The fixture source is the one this provider maps to; history allowed.
  await db.query(
    "UPDATE ops.data_sources SET enabled = true WHERE source_code = 'listings_fixture'",
  );
  // Minimal register: one address with two apartments, from synthetic files.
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
  const k: Job = {
    name: "test_k",
    description: "t",
    source: "hms_kaupskra",
    frequency: "daily",
    run: async (ctx) => {
      await loadKaupskra(
        ctx,
        {
          bytes: kaupskraFile([
            {
              id: "5001",
              fastnum: "9100001",
              fepilog: "010101",
              area: "82.4",
              date: "2025-03-01",
              registered: "2025-03-10",
            },
            {
              id: "5002",
              fastnum: "9100002",
              fepilog: "010201",
              area: "64.0",
              date: "2025-04-01",
              registered: "2025-04-10",
            },
            // The later sale of 9100001 that a December listing should confirm.
            {
              id: "5003",
              fastnum: "9100001",
              fepilog: "010101",
              area: "82.4",
              price: "97500",
              date: "2026-12-28",
              registered: "2027-01-04",
            },
          ]),
          url: null,
          retrievedAt: new Date().toISOString(),
        },
        { today: "2027-01-10" },
      );
    },
  };
  const { syncJobDefinitions } = await import("../../lib/etl/runner");
  await syncJobDefinitions([k], db);
  const r = await runJob(k, { trigger: "manual" }, db);
  assert.equal(r.status, "succeeded", r.error ?? "");
});
after(async () => {
  await db?.end();
});

test("first sync stores listings, observations and price history and matches units", async (t) => {
  if (!db) return t.skip("no database");
  const r = await sync(
    [
      listing("A", 109_900_000, {
        address: {
          street: "Prófunargata",
          number: "5",
          unit: "0101",
          postcode: "108",
          municipality: "Reykjavík",
        },
      }),
      listing("B", 70_000_000, { size: 64 }),
    ],
    "2026-12-01T00:00:00.000Z",
  );
  assert.equal(r.status, "succeeded", r.error ?? "");
  const l = await rows<{
    provider_listing_id: string;
    status: string;
    fastnum: string | null;
    match_status: string;
    property_key: string;
  }>(
    "SELECT provider_listing_id, status, fastnum, match_status, property_key FROM core.listings ORDER BY provider_listing_id",
  );
  assert.deepEqual(
    l.map((x) => [x.provider_listing_id, x.status]),
    [
      ["A", "active"],
      ["B", "active"],
    ],
  );
  assert.equal(l[0].fastnum, "9100001");
  assert.equal(l[0].property_key, "fn:9100001");
  // B: same address, no unit code, area 64 fits one unit → suggestion, not accepted.
  assert.equal(l[1].match_status, "pending_review");
  assert.equal(l[1].fastnum, null);
  const review = await rows<{ target_key: string }>(
    "SELECT target_key FROM staging.match_candidates WHERE status = 'pending_review' AND target_type = 'property_unit'",
  );
  assert.deepEqual(
    review.map((x) => x.target_key),
    ["9100002"],
  );
  assert.equal(
    (await rows("SELECT 1 FROM raw.listing_observations")).length,
    2,
  );
});

test("/eignaleit feed gives active listings in the explorer's shape (D28)", async (t) => {
  if (!db) return t.skip("no database");
  const { databaseListings } = await import("../../lib/listing-map-feed");
  const { listings, scrapedAt } = await databaseListings(db, {
    source: "listings_fixture",
  });
  assert.equal(scrapedAt, "2026-12-01T00:00:00.000Z");
  const byId = Object.fromEntries(listings.map((l) => [l.id, l]));
  assert.deepEqual(Object.keys(byId).sort(), ["A", "B"]);
  assert.equal(byId.A.price, 109_900_000);
  assert.equal(byId.A.size, 82.4);
  assert.equal(byId.A.type, "apartment");
  assert.equal(byId.A.category, "Fjölbýli");
  assert.equal(byId.A.postcode, "108");
  assert.match(byId.A.address, /^Prófunargata 5/u);
  assert.doesNotMatch(byId.A.address, /108/u); // the place has its own fields
  assert.equal(byId.A.town, "Reykjavík");
  assert.equal(byId.A.fastnum, "9100001");
  assert.equal(byId.B.fastnum, null); // only a suggestion, not accepted
  assert.deepEqual(byId.A.coordinates, [-21.86, 64.13]);
  // Outside the postcode scope: nothing.
  const none = await databaseListings(db, {
    source: "listings_fixture",
    scope: "200-210",
  });
  assert.equal(none.listings.length, 0);
});

test("price reductions are logged with dates and amounts", async (t) => {
  if (!db) return t.skip("no database");
  const unitA = {
    street: "Prófunargata",
    number: "5",
    unit: "0101",
    postcode: "108",
    municipality: "Reykjavík",
  };
  await sync(
    [
      listing("A", 104_900_000, { address: unitA }),
      listing("B", 70_000_000, { size: 64 }),
    ],
    "2026-12-10T00:00:00.000Z",
  );
  await sync(
    [
      listing("A", 99_900_000, { address: unitA }),
      listing("B", 70_000_000, { size: 64 }),
    ],
    "2026-12-17T00:00:00.000Z",
  );
  const p = await rows<{ price: number; previous_price: number | null }>(
    "SELECT price, previous_price FROM core.listing_price_history h JOIN core.listings l USING (listing_id) WHERE provider_listing_id = 'A' ORDER BY observed_at",
  );
  assert.deepEqual(
    p.map((x) => [x.price, x.previous_price]),
    [
      [109_900_000, null],
      [104_900_000, 109_900_000],
      [99_900_000, 104_900_000],
    ],
  );
  const l = (
    await rows<{ original_price: number; current_price: number }>(
      "SELECT original_price, current_price FROM core.listings WHERE provider_listing_id = 'A'",
    )
  )[0];
  assert.deepEqual(
    [l.original_price, l.current_price],
    [109_900_000, 99_900_000],
  );
  // Unchanged B: no new observation rows.
  assert.equal(
    (
      await rows(
        "SELECT 1 FROM raw.listing_observations WHERE provider_listing_id = 'B'",
      )
    ).length,
    1,
  );
});

test("a failed or collapsing sync changes nothing", async (t) => {
  if (!db) return t.skip("no database");
  result = {
    ok: false,
    error: "timeout",
    fetchedAt: "2026-12-18T00:00:00.000Z",
  };
  const r = await runJob(job, { trigger: "manual" }, db);
  assert.equal(r.status, "failed");
  result = {
    ok: true,
    listings: [],
    rejected: 0,
    fetchedAt: "2026-12-18T03:00:00.000Z",
    complete: false,
  };
  assert.equal((await runJob(job, { trigger: "manual" }, db)).status, "failed");
  const s = await rows<{ status: string }>("SELECT status FROM core.listings");
  assert.ok(s.every((x) => x.status === "active"));
});

test("disappearance → unavailable → removed after grace; sale confirmed from Kaupskrá", async (t) => {
  if (!db) return t.skip("no database");
  const b = listing("B", 70_000_000, { size: 64 });
  await sync([b], "2026-12-18T00:00:00.000Z");
  assert.equal(
    (
      await rows<{ status: string }>(
        "SELECT status FROM core.listings WHERE provider_listing_id = 'A'",
      )
    )[0].status,
    "unavailable",
  );
  await sync([b], "2026-12-19T00:00:00.000Z");
  await sync([b], "2026-12-21T00:00:00.000Z");
  const a = (
    await rows<{ status: string; removed_at: string }>(
      "SELECT status, removed_at FROM core.listings WHERE provider_listing_id = 'A'",
    )
  )[0];
  assert.equal(a.status, "removed");
  const events = await rows<{ event: string }>(
    "SELECT event FROM core.listing_status_history h JOIN core.listings l USING (listing_id) WHERE provider_listing_id = 'A' ORDER BY at, event_id",
  );
  assert.deepEqual(
    events.map((e) => e.event),
    ["listed", "price_reduced", "price_reduced", "unavailable", "removed"],
  );
  // Removal alone never means sold; the registered sale does.
  const client = await db.connect();
  try {
    assert.equal(await confirmSales(client), 1);
  } finally {
    client.release();
  }
  const sold = (
    await rows<{
      status: string;
      sold_price: number;
      sold_faerslunumer: string;
    }>(
      "SELECT status, sold_price, sold_faerslunumer FROM core.listings WHERE provider_listing_id = 'A'",
    )
  )[0];
  assert.deepEqual(
    [sold.status, sold.sold_price, sold.sold_faerslunumer],
    ["sold_confirmed", 97_500_000, "5003"],
  );
  // The 2025 sale of the same unit is outside the window and was not used.
});

test("a removed listing that comes back is relisted", async (t) => {
  if (!db) return t.skip("no database");
  await db.query(
    "UPDATE core.listings SET status = 'removed', removed_at = '2026-12-21' WHERE provider_listing_id = 'B'",
  );
  await sync(
    [listing("B", 68_000_000, { size: 64 })],
    "2027-01-05T00:00:00.000Z",
  );
  const b = (
    await rows<{ status: string; relisted_count: number }>(
      "SELECT status, relisted_count FROM core.listings WHERE provider_listing_id = 'B'",
    )
  )[0];
  assert.deepEqual([b.status, b.relisted_count], ["active", 1]);
});

test("listings outside the postcode scope are not stored; stored ones end as out_of_scope", async (t) => {
  if (!db) return t.skip("no database");
  // A stored listing outside the scope (as if loaded before the scope
  // existed) is not marked missing or removed when the source omits it, but
  // its status says it is no longer followed (0012); one whose postcode now
  // falls inside the scope is updated, not inserted again.
  await db.query(
    "UPDATE core.listings SET postcode = '600', missing_runs = 0, status = 'active' WHERE provider_listing_id IN ('A', 'B')",
  );
  const before = await rows<{ status: string; missing_runs: number }>(
    "SELECT status, missing_runs FROM core.listings WHERE provider_listing_id = 'A'",
  );
  await sync(
    [
      listing("B", 68_000_000, { size: 64 }),
      listing("K", 55_000_000, {
        address: {
          street: "Hafnargata",
          number: "1",
          unit: null,
          postcode: "230",
          municipality: "Reykjanesbær",
        },
      }),
    ],
    "2027-01-06T00:00:00.000Z",
  );
  assert.equal(lastOutcome?.status, "loaded");
  assert.equal(lastOutcome?.counts?.outOfScope, 1);
  const k = await rows(
    "SELECT 1 FROM core.listings WHERE provider_listing_id = 'K'",
  );
  assert.equal(k.length, 0);
  assert.equal(lastOutcome?.counts?.outOfScopeEnded, 1);
  const after = await rows<{ status: string; missing_runs: number }>(
    "SELECT status, missing_runs FROM core.listings WHERE provider_listing_id = 'A'",
  );
  assert.deepEqual(after, [
    { status: "out_of_scope", missing_runs: before[0].missing_runs },
  ]);
  const ended = await rows<{
    event: string;
    detail: { previousStatus: string };
  }>(
    `SELECT event, detail FROM core.listing_status_history h JOIN core.listings USING (listing_id)
     WHERE provider_listing_id = 'A' ORDER BY event_id DESC LIMIT 1`,
  );
  assert.equal(ended[0].event, "out_of_scope");
  assert.equal(ended[0].detail.previousStatus, before[0].status);
  const b = await rows<{ status: string }>(
    "SELECT status FROM core.listings WHERE provider_listing_id = 'B'",
  );
  assert.deepEqual(b, [{ status: "active" }]);
  // Out of scope stays as it is on the next sync (no repeated event, never removed) ...
  await sync(
    [listing("B", 68_000_000, { size: 64 })],
    "2027-01-07T00:00:00.000Z",
  );
  assert.equal(lastOutcome?.counts?.outOfScopeEnded, 0);
  // ... and a listing seen again inside the scope is followed again.
  await sync(
    [listing("A", 64_900_000), listing("B", 68_000_000, { size: 64 })],
    "2027-01-08T00:00:00.000Z",
  );
  const back = await rows<{ status: string; event: string }>(
    `SELECT l.status, h.event FROM core.listings l JOIN core.listing_status_history h USING (listing_id)
     WHERE provider_listing_id = 'A' ORDER BY h.event_id DESC LIMIT 1`,
  );
  assert.equal(back[0].status, "active");
  assert.ok(
    [
      "seen_again",
      "price_reduced",
      "price_increased",
      "details_changed",
    ].includes(back[0].event),
  );
  const seen = await rows(
    `SELECT 1 FROM core.listing_status_history h JOIN core.listings USING (listing_id)
     WHERE provider_listing_id = 'A' AND event = 'seen_again' AND detail ->> 'outOfScope' = 'true'`,
  );
  assert.equal(seen.length, 1);
});
