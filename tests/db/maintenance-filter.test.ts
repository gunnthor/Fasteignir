// Estimated maintenance need, floor, recent sales on the street and
// advertisements that need a closer look in the advertisement search (§15,
// D30): age from the construction year or the latest documented renewal,
// against the planner's service-life assumptions (with administrator
// overrides). Synthetic register (Prófunargata, fastnum 93000xx).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import pg from "pg";
import {
  investigationReasons,
  parseSearch,
  searchListings,
} from "../../lib/listing-search";
import { freshDatabase, testUrl } from "./helpers";

let db: pg.Pool | null = null;
let web: pg.Pool | null = null;
const ids: Record<string, number> = {};
const YEAR = new Date().getUTCFullYear();

before(async () => {
  db = await freshDatabase([]);
  if (!db) return;
  const webRole = Boolean(
    (await db.query("SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web'"))
      .rowCount,
  );
  web = webRole
    ? new pg.Pool({
        connectionString: testUrl()!,
        options: "-c role=fasteign_web",
        max: 2,
      })
    : db;
  await db.query(
    "INSERT INTO core.land_parcels (landnr) VALUES ('820001'), ('820002'), ('820003')",
  );
  const building = async (landnr: string, built: number) =>
    (
      await db!.query<{ building_id: number }>(
        "INSERT INTO core.buildings (landnr, matshluti, built_year) VALUES ($1, '01', $2) RETURNING building_id",
        [landnr, built],
      )
    ).rows[0].building_id;
  const old = await building("820001", 1962); // every part past its life
  const fresh = await building("820002", YEAR - 5); // nothing due for years
  const middle = await building("820003", YEAR - 38); // 40-year parts due soon
  await db.query(
    `INSERT INTO core.property_units (fastnum, heinum, building_id, fepilog, property_type, area_m2, address_text, built_year) VALUES
       ('9300001', '7101', $1, '010301', 'apartment', 80, 'Prófunargata 21', 1962),
       ('9300002', '7102', $2, '010001', 'apartment', 70, 'Prófunargata 23', $4),
       ('9300003', '7103', $3, '010101', 'apartment', 90, 'Prófunargata 25', $5)`,
    [old, fresh, middle, YEAR - 5, YEAR - 38],
  );
  const listing = async (id: string, fastnum: string | null) =>
    (
      await db!.query<{ listing_id: number }>(
        `INSERT INTO core.listings (source_code, provider_listing_id, status, first_seen_at, last_seen_at, current_price, original_price,
           address_text, street, house_number, postcode, property_type, area_m2, match_status, fastnum, property_key, payload_hash)
         VALUES ('listings_manual', $1, 'active', '2026-12-01', '2026-12-10', 60000000, 60000000, 'Prófunargata ' || $1 || ', 105 Reykjavík',
           'Prófunargata', $1, '105', 'apartment', 80, CASE WHEN $2::text IS NULL THEN 'unmatched' ELSE 'auto_accepted' END, $2,
           'src:listings_manual:' || $1, 'h') RETURNING listing_id`,
        [id, fastnum],
      )
    ).rows[0].listing_id;
  ids.old = await listing("21", "9300001");
  ids.fresh = await listing("23", "9300002");
  ids.middle = await listing("25", "9300003");
  ids.unknown = await listing("27", null);
});
after(async () => {
  if (web && web !== db) await web.end();
  await db?.end();
});

const search = (q: Record<string, string>) =>
  searchListings(web!, parseSearch({ pnr: "105", ...q }).filters, {
    scope: "all",
  });
const listed = (r: Awaited<ReturnType<typeof search>>) =>
  r.rows.map((x) => x.listingId).sort((a, b) => a - b);

test("estimated maintenance need: low, high and unknown", async (t) => {
  if (!db) return t.skip("no database");
  const low = await search({ vidhald: "litil" });
  assert.deepEqual(listed(low), [ids.fresh]);
  assert.equal(low.unknown, 1); // the unmatched advertisement
  const high = await search({ vidhald: "mikil" });
  assert.deepEqual(
    listed(high),
    [ids.old, ids.middle].sort((a, b) => a - b),
  );
  // The result list names what is due now.
  const all = await search({});
  const old = all.rows.find((r) => r.listingId === ids.old)!;
  assert.deepEqual(
    old.maintenanceDue?.map((d) => d.group),
    [
      "thak",
      "gluggar",
      "neysluvatn",
      "frarennsli",
      "dren",
      "utan",
      "rafmagn",
      "hiti",
    ],
  );
  assert.deepEqual(
    all.rows.find((r) => r.listingId === ids.fresh)?.maintenanceDue,
    [],
  );
  assert.equal(
    all.rows.find((r) => r.listingId === ids.unknown)?.maintenanceDue,
    null,
  );
});

test("documented renewals and administrator assumptions change the estimate", async (t) => {
  if (!db) return t.skip("no database");
  // A verified roof renewal two years ago and an unverified window claim.
  await db!.query(
    `INSERT INTO core.renovation_events (source_kind, source_ref, fastnum, building_id, component, action, scope, stage, extent,
       year_from, confidence, evidence, verification_status)
     SELECT 'manual', 'test:roof', '9300001', building_id, 'roof', 'replacement', 'building', 'completed', 'full', $1, 'high', 'þak', 'verified'
     FROM core.property_units WHERE fastnum = '9300001'`,
    [YEAR - 2],
  );
  await db!.query(
    `INSERT INTO core.renovation_events (source_kind, source_ref, fastnum, component, action, scope, stage, extent,
       year_from, confidence, evidence)
     VALUES ('user', 'test:windows', '9300001', 'windows', 'replacement', 'unit', 'completed', 'full', $1, 'high', 'gluggar')`,
    [YEAR - 1],
  );
  const all = await search({});
  const due = all.rows
    .find((r) => r.listingId === ids.old)!
    .maintenanceDue!.map((d) => d.group);
  assert.ok(!due.includes("thak")); // renewed, verified
  assert.ok(due.includes("gluggar")); // user claim not verified: does not count
  // Longer lives for windows, supply pipes and drainage: the 38-year-old
  // building has only two parts due within five years, so it is not "high".
  await db!.query(
    `INSERT INTO core.maintenance_assumptions (component, life_min, life_typical, life_max, source)
     VALUES ('Gluggakarmar', 60, 80, 100, 'Prófun'), ('Kaldavatnslagnir', 60, 80, 100, 'Prófun'),
       ('Dren', 60, 80, 100, 'Prófun')`,
  );
  const high = await search({ vidhald: "mikil" });
  assert.deepEqual(listed(high), [ids.old]);
  await db!.query("DELETE FROM core.maintenance_assumptions");
});

test("floor from the register: basement, ground floor and above", async (t) => {
  if (!db) return t.skip("no database");
  assert.deepEqual(listed(await search({ haed_til: "0" })), [ids.fresh]);
  assert.deepEqual(listed(await search({ haed_fra: "2" })), [ids.old]);
  const one = await search({ haed_fra: "1", haed_til: "1", othekkt: "1" });
  assert.deepEqual(
    listed(one),
    [ids.middle, ids.unknown].sort((a, b) => a - b),
  );
  assert.equal(one.unknown, 1);
});

test("another unit of the same staðfang sold recently; advertisements that need a closer look", async (t) => {
  if (!db) return t.skip("no database");
  await db!.query(
    "UPDATE core.listings SET heinum = '7101' WHERE fastnum = '9300001'",
  );
  const sale = async (id: string, fastnum: string, daysAgo: number) => {
    await db!.query(
      `INSERT INTO core.transactions (faerslunumer, contract_date, price_isk, property_count, suitable_for_valuation)
       VALUES ($1, current_date - $2::int, 50000000, 1, true)`,
      [id, daysAgo],
    );
    await db!.query(
      `INSERT INTO core.transaction_properties (faerslunumer, fastnum, row_key, heinum)
       VALUES ($1, $2, $1 || ':' || $2, '7101')`,
      [id, fastnum],
    );
  };
  const nearby = () => search({ sala_husi: "1", othekkt: "1" });
  // A neighbour's sale too long ago, and the advertised unit's own sale.
  await sale("T-OLD", "9300008", 400);
  await sale("T-OWN", "9300001", 30);
  let r = await nearby();
  assert.equal(r.total, 3); // the three without a staðfang are unknown
  assert.ok(!listed(r).includes(ids.old));
  // A neighbour sold a month ago.
  await sale("T-NEW", "9300008", 30);
  r = await search({ sala_husi: "1" });
  assert.deepEqual(listed(r), [ids.old]);
  // Advertised 80 m²; the register says 80, 70 and 90 m².
  const odd = await search({ athuga: "1" });
  assert.deepEqual(
    listed(odd),
    [ids.fresh, ids.middle].sort((a, b) => a - b),
  );
  assert.match(
    investigationReasons(
      odd.rows.find((r) => r.listingId === ids.fresh)!,
    ).join(),
    /stærð í auglýsingu 80 m², í fasteignaskrá 70 m²/u,
  );
});
