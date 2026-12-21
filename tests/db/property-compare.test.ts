// Property comparison (0016, lib/app/property-compare.ts): facts for the
// chosen units in the chosen order, asking prices only from advertisements
// still on the market, saved comparisons private to their owner, and their
// properties valued by valuations_refresh. Synthetic data.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import {
  compareUnits,
  deleteComparison,
  getComparison,
  listComparisons,
  saveComparison,
} from "../../lib/app/property-compare";
import { targets } from "../../lib/valuation/jobs";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
let alice = 0,
  bob = 0;

before(async () => {
  db = await freshDatabase([]);
  if (!db) return;
  const u = await db.query<{ user_id: number }>(
    "INSERT INTO app.users (email) VALUES ('alice@example.test'), ('bob@example.test') RETURNING user_id",
  );
  [alice, bob] = u.rows.map((r) => r.user_id);
  await db.query(
    `INSERT INTO core.property_units (fastnum, address_text, property_type, area_m2, rooms, built_year, postcode) VALUES
       ('9300001', 'Samanburðargata 1', 'apartment', 80, 3, 1966, '108'),
       ('9300002', 'Samanburðargata 2', 'apartment', 95, 4, 2005, '108'),
       ('9300003', 'Samanburðargata 3', 'house', 180, 6, 1980, '108')`,
  );
  await db.query(
    `INSERT INTO core.transactions (faerslunumer, contract_date, price_isk, property_count, suitable_for_valuation) VALUES
       ('T1', '2019-05-01', 40000000, 1, true), ('T2', '2024-02-01', 70000000, 1, true),
       ('T3', '2023-06-01', 250000000, 2, false)`,
  );
  await db.query(
    `INSERT INTO core.transaction_properties (faerslunumer, fastnum, row_key, area_m2, rooms) VALUES
       ('T1', '9300001', 'T1|9300001', 80, 3), ('T2', '9300001', 'T2|9300001', 80, 3),
       ('T3', '9300003', 'T3|9300003', 180, 6)`,
  );
  // 9300001: on the market, one reduction. 9300002: an old, removed ad.
  const l = await db.query<{ listing_id: number }>(
    `INSERT INTO core.listings (source_code, provider_listing_id, status, first_seen_at, last_seen_at, current_price, original_price,
       area_m2, bedrooms, address_text, postcode, fastnum, match_status, property_key, payload_hash) VALUES
       ('listings_manual', 'C1', 'active', now() - interval '40 days', now(), 76000000, 79000000, 80, 2,
        'Samanburðargata 1', '108', '9300001', 'auto_accepted', 'fn:9300001', 'h'),
       ('listings_manual', 'C2', 'removed', now() - interval '400 days', now() - interval '300 days', 90000000, 90000000, 95, 3,
        'Samanburðargata 2', '108', '9300002', 'auto_accepted', 'fn:9300002', 'h')
     RETURNING listing_id`,
  );
  await db.query(
    `INSERT INTO core.listing_price_history (listing_id, observed_at, price) VALUES
       ($1, now() - interval '40 days', 79000000), ($1, now() - interval '10 days', 76000000)`,
    [l.rows[0].listing_id],
  );
});
after(async () => {
  await db?.end();
});

test("facts come back in the chosen order; only live ads give asking prices", async (t) => {
  if (!db) return t.skip("no database");
  const rows = await compareUnits(db, [
    "9300003",
    "9300001",
    "9300002",
    "9399999",
  ]);
  assert.deepEqual(
    rows.map((r) => r.fastnum),
    ["9300003", "9300001", "9300002"],
  );
  const [house, flat, old] = rows;
  assert.equal(flat.asking_price, 76_000_000);
  assert.equal(flat.original_price, 79_000_000);
  assert.equal(flat.reductions, 1);
  assert.equal(flat.reduced_by, 3_000_000);
  assert.equal(flat.bedrooms, 2);
  assert.equal(flat.last_sale_price, 70_000_000);
  assert.equal(flat.last_sale_date, "2024-02-01");
  assert.equal(flat.last_sale_bundle, false);
  // A removed advertisement is history, not an asking price.
  assert.equal(old.listing_status, "removed");
  assert.equal(old.asking_price, null);
  assert.equal(old.days_on_market, null);
  // A two-property contract's price is flagged.
  assert.equal(house.last_sale_bundle, true);
  assert.equal(house.listing_status, null);
});

test("saved comparisons are private, validated and limited", async (t) => {
  if (!db) return t.skip("no database");
  const id = await saveComparison(db, alice, {
    id: null,
    name: "  Hlíðarnar   og Vesturbær ",
    fastnums: ["9300001", "9300002"],
    inputs: {
      "9300001": { offer: 75_000_000, ten: 2_000_000, sneaky: true },
      "9300003": { offer: 1 },
    },
  });
  const mine = await getComparison(db, alice, id);
  assert.equal(mine?.name, "Hlíðarnar og Vesturbær");
  assert.deepEqual(mine?.fastnums, ["9300001", "9300002"]);
  assert.deepEqual(Object.keys(mine!.inputs), ["9300001"]);
  assert.equal(mine!.inputs["9300001"].offer, 75_000_000);
  // Bob can neither read, list, change nor delete it.
  assert.equal(await getComparison(db, bob, id), null);
  assert.equal((await listComparisons(db, bob)).length, 0);
  await assert.rejects(
    saveComparison(db, bob, {
      id,
      name: "Stolið",
      fastnums: ["9300001"],
      inputs: {},
    }),
    /fannst ekki/u,
  );
  await deleteComparison(db, bob, id);
  assert.ok(await getComparison(db, alice, id));
  // Validation.
  await assert.rejects(
    saveComparison(db, alice, {
      id: null,
      name: "Hlíðarnar og Vesturbær",
      fastnums: ["9300001"],
      inputs: {},
    }),
    /þessu nafni/u,
  );
  await assert.rejects(
    saveComparison(db, alice, {
      id: null,
      name: "Óþekkt",
      fastnums: ["9300001", "9399999"],
      inputs: {},
    }),
    /fannst ekki í kaupskrá/u,
  );
  await assert.rejects(
    saveComparison(db, alice, {
      id: null,
      name: "Of margar",
      fastnums: ["9300001", "9300002", "9300003", "1", "2", "3"],
      inputs: {},
    }),
    /1–5/u,
  );
  await assert.rejects(
    saveComparison(db, alice, {
      id: null,
      name: "Röng upphæð",
      fastnums: ["9300001"],
      inputs: { "9300001": { offer: "mikið" } },
    }),
    /Kauptilboð/u,
  );
  // The database refuses malformed rows even without the library.
  await assert.rejects(
    db.query(
      "INSERT INTO app.property_comparisons (user_id, name, fastnums) VALUES ($1, 'x', ARRAY['12'])",
      [alice],
    ),
  );
  // Update keeps the id; delete by the owner removes it.
  const same = await saveComparison(db, alice, {
    id,
    name: "Endurnefnt",
    fastnums: ["9300002", "9300003"],
    inputs: {},
  });
  assert.equal(same, id);
  assert.deepEqual((await getComparison(db, alice, id))?.fastnums, [
    "9300002",
    "9300003",
  ]);
});

test("properties in saved comparisons are valued daily", async (t) => {
  if (!db) return t.skip("no database");
  const before = (await targets(db)).map((u) => u.fastnum);
  assert.ok(before.includes("9300002") && before.includes("9300003"));
  for (const c of await listComparisons(db, alice))
    await deleteComparison(db, alice, c.comparison_id);
  const after = (await targets(db)).map((u) => u.fastnum);
  // 9300001 is still advertised, so it is still valued; the others are not.
  assert.deepEqual(after, ["9300001"]);
});
