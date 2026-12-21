// "Meaningful valuation change" notifications (§9, 0015): only property
// watches that include the event, only changes of at least the configured
// share against the user's baseline, never across models, once per day.
// Synthetic data only.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import { addWatch } from "../../lib/app/user-data";
import { generateNotifications } from "../../lib/notify/jobs";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
let alice = 0,
  bob = 0;

async function valuation(
  fastnum: string,
  on: string,
  central: number,
  model = "comparables-v1",
) {
  await db!.query(
    `INSERT INTO analytics.property_valuations (fastnum, valued_on, model, available, central, low, high, comparables, inputs)
     VALUES ($1, $2, $3, true, $4::bigint, round($4::bigint * 0.9), round($4::bigint * 1.1), 12, '{}')
     ON CONFLICT (fastnum, valued_on, model) DO UPDATE SET central = excluded.central, created_at = now()`,
    [fastnum, on, model, central],
  );
}

async function run(since: string) {
  const c = await db!.connect();
  try {
    return await generateNotifications(c, {
      eventId: 1e9,
      batchId: 1e9,
      valuationAt: since,
    });
  } finally {
    c.release();
  }
}

const notes = async (userId: number) =>
  (
    await db!.query<{ kind: string; title: string; body: string }>(
      "SELECT kind, title, body FROM app.notifications WHERE user_id = $1 AND kind = 'valuation_changed' ORDER BY notification_id",
      [userId],
    )
  ).rows;

before(async () => {
  db = await freshDatabase([]);
  if (!db) return;
  const u = await db.query<{ user_id: number }>(
    "INSERT INTO app.users (email) VALUES ('alice@example.test'), ('bob@example.test') RETURNING user_id",
  );
  [alice, bob] = u.rows.map((r) => r.user_id);
  await db.query(
    "INSERT INTO core.property_units (fastnum, address_text) VALUES ('2000001', 'Prófunargata 5'), ('2000002', 'Prófunargata 7')",
  );
});
after(async () => {
  await db?.end();
});

test("property watches include valuation changes by default, others do not", async (t) => {
  if (!db) return t.skip("no database");
  await addWatch(db, alice, "property", "2000001", null, "daily");
  await addWatch(db, alice, "area", "108", null, "daily");
  const r = await db.query<{ target_type: string; v: boolean }>(
    "SELECT target_type, events @> ARRAY['valuation_changed'] AS v FROM app.watchlist_items WHERE user_id = $1 ORDER BY target_type",
    [alice],
  );
  assert.deepEqual(
    r.rows.map((x) => [x.target_type, x.v]),
    [
      ["area", false],
      ["property", true],
    ],
  );
  // Bob watches the same unit but without the event.
  await addWatch(db, bob, "property", "2000001", null, "daily", ["listed"]);
});

test("small changes are ignored; a meaningful one notifies the right user once", async (t) => {
  if (!db) return t.skip("no database");
  // Baseline before the watch existed.
  await db.query(
    "UPDATE app.watchlist_items SET created_at = '2026-12-10' WHERE target_type = 'property'",
  );
  await valuation("2000001", "2026-12-05", 100_000_000);
  let since = "2026-12-01";
  await valuation("2000001", "2026-12-12", 102_000_000); // +2 %
  await run(since);
  assert.equal((await notes(alice)).length, 0);
  since = (await db.query("SELECT now()::text AS t")).rows[0].t;
  await valuation("2000001", "2026-12-14", 104_000_000); // +4 % from baseline
  await run(since);
  assert.equal((await notes(alice)).length, 0, "below 5 % of the baseline");
  since = (await db.query("SELECT now()::text AS t")).rows[0].t;
  await valuation("2000001", "2026-12-16", 106_000_000); // +6 % from baseline
  const r = await run(since);
  const a = await notes(alice);
  assert.equal(a.length, 1);
  assert.match(a[0].title, /^Verðmat hækkaði: Prófunargata 5/u);
  assert.match(a[0].body, /100\.000\.000 kr\. í 106\.000\.000 kr\. \(\+6%\)/u);
  assert.equal((await notes(bob)).length, 0, "Bob did not choose the event");
  // The watermark moves on; a rerun over the same window adds nothing.
  assert.ok(r.valuationAt && r.valuationAt > since);
  await run(since);
  assert.equal((await notes(alice)).length, 1);
});

test("the last notified value becomes the new baseline; models are not mixed", async (t) => {
  if (!db) return t.skip("no database");
  let since = (await db.query("SELECT now()::text AS t")).rows[0].t;
  await valuation("2000001", "2026-12-18", 108_000_000); // +1,9 % from 106 M
  await run(since);
  assert.equal((await notes(alice)).length, 1);
  since = (await db.query("SELECT now()::text AS t")).rows[0].t;
  // A different model at a very different level is not a change.
  await valuation("2000001", "2026-12-18", 140_000_000, "comparables-v1-index");
  await run(since);
  assert.equal((await notes(alice)).length, 1);
  since = (await db.query("SELECT now()::text AS t")).rows[0].t;
  await valuation("2000001", "2026-12-20", 99_000_000); // −6,6 % from 106 M
  await run(since);
  const a = await notes(alice);
  assert.equal(a.length, 2);
  assert.match(a[1].title, /^Verðmat lækkaði/u);
  assert.match(a[1].body, /−6,6%/u);
});
