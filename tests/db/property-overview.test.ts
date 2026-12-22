// The property page overview from the database (§19, D33): the staðfang
// point, floor and construction year, each major part's age from the
// construction year or the latest trusted renewal, and the latest matched
// advertisement only when asked for (signed in). Read as fasteign_web, so the
// grants are tested too. Synthetic register (Prófunargata, fastnum 94000xx).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import pg from "pg";
import { overviewData } from "../../lib/property-overview";
import { freshDatabase, testUrl } from "./helpers";

let db: pg.Pool | null = null;
let web: pg.Pool | null = null;
let listingId = 0;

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
  await db.query("INSERT INTO core.land_parcels (landnr) VALUES ('840001')");
  const b = await db.query<{ building_id: number }>(
    "INSERT INTO core.buildings (landnr, matshluti, built_year) VALUES ('840001', '01', 1962) RETURNING building_id",
  );
  await db.query(
    `INSERT INTO core.addresses (heinum, landnr, street, house_number, postcode, normalized_key, location_status, geom)
     VALUES ('9400001', '840001', 'Prófunargata', '31', '105', 'profunargata 31', 'single',
       ST_SetSRID(ST_MakePoint(-21.9, 64.13), 4326))`,
  );
  await db.query(
    `INSERT INTO core.property_units (fastnum, heinum, building_id, fepilog, floor_code, property_type, area_m2, address_text, built_year)
     VALUES ('9400001', '9400001', $1, '010301', '03', 'apartment', 84, 'Prófunargata 31', 1962)`,
    [b.rows[0].building_id],
  );
  // The roof was renewed for the whole building in 2015 (verified); a
  // painted window frame and an unverified user claim do not count.
  await db.query(
    `INSERT INTO core.renovation_events (source_kind, source_ref, fastnum, building_id, component, action, scope, stage, extent,
       year_from, confidence, evidence, verification_status) VALUES
       ('manual', 't:roof', '9400001', $1, 'roof', 'replacement', 'building', 'completed', 'full', 2015, 'high', 'þak', 'verified'),
       ('manual', 't:paint', '9400001', $1, 'windows', 'painting', 'building', 'completed', 'full', 2020, 'high', 'málað', 'verified'),
       ('user', 't:user', '9400001', $1, 'supply', 'replacement', 'building', 'completed', 'full', 2021, 'high', 'lagnir', 'unverified')`,
    [b.rows[0].building_id],
  );
  const l = await db.query<{ listing_id: number }>(
    `INSERT INTO core.listings (source_code, provider_listing_id, status, first_seen_at, last_seen_at, current_price, original_price,
       address_text, street, house_number, postcode, property_type, area_m2, match_status, fastnum, heinum, property_key,
       payload_hash, source_fastnum, image_url)
     VALUES ('listings_manual', '31', 'active', '2026-12-01', '2026-12-10', 64900000, 64900000, 'Prófunargata 31, 105 Reykjavík',
       'Prófunargata', '31', '105', 'apartment', 84, 'auto_accepted', '9400001', '9400001', 'src:listings_manual:31', 'h',
       '9400001', 'https://example.test/cover.jpg') RETURNING listing_id`,
  );
  listingId = l.rows[0].listing_id;
  await db.query(
    `INSERT INTO core.listing_details (listing_id, fetched_at, fetch_status, content_hash, images, thumbnails, features,
       bathrooms, brunabotamat) VALUES ($1, now(), 'ok', 'c', ARRAY['https://example.test/1.jpg', 'https://example.test/2.jpg'],
       ARRAY['https://example.test/1s.jpg', 'https://example.test/2s.jpg'], ARRAY['Lyfta', 'Svalir'], 1, 41000000)`,
    [listingId],
  );
});
after(async () => {
  if (web && web !== db) await web.end();
  await db?.end();
});

test("the overview has the point, floor and each part's age", async (t) => {
  if (!db) return t.skip("no database server");
  const o = (await overviewData("9400001", { ads: false }, web!))!;
  assert.ok(o, "overview data");
  assert.deepEqual(o.point, { lon: -21.9, lat: 64.13 });
  assert.equal(o.floorCode, "03");
  assert.equal(o.builtYear, 1962);
  assert.equal(o.ad, null, "no advertisement data unless asked for");
  const part = (g: string) => o.parts!.find((p) => p.group === g)!;
  assert.equal(part("thak").since, 2015);
  assert.equal(part("thak").renewed, true);
  // Painting and unverified user claims do not renew a part.
  assert.equal(part("gluggar").since, 1962);
  assert.equal(part("neysluvatn").since, 1962);
  assert.equal(part("gluggar").status, "due");
  assert.equal(o.parts!.length, 8);
});

test("signed in, the latest matched advertisement comes with its page facts", async (t) => {
  if (!db) return t.skip("no database server");
  const o = (await overviewData("9400001", { ads: true }, web!))!;
  assert.equal(o.ad?.listingId, listingId);
  assert.equal(o.ad?.status, "active");
  assert.equal(o.ad?.price, 64900000);
  assert.equal(o.ad?.image, "https://example.test/1.jpg");
  assert.equal(o.ad?.photos, 2);
  assert.deepEqual(o.ad?.features, ["Lyfta", "Svalir"]);
  assert.equal(o.ad?.bathrooms, 1);
  assert.equal(o.ad?.brunabotamat, 41000000);
  assert.equal(o.ad?.exact, true);
  assert.ok(o.freshness.listingsSeen);
});

test("an unknown property has no point, parts or advertisement", async (t) => {
  if (!db) return t.skip("no database server");
  const o = (await overviewData("9409999", { ads: true }, web!))!;
  assert.equal(o.point, null);
  assert.equal(o.parts, null);
  assert.equal(o.ad, null);
  assert.equal(await overviewData("12", { ads: true }, web!), null);
});
