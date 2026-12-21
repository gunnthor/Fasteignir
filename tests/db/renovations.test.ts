// Renovation history entered on the website, its review, the renovation
// search filters, conflicts and "newly discovered renovation" notifications
// (migration 0017, D29). Synthetic register (Prófunargata, fastnum 92000xx).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import pg from "pg";
import {
  addManualClaim,
  addTextClaims,
  adminAddClaim,
  conflicts,
  previewClaims,
  reviewClaim,
  withdrawClaim,
} from "../../lib/app/renovations";
import { addWatch } from "../../lib/app/user-data";
import { parseSearch, searchListings } from "../../lib/listing-search";
import { generateNotifications } from "../../lib/notify/jobs";
import { freshDatabase, testUrl } from "./helpers";

let db: pg.Pool | null = null;
// The website's connection: the restricted role when the cluster has it.
let web: pg.Pool | null = null;
let webRole = false;
let alice = 0,
  bob = 0,
  admin = 0;
let b1 = 0;
const listingIds: Record<string, number> = {};
const YEAR = new Date().getUTCFullYear();
const manual = (over: Record<string, string> = {}) => ({
  component: "roof",
  action: "replacement",
  stage: "completed",
  extent: "full",
  scope: "building",
  yearFrom: String(YEAR - 3),
  yearTo: "",
  sourceDate: "",
  source: "eigandi",
  label: "",
  ...over,
});

before(async () => {
  db = await freshDatabase([]);
  if (!db) return;
  webRole = Boolean(
    (await db.query("SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web'"))
      .rowCount,
  );
  web = webRole
    ? new pg.Pool({
        connectionString: testUrl()!,
        options: "-c role=fasteign_web",
        max: 3,
      })
    : db;
  const user = async (email: string, role = "user") =>
    (
      await db!.query<{ user_id: number }>(
        "INSERT INTO app.users (email, role) VALUES ($1, $2) RETURNING user_id",
        [email, role],
      )
    ).rows[0].user_id;
  alice = await user("alice@example.test");
  bob = await user("bob@example.test");
  admin = await user("stjori@example.test", "admin");
  await db.query(
    "INSERT INTO core.land_parcels (landnr) VALUES ('810001'), ('810002')",
  );
  const building = async (landnr: string) =>
    (
      await db!.query<{ building_id: number }>(
        "INSERT INTO core.buildings (landnr, matshluti, built_year) VALUES ($1, '01', 1962) RETURNING building_id",
        [landnr],
      )
    ).rows[0].building_id;
  b1 = await building("810001");
  const b2 = await building("810002");
  await db.query(
    `INSERT INTO core.property_units (fastnum, heinum, building_id, fepilog, property_type, area_m2, address_text, built_year) VALUES
       ('9200001', '7001', $1, '010101', 'apartment', 80, 'Prófunargata 5', 1962),
       ('9200002', '7001', $1, '010201', 'apartment', 82, 'Prófunargata 5', 1962),
       ('9200009', '7002', $2, '010101', 'house', 160, 'Prófunargata 9', 1975)`,
    [b1, b2],
  );
  const listing = async (
    id: string,
    fastnum: string | null,
    heinum: string | null,
  ) =>
    (
      await db!.query<{ listing_id: number }>(
        `INSERT INTO core.listings (source_code, provider_listing_id, status, first_seen_at, last_seen_at, current_price, original_price,
           address_text, street, house_number, postcode, property_type, area_m2, match_status, fastnum, heinum, property_key, payload_hash)
         VALUES ('listings_manual', $1, 'active', '2026-12-01', '2026-12-10', 60000000, 60000000, 'Prófunargata ' || $1 || ', 105 Reykjavík',
           'Prófunargata', $1, '105', 'apartment', 80, CASE WHEN $2::text IS NULL THEN 'unmatched' ELSE 'auto_accepted' END, $2, $3,
           'src:listings_manual:' || $1, 'h') RETURNING listing_id`,
        [id, fastnum, heinum],
      )
    ).rows[0].listing_id;
  listingIds.a = await listing("1", "9200001", "7001");
  listingIds.b = await listing("2", "9200002", "7001");
  listingIds.c = await listing("3", "9200009", "7002");
  listingIds.d = await listing("4", null, null);
});
after(async () => {
  if (web && web !== db) await web.end();
  await db?.end();
});

const TEXT =
  "Þak endurnýjað árið 2019. Skipt um alla glugga 2015. Skolplagnir fóðraðar 2021. Hringið í 555-1234.";

test("website entries go in unverified through the website role and count only once verified", async (t) => {
  if (!db) return t.skip("no database");
  const preview = previewClaims(TEXT, "2024-05-01");
  assert.ok(preview.length >= 3, "the text yields claims");
  const all = preview.map((_, i) => i);
  const r = await addTextClaims(web!, alice, "9200001", {
    text: TEXT,
    sourceDate: "1.5.2024",
    source: "auglysing",
    label: "fasteignir.is",
    picks: [...all, 99, -1],
  });
  assert.ok(r.ok);
  assert.equal(r.ok && r.value.added, preview.length);
  const rows = await db.query(
    `SELECT source_kind, verification_status, building_id, heinum, published_at::date::text AS published, evidence,
       source_label, submitted_by FROM core.renovation_events WHERE submitted_by = $1`,
    [alice],
  );
  assert.equal(rows.rowCount, preview.length);
  for (const x of rows.rows) {
    assert.equal(x.source_kind, "user");
    assert.equal(x.verification_status, "unverified");
    assert.equal(Number(x.building_id), b1);
    assert.equal(x.heinum, "7001");
    assert.equal(x.published, "2024-05-01");
    assert.equal(x.source_label, "Söluauglýsing: fasteignir.is");
    assert.ok(!x.evidence || x.evidence.length <= 120);
    assert.ok(!String(x.evidence ?? "").includes("555-1234"));
  }
  // Not evidence until verified.
  const evidence = await db.query(
    "SELECT count(*)::int AS n FROM analytics.renovation_evidence WHERE fastnum = '9200001'",
  );
  assert.equal(evidence.rows[0].n, 0);
  // The same text again adds nothing; no pick is an error.
  const again = await addTextClaims(web!, alice, "9200001", {
    text: TEXT,
    sourceDate: "2024-05-01",
    source: "auglysing",
    label: "fasteignir.is",
    picks: all,
  });
  assert.ok(again.ok && again.value.added === 0);
  const none = await addTextClaims(web!, alice, "9200001", {
    text: TEXT,
    sourceDate: "",
    source: "auglysing",
    label: "",
    picks: [],
  });
  assert.equal(none.ok, false);
  const unknown = await addTextClaims(web!, alice, "9299999", {
    text: TEXT,
    sourceDate: "",
    source: "auglysing",
    label: "",
    picks: [0],
  });
  assert.equal(unknown.ok, false);
  // Only the author withdraws, and only while unverified.
  const id = (
    await db.query<{ renovation_id: number }>(
      "SELECT renovation_id FROM core.renovation_events WHERE submitted_by = $1 ORDER BY renovation_id LIMIT 1",
      [alice],
    )
  ).rows[0].renovation_id;
  assert.equal(await withdrawClaim(web!, bob, id), false);
  assert.equal(await withdrawClaim(web!, alice, id), true);
  assert.equal(await withdrawClaim(web!, alice, id), false);
});

test("the website role may insert claims but not rewrite them", async (t) => {
  if (!db) return t.skip("no database");
  if (!webRole) return t.skip("no fasteign_web role in this cluster");
  await assert.rejects(
    web!.query(
      "UPDATE core.renovation_events SET component = 'roof' WHERE submitted_by = $1",
      [alice],
    ),
    /permission denied/u,
  );
  await assert.rejects(
    web!.query("DELETE FROM core.renovation_events"),
    /permission denied/u,
  );
  const ok = await db.query<{ ok: boolean }>(
    "SELECT has_table_privilege('fasteign_web', 'analytics.renovation_evidence', 'SELECT') AS ok",
  );
  assert.equal(ok.rows[0].ok, true);
});

test("hand-entered claims are validated", async (t) => {
  if (!db) return t.skip("no database");
  const future = await addManualClaim(
    web!,
    alice,
    "9200001",
    manual({ yearFrom: String(YEAR + 2) }),
  );
  assert.equal(future.ok, false);
  const badPart = await addManualClaim(
    web!,
    alice,
    "9200001",
    manual({ component: "pool" }),
  );
  assert.equal(badPart.ok, false);
  const badSource = await addManualClaim(
    web!,
    alice,
    "9200001",
    manual({ source: "permit" }),
  );
  assert.equal(badSource.ok, false, "users cannot claim official sources");
});

test("renovation filters: certain, unknown and denied", async (t) => {
  if (!db) return t.skip("no database");
  // A building-level roof renewal seven years ago, verified.
  const roof = await addManualClaim(
    web!,
    alice,
    "9200001",
    manual({ yearFrom: String(YEAR - 7) }),
  );
  assert.ok(roof.ok);
  assert.ok(
    (await reviewClaim(web!, admin, roof.ok ? roof.value : 0, "verified", ""))
      .ok,
  );
  // An advertisement of the house says its windows are original.
  await db.query(
    `INSERT INTO core.renovation_events (source_kind, source_ref, listing_id, component, action, scope, stage, extent,
       confidence, evidence, published_at)
     VALUES ('listing', 'listings_manual:3', $1, 'windows', 'replacement', 'unit', 'negated', 'unknown', 'high',
       'gluggar upprunalegir', '2025-03-01')`,
    [listingIds.c],
  );
  const search = async (q: Record<string, string | string[]>) =>
    searchListings(db!, parseSearch({ pnr: "105", ...q }).filters, {
      scope: "all",
    });
  // Roof within 10 years: both flats of building 1 for certain, the others unknown.
  const roof10 = await search({ framkv: "thak:10" });
  assert.equal(roof10.total, 2);
  assert.equal(roof10.unknown, 2);
  assert.deepEqual(
    roof10.rows.map((r) => r.listingId).sort(),
    [listingIds.a, listingIds.b].sort(),
  );
  assert.deepEqual(
    roof10.rows.find((r) => r.listingId === listingIds.a)?.renovations,
    [{ component: "roof", year: YEAR - 7, verified: true }],
  );
  // Within five years: nobody for certain, everybody unknown.
  const roof2 = await search({ framkv: "thak:5", othekkt: "1" });
  assert.equal(roof2.total, 4);
  const roof2Strict = await search({ framkv: "thak:5" });
  assert.equal(roof2Strict.total, 0);
  // Windows at any time: the house is excluded even with unknowns included…
  const windows = await search({ framkv: "gluggar:0", othekkt: "1" });
  assert.equal(windows.total, 3);
  assert.ok(!windows.rows.some((r) => r.listingId === listingIds.c));
  // …unless only verified information counts.
  const verified = await search({
    framkv: "gluggar:0",
    framkv_stadfest: "1",
    othekkt: "1",
  });
  assert.equal(verified.total, 4);
  // Unknown history: only the unmatched advertisement.
  const unknown = await search({ framkv_othekkt: "1" });
  assert.deepEqual(
    unknown.rows.map((r) => r.listingId),
    [listingIds.d],
  );
  // Major works need windows and pipes too.
  const major = await search({ framkv_helstu: "1" });
  assert.equal(major.total, 0);
});

test("an administrator's correction supersedes a claim and keeps it", async (t) => {
  if (!db) return t.skip("no database");
  const original = (
    await db.query<{ renovation_id: number }>(
      "SELECT renovation_id FROM core.renovation_events WHERE component = 'roof' AND source_kind = 'user' AND verification_status = 'verified'",
    )
  ).rows[0].renovation_id;
  const r = await adminAddClaim(web!, admin, "9200001", {
    ...manual({
      yearFrom: String(YEAR - 4),
      source: "permit",
      label: "BN000123",
    }),
    supersedes: original,
  });
  assert.ok(r.ok);
  const rows = await db.query(
    "SELECT renovation_id, source_kind, verification_status, review_note, supersedes, year_from FROM core.renovation_events WHERE renovation_id = ANY($1::bigint[]) ORDER BY renovation_id",
    [[original, r.ok ? r.value : 0]],
  );
  assert.equal(rows.rows[0].verification_status, "rejected");
  assert.match(rows.rows[0].review_note, /Leiðrétt með færslu #\d+/u);
  assert.equal(rows.rows[1].source_kind, "permit");
  assert.equal(rows.rows[1].verification_status, "verified");
  assert.equal(Number(rows.rows[1].supersedes), original);
  assert.equal(rows.rows[1].year_from, YEAR - 4);
  const missing = await adminAddClaim(web!, admin, "9200001", {
    ...manual({ source: "permit" }),
    supersedes: 999999,
  });
  assert.equal(missing.ok, false);
});

test("conflicting evidence is found, not merged", async (t) => {
  if (!db) return t.skip("no database");
  // The house's windows: renewed in 2010 per a permit, but a 2025 advertisement says original.
  const permit = await adminAddClaim(web!, admin, "9200009", {
    ...manual({
      component: "windows",
      scope: "unit",
      yearFrom: "2010",
      source: "permit",
    }),
    supersedes: null,
  });
  assert.ok(permit.ok);
  // The roof of building 1: renewed four years ago (permit) and, per an inspection, seven years ago.
  const inspection = await adminAddClaim(web!, admin, "9200002", {
    ...manual({ yearFrom: String(YEAR - 8), source: "inspection" }),
    supersedes: null,
  });
  assert.ok(inspection.ok);
  const found = await conflicts(db);
  const windows = found.find((c) => c.component === "windows");
  assert.ok(windows?.denied);
  assert.equal(windows?.fastnum, "9200009");
  const roof = found.find((c) => c.component === "roof");
  assert.ok(roof && !roof.denied);
  assert.equal(roof?.ids.length, 2);
  // Every claim is still stored.
  const kept = await db.query(
    "SELECT count(*)::int AS n FROM core.renovation_events WHERE component IN ('roof', 'windows')",
  );
  assert.ok(kept.rows[0].n >= 5);
});

test("verified renovations notify the building's watchers once", async (t) => {
  if (!db) return t.skip("no database");
  await addWatch(db, bob, "property", "9200002", "Íbúð Bobs", "daily");
  const since = (await db.query<{ t: string }>("SELECT now()::text AS t"))
    .rows[0].t;
  const sewer = await addManualClaim(
    web!,
    alice,
    "9200001",
    manual({ component: "sewer", yearFrom: String(YEAR - 1) }),
  );
  assert.ok(sewer.ok);
  const run = async (renovationAt: string) => {
    const client = await db!.connect();
    try {
      return await generateNotifications(client, {
        eventId: 1e9,
        batchId: 1e9,
        renovationAt,
      });
    } finally {
      client.release();
    }
  };
  const before = await run(since);
  assert.equal(before.inserted, 0, "unverified entries never notify");
  await reviewClaim(web!, admin, sewer.ok ? sewer.value : 0, "verified", "");
  const r = await run(since);
  assert.equal(r.inserted, 1);
  const n = await db.query(
    "SELECT user_id, kind, title, body, url FROM app.notifications WHERE kind = 'renovation_found'",
  );
  assert.equal(n.rowCount, 1);
  assert.equal(Number(n.rows[0].user_id), bob);
  assert.equal(n.rows[0].url, "/eign/9200002");
  assert.match(n.rows[0].title, /^Framkvæmd skráð: Prófunargata 5$/u);
  assert.match(n.rows[0].body, /Frárennslislagnir/u);
  // Rerun from the same watermark: no duplicate.
  assert.equal((await run(since)).inserted, 0);
});
