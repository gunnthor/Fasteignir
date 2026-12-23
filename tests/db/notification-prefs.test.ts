// Notification preferences and unsubscribe handling (§9, §25; D39, 0022):
// website-only watches, the account-wide email switch, the unsubscribe link
// and List-Unsubscribe header in every email, and isolation between users.
// Synthetic users and data only; no email is sent (memory mailer).
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import {
  emailPreference,
  maskEmail,
  setEmailNotifications,
  unsubscribe,
  unsubscribeTarget,
  updateWatch,
} from "../../lib/app/notification-prefs";
import { addWatch, watches } from "../../lib/app/user-data";
import { memoryMailer } from "../../lib/mailer";
import {
  deliverOutbox,
  generateNotifications,
  queueDigests,
} from "../../lib/notify/jobs";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
let ann = 0,
  ben = 0,
  cat = 0;
let listingId = 0;
let lastEvent = 0;

const token = async (userId: number) =>
  (
    await db!.query<{ t: string }>(
      "SELECT unsubscribe_token AS t FROM app.users WHERE user_id = $1",
      [userId],
    )
  ).rows[0].t;

async function event(kind: string, at: string, detail: object | null = null) {
  const r = await db!.query<{ event_id: number }>(
    `INSERT INTO core.listing_status_history (listing_id, at, event, status, detail)
     VALUES ($1, $2, $3, 'active', $4) RETURNING event_id`,
    [listingId, at, kind, detail],
  );
  return Number(r.rows[0].event_id);
}

async function generate() {
  const c = await db!.connect();
  try {
    const r = await generateNotifications(c, {
      eventId: lastEvent,
      batchId: 1e9,
    });
    lastEvent = r.eventId;
    return r;
  } finally {
    c.release();
  }
}

const outbox = async () =>
  (
    await db!.query<{ user_id: number; kind: string; body_text: string }>(
      "SELECT user_id, kind, body_text FROM app.notification_outbox ORDER BY outbox_id",
    )
  ).rows;

before(async () => {
  db = await freshDatabase([]);
  if (!db) return;
  const u = await db.query<{ user_id: number }>(
    "INSERT INTO app.users (email) VALUES ('ann@example.test'), ('ben@example.test'), ('cat@example.test') RETURNING user_id",
  );
  [ann, ben, cat] = u.rows.map((r) => r.user_id);
  await db.query("INSERT INTO core.land_parcels (landnr) VALUES ('800001')");
  await db.query(`INSERT INTO core.addresses (heinum, landnr, street, house_number, postcode, normalized_key, location_status)
    VALUES ('9000005', '800001', 'Prófunargata', '5', '108', 'prófunargata 5', 'single')`);
  await db.query(`INSERT INTO core.property_units (fastnum, heinum, fepilog, property_type, area_m2, address_text)
    VALUES ('9100001', '9000005', '010101', 'apartment', 82.4, 'Prófunargata 5')`);
  const l = await db.query<{ listing_id: number }>(
    `INSERT INTO core.listings (source_code, provider_listing_id, status, first_seen_at, last_seen_at, current_price, original_price,
       address_text, street, house_number, postcode, property_type, fastnum, heinum, match_status, property_key, payload_hash)
     VALUES ('listings_manual', 'P1', 'active', '2026-12-01', '2026-12-10', 62900000, 64900000, 'Prófunargata 5, 108 Reykjavík',
       'Prófunargata', '5', '108', 'apartment', '9100001', '9000005', 'auto_accepted', 'fn:9100001', 'h') RETURNING listing_id`,
  );
  listingId = l.rows[0].listing_id;
});
after(async () => {
  await db?.end();
});

test("every account gets its own unsubscribe token; email is on by default", async (t) => {
  if (!db) return t.skip("no database");
  const tokens = await Promise.all([ann, ben, cat].map(token));
  assert.equal(new Set(tokens).size, 3);
  for (const x of tokens) assert.match(x, /^[0-9a-f]{64}$/u);
  const p = await emailPreference(db, ann);
  assert.equal(p?.emailNotifications, true);
  assert.equal(p?.changedBy, null);
  assert.equal(maskEmail("ann@example.test"), "a••@example.test");
});

test("a website-only watch notifies on the site but queues no email", async (t) => {
  if (!db) return t.skip("no database");
  await addWatch(db, ann, "property", "9100001", null, "web");
  await addWatch(db, ben, "property", "9100001", null, "instant");
  await db.query("UPDATE app.watchlist_items SET created_at = '2026-01-01'");
  await event("listed", "2026-12-01");
  const r = await generate();
  assert.equal(r.inserted, 2);
  assert.equal(r.instant, 1);
  const mails = await outbox();
  assert.deepEqual(
    mails.map((m) => m.user_id),
    [ben],
  );
  // The instant mail ends with the settings and a watch-specific link.
  const [benWatch] = await watches(db, ben);
  assert.match(
    mails[0].body_text,
    /Stillingar tilkynninga: .*\/minar-eignir#voktun/u,
  );
  assert.ok(
    mails[0].body_text.includes(
      `/tilkynningar/afskra/${await token(ben)}?vakt=${benWatch.watch_id}`,
    ),
  );
  // Ann's website-only watch is in no digest either.
  const c = await db.connect();
  try {
    assert.equal(await queueDigests(c, "daily", "2026-12-02"), 0);
  } finally {
    c.release();
  }
});

test("delivered mail carries the one-click List-Unsubscribe header", async (t) => {
  if (!db) return t.skip("no database");
  const mailer = memoryMailer();
  const r = await deliverOutbox(db, mailer, {
    emailEnabled: false,
    live: false,
  });
  assert.equal(r.sent, 1);
  const headers = mailer.outbox[0].headers ?? {};
  assert.match(
    headers["List-Unsubscribe"] ?? "",
    new RegExp(
      `^<https?://.+/api/tilkynningar/afskra\\?t=${await token(ben)}>$`,
      "u",
    ),
  );
  assert.equal(headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
});

test("turning email off stops instant mails and digests and suppresses queued ones", async (t) => {
  if (!db) return t.skip("no database");
  await addWatch(db, cat, "area", "108", "Hverfið", "daily");
  await db.query(
    "UPDATE app.watchlist_items SET created_at = '2026-01-01' WHERE user_id = $1",
    [cat],
  );
  await event("price_reduced", "2026-12-05", { from: 64900000, to: 62900000 });
  // Ben's instant mail is queued, then Ben turns email off before delivery.
  await generate();
  assert.equal((await outbox()).filter((m) => m.user_id === ben).length, 2);
  await setEmailNotifications(db, ben, false, "account");
  const mailer = memoryMailer();
  const r = await deliverOutbox(db, mailer, {
    emailEnabled: false,
    live: false,
  });
  assert.deepEqual(r, { sent: 0, failed: 0, suppressed: 1 });
  const suppressed = await db.query<{ last_error: string }>(
    "SELECT last_error FROM app.notification_outbox WHERE status = 'suppressed'",
  );
  assert.equal(suppressed.rows[0].last_error, "Notandi afþakkaði tölvupóst");
  // Later events: notifications still appear on the site, no new mail.
  await event("price_reduced", "2026-12-06", { from: 62900000, to: 61900000 });
  const before = (await outbox()).length;
  const g = await generate();
  assert.equal(g.inserted, 3); // ann (web), ben (instant, off), cat (daily)
  assert.equal((await outbox()).length, before);
  // Cat's daily digest is queued with the account-wide link; then Cat turns
  // email off and the next day's digest is not.
  const c = await db.connect();
  try {
    assert.equal(await queueDigests(c, "daily", "2026-12-06"), 1);
    const digest = (await outbox()).at(-1)!;
    assert.equal(digest.user_id, cat);
    assert.ok(
      digest.body_text.endsWith(`/tilkynningar/afskra/${await token(cat)}`),
    );
    await setEmailNotifications(db, cat, false, "account");
    await event("price_reduced", "2026-12-07", {
      from: 61900000,
      to: 60900000,
    });
    await generate();
    assert.equal(await queueDigests(c, "daily", "2026-12-07"), 0);
    // Turning it on again starts from now: the piled-up items stay on the
    // website instead of arriving in one large digest.
    await setEmailNotifications(db, cat, true, "account");
    assert.equal(await queueDigests(c, "daily", "2026-12-08"), 0);
  } finally {
    c.release();
  }
});

test("watch settings: frequency and events, validated and private to the user", async (t) => {
  if (!db) return t.skip("no database");
  const [w] = await watches(db, cat);
  await updateWatch(db, cat, w.watch_id, {
    frequency: "weekly",
    events: ["listed", "price_changed"],
  });
  let [x] = await watches(db, cat);
  assert.equal(x.frequency, "weekly");
  assert.deepEqual(x.events, ["listed", "price_changed"]);
  // Area watches cannot ask for valuation changes; empty lists are refused.
  await assert.rejects(
    updateWatch(db, cat, w.watch_id, {
      frequency: "daily",
      events: ["valuation_changed"],
    }),
    /Óþekkt/u,
  );
  await assert.rejects(
    updateWatch(db, cat, w.watch_id, { frequency: "daily", events: [] }),
    /minnst eina/u,
  );
  await assert.rejects(
    updateWatch(db, cat, w.watch_id, { frequency: "hourly" as never }),
    /Ógild tíðni/u,
  );
  // Another user's watch id: not found, nothing changes.
  await assert.rejects(
    updateWatch(db, ann, w.watch_id, { frequency: "instant" }),
    /fannst ekki/u,
  );
  [x] = await watches(db, cat);
  assert.equal(x.frequency, "weekly");
});

test("unsubscribe link: one watch or the whole account, never another user's", async (t) => {
  if (!db) return t.skip("no database");
  await setEmailNotifications(db, ben, true, "account");
  const [benWatch] = await watches(db, ben);
  const [annWatch] = await watches(db, ann);
  const benToken = await token(ben);
  assert.equal(await unsubscribeTarget(db, "0".repeat(64), null), null);
  assert.equal(await unsubscribeTarget(db, "not-a-token", null), null);
  // Ben's token with Ann's watch id: the watch is not offered or changed.
  const foreign = await unsubscribeTarget(db, benToken, annWatch.watch_id);
  assert.equal(foreign?.watch, null);
  assert.equal(foreign?.maskedEmail, "b••@example.test");
  assert.equal(
    await unsubscribe(db, benToken, { watchId: annWatch.watch_id }),
    null,
  );
  assert.equal((await watches(db, ann))[0].frequency, "web");
  // One watch: it turns website-only; email stays on for the account.
  const one = await unsubscribe(db, benToken, { watchId: benWatch.watch_id });
  assert.equal(one?.watch?.frequency, "web");
  assert.equal((await watches(db, ben))[0].frequency, "web");
  assert.equal((await emailPreference(db, ben))?.emailNotifications, true);
  // The whole account.
  const all = await unsubscribe(db, benToken, "all");
  assert.equal(all?.emailNotifications, false);
  const p = await emailPreference(db, ben);
  assert.equal(p?.emailNotifications, false);
  assert.equal(p?.changedBy, "link");
  // Disabled accounts' links stop working.
  await db.query(
    "UPDATE app.users SET status = 'disabled' WHERE user_id = $1",
    [ben],
  );
  assert.equal(await unsubscribeTarget(db, benToken, null), null);
});
