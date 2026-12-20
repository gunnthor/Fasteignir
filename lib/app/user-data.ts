// Private user data (Mínar eignir, Vöktun). Every function takes the user id
// from the verified session and filters by it; ids from requests are only
// ever used together with that user id, so one user cannot read or change
// another's rows by guessing identifiers.
import type pg from "pg";

export type Relation = "owner" | "buying" | "following" | "comparing";
export const RELATION_LABEL: Record<Relation, string> = {
  owner: "Mín eign",
  buying: "Er að skoða kaup",
  following: "Fylgist með",
  comparing: "Til samanburðar",
};
export type WatchType =
  "property" | "address" | "street" | "area" | "listing" | "search";

export type MyProperty = {
  user_property_id: number;
  fastnum: string | null;
  heinum: string | null;
  relation: Relation;
  label: string | null;
  address: string | null;
  postcode: string | null;
  property_type: string | null;
  area_m2: number | null;
  built_year: number | null;
  last_sale_date: string | null;
  last_sale_price: number | null;
  assessment: number | null;
  listing_status: string | null;
  listing_price: number | null;
  listing_url: string | null;
};

export async function myProperties(db: pg.Pool, userId: number) {
  const r = await db.query<MyProperty>(
    `SELECT up.user_property_id, up.fastnum, up.heinum, up.relation, up.label,
       coalesce(u.address_text, a.street || ' ' || a.house_number || coalesce(a.house_letter, '')) AS address,
       coalesce(a.postcode, a2.postcode) AS postcode, u.property_type, u.area_m2, u.built_year,
       s.contract_date AS last_sale_date, s.price_isk AS last_sale_price,
       (SELECT value_isk FROM core.property_assessments pa WHERE pa.fastnum = up.fastnum AND pa.kind = 'fasteignamat' AND pa.ended_batch_id IS NULL LIMIT 1) AS assessment,
       l.status AS listing_status, l.current_price AS listing_price, l.url AS listing_url
     FROM app.user_properties up
     LEFT JOIN core.property_units u ON u.fastnum = up.fastnum
     LEFT JOIN core.addresses a ON a.heinum = coalesce(up.heinum, u.heinum)
     LEFT JOIN core.addresses a2 ON a2.heinum = u.heinum
     LEFT JOIN LATERAL (
       SELECT t.contract_date, t.price_isk FROM core.transaction_properties tp JOIN core.transactions t USING (faerslunumer)
       WHERE tp.fastnum = up.fastnum AND t.removed_batch_id IS NULL ORDER BY t.contract_date DESC LIMIT 1) s ON true
     LEFT JOIN LATERAL (
       SELECT status, current_price, url FROM core.listings x WHERE x.fastnum = up.fastnum AND NOT x.fixture
       ORDER BY x.last_seen_at DESC LIMIT 1) l ON true
     WHERE up.user_id = $1
     ORDER BY up.relation, up.created_at`,
    [userId],
  );
  return r.rows;
}

export async function addProperty(
  db: pg.Pool,
  userId: number,
  fastnum: string,
  relation: Relation,
  label: string | null,
) {
  if (!/^\d{7}$/u.test(fastnum)) throw Error("Fastanúmer er sjö tölustafir.");
  const unit = await db.query<{ heinum: string | null }>(
    "SELECT heinum FROM core.property_units WHERE fastnum = $1",
    [fastnum],
  );
  if (!unit.rowCount) throw Error("Fastanúmerið fannst ekki í kaupskrá.");
  const count = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM app.user_properties WHERE user_id = $1",
    [userId],
  );
  if (count.rows[0].n >= 200) throw Error("Hámark 200 eignir á aðgang.");
  await db.query(
    `INSERT INTO app.user_properties (user_id, fastnum, relation, label) VALUES ($1, $2, $3, $4)
     ON CONFLICT (user_id, fastnum, heinum) DO UPDATE SET relation = excluded.relation, label = coalesce(excluded.label, app.user_properties.label), updated_at = now()`,
    [userId, fastnum, relation, label?.slice(0, 80) || null],
  );
}

export async function removeProperty(
  db: pg.Pool,
  userId: number,
  userPropertyId: number,
) {
  await db.query(
    "DELETE FROM app.user_properties WHERE user_property_id = $1 AND user_id = $2",
    [userPropertyId, userId],
  );
}

export async function isFollowing(
  db: pg.Pool,
  userId: number,
  fastnum: string,
) {
  const r = await db.query(
    "SELECT 1 FROM app.user_properties WHERE user_id = $1 AND fastnum = $2",
    [userId, fastnum],
  );
  return Boolean(r.rowCount);
}

export type Watch = {
  watch_id: number;
  target_type: WatchType;
  target_key: string;
  label: string | null;
  frequency: string;
  events: string[];
  active: boolean;
};

export async function watches(db: pg.Pool, userId: number) {
  return (
    await db.query<Watch>(
      "SELECT watch_id, target_type, target_key, label, frequency, events, active FROM app.watchlist_items WHERE user_id = $1 ORDER BY created_at",
      [userId],
    )
  ).rows;
}

export async function addWatch(
  db: pg.Pool,
  userId: number,
  type: WatchType,
  key: string,
  label: string | null,
  frequency: "instant" | "daily" | "weekly",
) {
  const valid =
    (type === "property" && /^\d{7}$/u.test(key)) ||
    (type === "address" && /^\d{1,10}$/u.test(key)) ||
    (type === "area" && /^\d{3}$/u.test(key)) ||
    (type === "street" && /^[\p{L} .'-]{2,60}\|\d{3}$/u.test(key)) ||
    (type === "listing" && /^\d{1,12}$/u.test(key));
  if (!valid) throw Error("Ógilt vöktunarviðfang.");
  const count = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM app.watchlist_items WHERE user_id = $1",
    [userId],
  );
  if (count.rows[0].n >= 100) throw Error("Hámark 100 vaktanir á aðgang.");
  await db.query(
    `INSERT INTO app.watchlist_items (user_id, target_type, target_key, label, frequency) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, target_type, target_key) DO UPDATE SET active = true, frequency = excluded.frequency, label = coalesce(excluded.label, app.watchlist_items.label)`,
    [userId, type, key, label?.slice(0, 80) || null, frequency],
  );
}

export async function removeWatch(
  db: pg.Pool,
  userId: number,
  watchId: number,
) {
  await db.query(
    "DELETE FROM app.watchlist_items WHERE watch_id = $1 AND user_id = $2",
    [watchId, userId],
  );
}

export async function notifications(db: pg.Pool, userId: number, limit = 50) {
  return (
    await db.query<{
      notification_id: number;
      title: string;
      body: string;
      url: string | null;
      event_at: string;
      read_at: string | null;
    }>(
      "SELECT notification_id, title, body, url, event_at, read_at FROM app.notifications WHERE user_id = $1 ORDER BY event_at DESC LIMIT $2",
      [userId, limit],
    )
  ).rows;
}

export async function markRead(db: pg.Pool, userId: number) {
  await db.query(
    "UPDATE app.notifications SET read_at = now() WHERE user_id = $1 AND read_at IS NULL",
    [userId],
  );
}
