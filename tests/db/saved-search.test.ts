// Saved advertisement searches as watches (target_type 'search'): only
// certain matches notify, only the chosen events, only events after the watch
// was created, and only the watch's owner. Synthetic data only.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import { addWatch, watches } from "../../lib/app/user-data";
import { generateNotifications } from "../../lib/notify/jobs";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
let alice = 0,
  bob = 0;

async function listing(
  id: string,
  postcode: string,
  price: number,
  area: number | null,
  type = "apartment",
) {
  const r = await db!.query<{ listing_id: number }>(
    `INSERT INTO core.listings (source_code, provider_listing_id, status, first_seen_at, last_seen_at, current_price, original_price,
       address_text, street, house_number, postcode, property_type, area_m2, match_status, property_key, payload_hash)
     VALUES ('listings_manual', $1, 'active', '2026-12-01', '2026-12-10', $2, $2, $3, 'Prófunargata', '5', $4, $5, $6,
       'unmatched', 'src:listings_manual:' || $1, 'h') RETURNING listing_id`,
    [
      id,
      price,
      `Prófunargata ${id}, ${postcode} Reykjavík`,
      postcode,
      type,
      area,
    ],
  );
  return r.rows[0].listing_id;
}

before(async () => {
  db = await freshDatabase([]);
  if (!db) return;
  const u = await db.query<{ user_id: number }>(
    "INSERT INTO app.users (email) VALUES ('alice@example.test'), ('bob@example.test') RETURNING user_id",
  );
  [alice, bob] = u.rows.map((r) => r.user_id);
});
after(async () => {
  await db?.end();
});

test("addWatch accepts only canonical saved searches with filters", async (t) => {
  if (!db) return t.skip("no database");
  await addWatch(
    db,
    alice,
    "search",
    "pnr=105&verd_til=60",
    "Ódýrt í 105",
    "daily",
    ["listed", "price_changed"],
  );
  for (const bad of ["", "rada=verd_upp", "verd_til=60&pnr=105", "pnr=105'--"])
    await assert.rejects(
      addWatch(db, alice, "search", bad, null, "daily"),
      /Ógilt vöktunarviðfang/,
    );
  await assert.rejects(
    addWatch(db, alice, "search", "pnr=105", null, "daily", ["hacked"]),
    /Óþekkt tegund/,
  );
  // Bob saves a search with all events except registered sales.
  await addWatch(db, bob, "search", "fm_fra=100", null, "instant", [
    "listed",
    "removed",
  ]);
  const a = await watches(db, alice);
  assert.equal(a.length, 1);
  assert.deepEqual(a[0].events, ["listed", "price_changed"]);
  assert.equal(a[0].label, "Ódýrt í 105");
});

test("search watches notify about certain matches and chosen events only", async (t) => {
  if (!db) return t.skip("no database");
  await db.query("UPDATE app.watchlist_items SET created_at = '2026-11-01'");
  const cheap = await listing("1", "105", 55e6, 80); // Alice: yes
  const dear = await listing("2", "105", 75e6, 120); // Alice: price too high; Bob: 120 m²
  const other = await listing("3", "108", 50e6, null); // Alice: wrong postcode; Bob: area unknown
  const old = await listing("4", "105", 50e6, 70); // event before the watch existed
  await db.query(
    `INSERT INTO core.listing_status_history (listing_id, at, event, status, detail) VALUES
       ($1, '2026-12-01', 'listed', 'active', NULL),
       ($1, '2026-12-05', 'price_reduced', 'active', '{"from": 57000000, "to": 55000000}'),
       ($1, '2026-12-06', 'removed', 'removed', NULL),
       ($2, '2026-12-02', 'listed', 'active', NULL),
       ($2, '2026-12-07', 'removed', 'removed', NULL),
       ($3, '2026-12-03', 'listed', 'active', NULL),
       ($4, '2026-10-01', 'listed', 'active', NULL)`,
    [cheap, dear, other, old],
  );
  const client = await db.connect();
  try {
    const r = await generateNotifications(client, { eventId: 0, batchId: 0 });
    const rows = await db.query<{
      user_id: number;
      title: string;
      body: string;
      url: string | null;
    }>(
      "SELECT user_id, title, body, url FROM app.notifications ORDER BY user_id, event_at",
    );
    const of = (u: number) => rows.rows.filter((n) => n.user_id === u);
    // Alice: listed + price cut of the cheap flat; not its removal (event not chosen).
    assert.deepEqual(
      of(alice).map((n) => n.title),
      [
        "Ný auglýsing: Prófunargata 1, 105 Reykjavík",
        "Verðlækkun: Prófunargata 1, 105 Reykjavík",
      ],
    );
    assert.match(of(alice)[0].body, /Leit: Ódýrt í 105\.$/u);
    assert.equal(of(alice)[0].url, "/auglysingar?pnr=105&verd_til=60");
    // Bob (≥ 100 m²): the large flat listed and removed; unknown area never notifies.
    assert.deepEqual(
      of(bob).map((n) => n.title),
      [
        "Ný auglýsing: Prófunargata 2, 105 Reykjavík",
        "Ekki lengur auglýst: Prófunargata 2, 105 Reykjavík",
      ],
    );
    assert.equal(r.inserted, 4);
    assert.equal(r.instant, 2); // Bob's watch is instant
    // Idempotent.
    assert.equal(
      (await generateNotifications(client, { eventId: 0, batchId: 0 }))
        .inserted,
      0,
    );
    // A watch that stops parsing (e.g. after a filter is renamed) is skipped.
    await db.query(
      "UPDATE app.watchlist_items SET target_key = 'gamalt=1' WHERE user_id = $1",
      [alice],
    );
    await db.query("DELETE FROM app.notifications");
    const again = await generateNotifications(client, {
      eventId: 0,
      batchId: 0,
    });
    assert.equal(again.inserted, 2);
  } finally {
    client.release();
  }
});
