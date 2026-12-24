// Valuation history job (migration 0013, lib/valuation/jobs.ts): which
// units are valued, why some are not, and when a new history row is kept.
// Synthetic register and sales only.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, before, test } from "node:test";
import type pg from "pg";
import { shiftMonths } from "../../lib/analytics";
import { decodeCSV, normalizeSale } from "../../lib/data";
import { SEARCH_FROM } from "../../lib/listing-search";
import { refreshValuations } from "../../lib/valuation/jobs";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
const TODAY = "2026-12-20";
const base = normalizeSale(
  decodeCSV(readFileSync("tests/fixtures/kaupskra.csv")).records[0],
  TODAY,
);
const sales = (shift = 0) =>
  Array.from({ length: 40 }, (_, i) => {
    const area = 70 + (i % 9) * 4;
    const price = 60_000_000 + i * 500_000 + shift;
    return {
      ...base,
      id: String(i),
      propertyId: String(3000000 + i),
      postcode: "108",
      municipality: "0000",
      capital: true,
      usable: true,
      type: "apartment" as const,
      date: shiftMonths(TODAY, -(i % 20) - 1),
      area,
      price,
      ppm: price / area,
      rooms: 2 + (i % 3),
      built: 1960 + (i % 5) * 10,
    };
  });
const ctx = () => ({
  db: db!,
  runId: 0,
  dryRun: false,
  throwIfAborted: () => {},
});
const history = async (fastnum: string) =>
  (
    await db!.query<{
      valued_on: string;
      available: boolean;
      central: string | null;
      reason: string | null;
    }>(
      "SELECT valued_on::text, available, central, reason FROM analytics.property_valuations WHERE fastnum = $1 ORDER BY valued_on",
      [fastnum],
    )
  ).rows;

before(async () => {
  db = await freshDatabase([]);
  if (!db) return;
  await db.query("INSERT INTO app.users (email) VALUES ('owner@example.test')");
  await db.query(
    `INSERT INTO core.property_units (fastnum, property_type, area_m2, rooms, built_year, postcode) VALUES
       ('9200001', 'apartment', 84, 3, 1970, '108'),   -- owned: valued
       ('9200002', 'apartment', NULL, 3, 1970, '108'), -- advertised, no area: reason stored
       ('9200003', 'apartment', 84, 3, 1970, '108'),   -- not of interest: skipped
       ('9200004', 'apartment', 84, 3, 1970, '800'),   -- watched, outside the scope: skipped
       ('9200005', 'apartment', 294, 2, 2024, '108'),  -- size only from a bundle contract: reason
       ('9200006', 'apartment', 300, 3, 1970, '108')   -- bundle size, but an earlier single sale: valued`,
  );
  await db.query(
    `INSERT INTO core.transactions (faerslunumer, contract_date, price_isk, property_count, suitable_for_valuation) VALUES
       ('B1', '2025-03-01', 300000000, 4, false), ('S1', '2015-03-01', 30000000, 1, true)`,
  );
  await db.query(
    `INSERT INTO core.transaction_properties (faerslunumer, fastnum, row_key, area_m2, rooms) VALUES
       ('B1', '9200005', 'B1|9200005', 294, 2), ('B1', '9200006', 'B1|9200006', 300, 3), ('S1', '9200006', 'S1|9200006', 84, 3)`,
  );
  await db.query(
    "UPDATE core.property_units SET attributes_row_key = 'B1|' || fastnum WHERE fastnum IN ('9200005', '9200006')",
  );
  await db.query(
    "INSERT INTO app.user_properties (user_id, fastnum, relation) SELECT user_id, f, 'owner' FROM app.users, unnest(ARRAY['9200001', '9200005', '9200006']) f",
  );
  await db.query(
    "INSERT INTO app.watchlist_items (user_id, target_type, target_key) SELECT user_id, 'property', '9200004' FROM app.users",
  );
  await db.query(
    `INSERT INTO core.listings (source_code, provider_listing_id, status, first_seen_at, last_seen_at, address_text,
       postcode, fastnum, match_status, property_key, payload_hash, property_type, area_m2, rooms, built_year)
     VALUES ('listings_manual', 'V1', 'active', now(), now(), 'Prófunargata 9', '108', '9200002', 'auto_accepted', 'fn:9200002', 'h',
       'apartment', 84, 3, 1970)`,
  );
  // Advertisements without a registered unit (D43): a valued one, one whose
  // construction year is only on its page, one without it, one outside the
  // scope, one that is not a dwelling and one without a year whose
  // fastanúmer is of the newest series (9200005, built 2024, starts it).
  await db.query(
    `INSERT INTO core.listings (source_code, provider_listing_id, status, first_seen_at, last_seen_at, address_text,
       postcode, match_status, property_key, payload_hash, property_type, area_m2, rooms, built_year, unit_designation, source_fastnum)
     VALUES
       ('listings_manual', 'A1', 'active', now(), now(), 'Nýbygging 1', '108', 'auto_accepted', 'a:1', 'h', 'apartment', 84, 3, 1970, '0402', '2512345'),
       ('listings_manual', 'A2', 'active', now(), now(), 'Nýbygging 2', '108', 'unmatched', 'a:2', 'h', 'apartment', 84, 3, NULL, NULL, NULL),
       ('listings_manual', 'A3', 'active', now(), now(), 'Nýbygging 3', '108', 'pending_review', 'a:3', 'h', 'apartment', 84, 3, NULL, NULL, NULL),
       ('listings_manual', 'A4', 'active', now(), now(), 'Úti á landi 1', '800', 'pending_review', 'a:4', 'h', 'apartment', 84, 3, 1970, NULL, NULL),
       ('listings_manual', 'A5', 'active', now(), now(), 'Lóð 1', '108', 'pending_review', 'a:5', 'h', 'other', 900, 1, 2020, NULL, NULL),
       ('listings_manual', 'A6', 'active', now(), now(), 'Nýbygging 6', '108', 'unmatched', 'a:6', 'h', 'apartment', 84, 3, NULL, NULL, '9200099')`,
  );
  await db.query(
    `INSERT INTO core.listing_details (listing_id, fetched_at, fetch_status, built_year, fasteignamat)
     SELECT listing_id, now(), 'ok', CASE provider_listing_id WHEN 'A2' THEN 1975 END,
       CASE provider_listing_id WHEN 'A1' THEN 58000000 END
     FROM core.listings WHERE provider_listing_id IN ('A1', 'A2')`,
  );
});
after(async () => {
  await db?.end();
});

test("units of interest in the scope are valued; missing inputs are explained", async (t) => {
  if (!db) return t.skip("no database");
  const c = await refreshValuations(ctx(), { today: TODAY, sales: sales() });
  assert.deepEqual(c, {
    units: 4,
    available: 2,
    unavailable: 2,
    kept: 4,
    unchanged: 0,
    blended: 0, // no trained model in a fresh database (D36)
    assessed: 0,
    listings: null, // advertisements only in the daily job (D43)
  });
  assert.equal(
    (await history("9200005"))[0].reason,
    "Stærð aðeins þekkt úr samningi um fleiri eignir saman",
  );
  const single = await db.query<{ area: number }>(
    "SELECT (inputs->>'area')::float8 AS area FROM analytics.property_valuations WHERE fastnum = '9200006'",
  );
  assert.equal(single.rows[0].area, 84);
  const owned = await history("9200001");
  assert.equal(owned.length, 1);
  assert.equal(owned[0].available, true);
  assert.ok(Number(owned[0].central) > 50e6 && Number(owned[0].central) < 90e6);
  assert.deepEqual(await history("9200002"), [
    {
      valued_on: TODAY,
      available: false,
      central: null,
      reason: "Stærð vantar eða er óvenjuleg í skrá",
    },
  ]);
  assert.equal((await history("9200003")).length, 0);
  assert.equal((await history("9200004")).length, 0);
});

test("advertisements without a registered unit are valued from their own facts", async (t) => {
  if (!db) return t.skip("no database");
  const c = await refreshValuations(ctx(), {
    today: TODAY,
    sales: sales(),
    only: [],
    listings: true,
  });
  // Units are not revalued with an empty list; the advertisements are.
  assert.equal(c.units, 0);
  assert.deepEqual(c.listings, { listings: 6, available: 4, assessed: 0 });
  const rows = await db.query<{
    provider_listing_id: string;
    available: boolean;
    central: string | null;
    reason: string | null;
    inputs: Record<string, unknown>;
  }>(
    `SELECT l.provider_listing_id, v.available, v.central, v.reason, v.inputs
     FROM analytics.listing_valuations v JOIN core.listings l USING (listing_id) ORDER BY 1`,
  );
  const by = Object.fromEntries(
    rows.rows.map((r) => [r.provider_listing_id, r]),
  );
  // The one outside the scope is not here. V1 is matched to 9200002, whose
  // register size is missing: the advertisement's size values it.
  assert.deepEqual(Object.keys(by), ["A1", "A2", "A3", "A5", "A6", "V1"]);
  assert.equal(by.V1.available, true);
  assert.equal(by.V1.inputs.fastnum, "9200002");
  assert.equal(by.A1.available, true);
  assert.ok(Number(by.A1.central) > 50e6 && Number(by.A1.central) < 90e6);
  // Its page's fasteignamat and its flat number's floor are inputs; with no
  // trained model they are kept but the comparables alone value it.
  assert.equal(by.A1.inputs.assessment, 58_000_000);
  assert.equal(by.A1.inputs.floor, 4);
  assert.equal(by.A2.available, true);
  assert.equal(by.A2.inputs.built, 1975);
  assert.equal(by.A3.reason, "Byggingarár vantar í auglýsingu");
  assert.equal(by.A5.reason, "Ekki íbúðarhúsnæði");
  assert.equal(by.A6.available, true);
  assert.equal(by.A6.inputs.built, 2026);
  assert.equal(by.A6.inputs.built_assumed, true);
  assert.equal(by.A1.inputs.built_assumed, undefined);
  // Search shows the estimate with its basis and the page's fasteignamat.
  const search = await db.query<{
    provider_listing_id: string;
    est_central: string | null;
    est_basis: string | null;
    assessment: string | null;
  }>(
    `SELECT l.provider_listing_id, x.est_central, x.est_basis, x.assessment
     FROM ${SEARCH_FROM} JOIN core.listings l USING (listing_id) ORDER BY 1`,
  );
  const found = Object.fromEntries(
    search.rows.map((r) => [r.provider_listing_id, r]),
  );
  assert.equal(found.A1.est_basis, "listing");
  assert.equal(Number(found.A1.est_central), Number(by.A1.central));
  assert.equal(Number(found.A1.assessment), 58_000_000);
  assert.equal(found.A3.est_central, null);
  assert.equal(found.A3.est_basis, null);
  assert.equal(found.V1.est_basis, "listing");
  // A withdrawn advertisement loses its row; an unchanged rerun keeps one
  // row per advertisement.
  await db.query(
    "UPDATE core.listings SET status = 'removed' WHERE provider_listing_id = 'A2'",
  );
  await refreshValuations(ctx(), {
    today: TODAY,
    sales: sales(),
    only: [],
    listings: true,
  });
  const after = await db.query<{ provider_listing_id: string }>(
    "SELECT provider_listing_id FROM analytics.listing_valuations JOIN core.listings USING (listing_id) ORDER BY 1",
  );
  assert.deepEqual(
    after.rows.map((r) => r.provider_listing_id),
    ["A1", "A3", "A5", "A6", "V1"],
  );
  // The site reads them (fasteign_web, 0025).
  const g = await db
    .query(
      "SELECT has_table_privilege('fasteign_web', 'analytics.listing_valuations', 'SELECT') AS ok",
    )
    .catch(() => null);
  if (g) assert.equal(g.rows[0].ok, true);
});

test("history keeps changes only: same day replaces, small moves wait four weeks", async (t) => {
  if (!db) return t.skip("no database");
  // Next day, same sales: nothing new.
  let c = await refreshValuations(ctx(), {
    today: "2026-12-21",
    sales: sales(),
  });
  assert.equal(c.kept, 0);
  assert.equal(c.unchanged, 4);
  // Prices up ~5 %: a new row for the valued unit.
  c = await refreshValuations(ctx(), {
    today: "2026-12-22",
    sales: sales(3_500_000),
  });
  assert.equal(c.kept, 2);
  const h = await history("9200001");
  assert.equal(h.length, 2);
  assert.ok(Number(h[1].central) > Number(h[0].central));
  // Same day again: replaced, not duplicated.
  await refreshValuations(ctx(), {
    today: "2026-12-22",
    sales: sales(3_500_000),
  });
  assert.equal((await history("9200001")).length, 2);
  // Four weeks later, unchanged: refreshed anyway.
  c = await refreshValuations(ctx(), {
    today: "2027-01-20",
    sales: sales(3_500_000),
  });
  assert.equal(c.kept, 4);
  // The website role may read the history.
  const g = await db
    .query(
      "SELECT has_table_privilege('fasteign_web', 'analytics.property_valuations', 'SELECT') AS ok",
    )
    .catch(() => null);
  if (g) assert.equal(g.rows[0].ok, true);
});
