// Accounts, private data isolation and notifications against PostgreSQL.
// Synthetic users and data only; no email is sent (memory mailer).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import {
  acceptInvitation,
  authenticate,
  createInvitation,
  MAX_FAILURES,
  startSession,
  userForSession,
} from "../../lib/auth/accounts";
import {
  addProperty,
  addWatch,
  myProperties,
  removeProperty,
  removeWatch,
  updatePropertyDetails,
  watches,
} from "../../lib/app/user-data";
import { memoryMailer } from "../../lib/mailer";
import {
  deliverOutbox,
  generateNotifications,
  queueDigests,
} from "../../lib/notify/jobs";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
let alice = 0,
  bob = 0;

before(async () => {
  db = await freshDatabase([]);
  if (!db) return;
  // Minimal register: one address, one unit, one listing with events.
  await db.query(`INSERT INTO ops.import_batches (source_code, retrieved_at, content_sha256, row_count, status)
    VALUES ('hms_kaupskra', now(), repeat('a', 64), 1, 'loaded')`);
  await db.query("INSERT INTO core.land_parcels (landnr) VALUES ('800001')");
  await db.query(`INSERT INTO core.addresses (heinum, landnr, street, house_number, postcode, normalized_key, location_status)
    VALUES ('9000005', '800001', 'Prófunargata', '5', '108', 'prófunargata 5', 'single')`);
  await db.query(`INSERT INTO core.property_units (fastnum, heinum, fepilog, property_type, area_m2, address_text)
    VALUES ('9100001', '9000005', '010101', 'apartment', 82.4, 'Prófunargata 5')`);
});
after(async () => {
  await db?.end();
});

test("invite-only accounts: invitation, password rules, sign-in, sessions", async (t) => {
  if (!db) return t.skip("no database");
  const token = await createInvitation(db, "Alice@Example.test", "admin", null);
  await assert.rejects(
    createInvitation(db, "not-an-email", "user", null),
    /Ógilt netfang/,
  );
  await assert.rejects(acceptInvitation(db, token, "short", null), /minnst 10/);
  const a = await acceptInvitation(
    db,
    token,
    "langt-og-gott-lykilord",
    "Alice",
  );
  alice = a.userId;
  assert.equal(a.role, "admin");
  assert.equal(a.email, "alice@example.test");
  // An invitation works once.
  await assert.rejects(
    acceptInvitation(db, token, "langt-og-gott-lykilord", null),
    /ógilt eða útrunnið/,
  );
  bob = (
    await acceptInvitation(
      db,
      await createInvitation(db, "bob@example.test", "user", alice),
      "annad-gott-lykilord",
      null,
    )
  ).userId;

  assert.equal(
    await authenticate(db, "alice@example.test", "rangt-lykilord"),
    null,
  );
  const ok = await authenticate(
    db,
    "ALICE@example.test",
    "langt-og-gott-lykilord",
  );
  assert.ok(ok && ok !== "locked" && ok.userId === alice);
  const { token: session } = await startSession(db, alice, "test");
  assert.equal((await userForSession(db, session))?.userId, alice);
  assert.equal(await userForSession(db, `${session}x`), null);
  // Stored hashes only: the raw token is not in the database.
  assert.equal(
    (
      await db.query("SELECT 1 FROM app.sessions WHERE session_hash = $1", [
        session,
      ])
    ).rowCount,
    0,
  );
  // Disabled users lose their sessions' effect immediately.
  await db.query(
    "UPDATE app.users SET status = 'disabled' WHERE user_id = $1",
    [alice],
  );
  assert.equal(await userForSession(db, session), null);
  await db.query("UPDATE app.users SET status = 'active' WHERE user_id = $1", [
    alice,
  ]);
});

test("repeated wrong passwords lock the address for a while", async (t) => {
  if (!db) return t.skip("no database");
  for (let i = 0; i < MAX_FAILURES; i++)
    assert.equal(
      await authenticate(db, "bob@example.test", "vitlaust-lykilord"),
      null,
    );
  assert.equal(
    await authenticate(db, "bob@example.test", "annad-gott-lykilord"),
    "locked",
  );
  await db.query("DELETE FROM app.login_attempts");
});

test("one user cannot see or change another user's properties and watches", async (t) => {
  if (!db) return t.skip("no database");
  await addProperty(db, bob, "9100001", "owner", "Íbúðin mín");
  await addWatch(db, bob, "property", "9100001", null, "instant");
  await addWatch(db, alice, "area", "108", "Hverfið", "daily");
  assert.equal((await myProperties(db, alice)).length, 0);
  const bobs = await myProperties(db, bob);
  assert.equal(bobs.length, 1);
  assert.equal(bobs[0].address, "Prófunargata 5");
  // Alice tries Bob's ids: nothing happens.
  await removeProperty(db, alice, bobs[0].user_property_id);
  await removeWatch(db, alice, (await watches(db, bob))[0].watch_id);
  assert.equal((await myProperties(db, bob)).length, 1);
  assert.equal((await watches(db, bob)).length, 1);
  await assert.rejects(
    addProperty(db, bob, "123", "owner", null),
    /sjö tölustafir/,
  );
  await assert.rejects(
    addWatch(db, bob, "street", "'; DROP TABLE x; --", null, "daily"),
    /Ógilt/,
  );
});

test("listing events become notifications for the right users only; emails queue and deliver", async (t) => {
  if (!db) return t.skip("no database");
  // Watches were created before these events.
  await db.query("UPDATE app.watchlist_items SET created_at = '2026-01-01'");
  const l = await db.query<{ listing_id: number }>(
    `INSERT INTO core.listings (source_code, provider_listing_id, status, first_seen_at, last_seen_at, current_price, original_price,
       address_text, street, house_number, postcode, property_type, fastnum, heinum, match_status, property_key, payload_hash)
     VALUES ('listings_manual', 'X1', 'active', '2026-12-01', '2026-12-10', 62900000, 64900000, 'Prófunargata 5, 108 Reykjavík',
       'Prófunargata', '5', '108', 'apartment', '9100001', '9000005', 'auto_accepted', 'fn:9100001', 'h') RETURNING listing_id`,
  );
  const id = l.rows[0].listing_id;
  await db.query(
    `INSERT INTO core.listing_status_history (listing_id, at, event, status, detail) VALUES
       ($1, '2026-12-01', 'listed', 'active', NULL),
       ($1, '2026-12-10', 'price_reduced', 'active', '{"from": 64900000, "to": 62900000}'),
       ($1, '2026-12-11', 'unavailable', 'unavailable', NULL)`,
    [id],
  );
  const client = await db.connect();
  try {
    const r = await generateNotifications(client, { eventId: 0, batchId: 0 });
    // Bob (property, instant) and Alice (area 108, daily) each get listed + price change; "unavailable" is not notified.
    assert.equal(r.inserted, 4);
    assert.equal(r.instant, 2);
    // Idempotent: the same events again insert nothing.
    assert.equal(
      (await generateNotifications(client, { eventId: 0, batchId: 0 }))
        .inserted,
      0,
    );
    const bobNotes = await db.query<{ title: string; body: string }>(
      "SELECT title, body FROM app.notifications WHERE user_id = $1 ORDER BY event_at",
      [bob],
    );
    assert.deepEqual(
      bobNotes.rows.map((n) => n.title),
      [
        "Ný auglýsing: Prófunargata 5, 108 Reykjavík",
        "Verðlækkun: Prófunargata 5, 108 Reykjavík",
      ],
    );
    assert.equal(
      bobNotes.rows[1].body,
      "Ásett verð lækkaði úr 64.900.000 kr. í 62.900.000 kr. (−3,1%).",
    );
    // Alice's daily digest: one email with both items.
    assert.equal(await queueDigests(client, "daily", "2026-12-12"), 1);
    assert.equal(await queueDigests(client, "daily", "2026-12-12"), 0);
  } finally {
    client.release();
  }
  const mailer = memoryMailer();
  mailer.failNext = 1;
  const first = await deliverOutbox(db, mailer, {
    emailEnabled: false,
    live: false,
  });
  assert.deepEqual(first, { sent: 2, failed: 1, suppressed: 0 });
  // The failed one waits for its backoff, then goes.
  await db.query(
    "UPDATE app.notification_outbox SET next_attempt_at = now() WHERE status = 'pending'",
  );
  assert.equal(
    (await deliverOutbox(db, mailer, { emailEnabled: false, live: false }))
      .sent,
    1,
  );
  assert.equal(mailer.outbox.length, 3);
  const to = mailer.outbox.map((m) => m.to).sort();
  assert.deepEqual(to, [
    "alice@example.test",
    "bob@example.test",
    "bob@example.test",
  ]);
  // Live mode refuses unless the administrator enabled email.
  await db.query(
    `INSERT INTO app.notification_outbox (to_address, subject, body_text, kind, dedupe_key) VALUES ('x@example.test', 's', 'b', 'instant', 'live-test')`,
  );
  assert.equal(
    (await deliverOutbox(db, mailer, { emailEnabled: false, live: true }))
      .suppressed,
    1,
  );
});

test("property details are validated and only the owner can change them", async (t) => {
  if (!db) return t.skip("no database");
  const [p] = await myProperties(db, bob);
  const details = {
    purchasePrice: 52_900_000,
    purchaseDate: "2019-05-03",
    ownershipPct: 50,
    notes: "Þak skoðað 2025.",
  };
  await assert.rejects(
    updatePropertyDetails(db, alice, p.user_property_id, details),
    /fannst ekki/,
  );
  await updatePropertyDetails(db, bob, p.user_property_id, details);
  const [after] = await myProperties(db, bob);
  assert.equal(after.purchase_price, 52_900_000);
  assert.equal(after.purchase_date, "2019-05-03");
  assert.equal(after.ownership_pct, 50);
  assert.equal(after.notes, "Þak skoðað 2025.");
  for (const bad of [
    { purchasePrice: -1 },
    { purchaseDate: "2999-01-01" },
    { purchaseDate: "2020-13-45" },
    { ownershipPct: 0 },
    { ownershipPct: 120 },
    { notes: "x".repeat(5001) },
  ])
    await assert.rejects(
      updatePropertyDetails(db, bob, p.user_property_id, {
        ...details,
        ...bad,
      }),
    );
  // Clearing is allowed.
  await updatePropertyDetails(db, bob, p.user_property_id, {
    purchasePrice: null,
    purchaseDate: null,
    ownershipPct: null,
    notes: null,
  });
  assert.equal((await myProperties(db, bob))[0].purchase_price, null);
});
