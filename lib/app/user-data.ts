// Private user data (Mínar eignir, Vöktun). Every function takes the user id
// from the verified session and filters by it; ids from requests are only
// ever used together with that user id, so one user cannot read or change
// another's rows by guessing identifiers.
import type pg from "pg";
import { parseSavedSearch } from "../listing-search";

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
  rooms: number | null;
  built_year: number | null;
  last_sale_date: string | null;
  last_sale_price: number | null;
  assessment: number | null;
  listing_status: string | null;
  listing_price: number | null;
  listing_url: string | null;
  purchase_price: number | null;
  purchase_date: string | null;
  ownership_pct: number | null;
  notes: string | null;
  // Personal corrections of register facts (0015, lib/app/records.ts).
  corrections: import("./records").Corrections;
  // Own exclusions and scenario assumptions (0023, D40); validated on read.
  valuation_inputs: unknown;
  // Latest and first available comparable-sales estimate (0013).
  estimate: number | null;
  estimate_on: string | null;
  first_estimate: number | null;
  first_estimate_on: string | null;
};

export async function myProperties(db: pg.Pool, userId: number) {
  const r = await db.query<MyProperty>(
    `SELECT up.user_property_id, up.fastnum, up.heinum, up.relation, up.label,
       coalesce(u.address_text, a.street || ' ' || a.house_number || coalesce(a.house_letter, '')) AS address,
       coalesce(a.postcode, a2.postcode) AS postcode, u.property_type, u.area_m2, u.rooms, u.built_year,
       s.contract_date AS last_sale_date, s.price_isk AS last_sale_price,
       (SELECT value_isk FROM core.property_assessments pa WHERE pa.fastnum = up.fastnum AND pa.kind = 'fasteignamat' AND pa.ended_batch_id IS NULL LIMIT 1) AS assessment,
       l.status AS listing_status, l.current_price AS listing_price, l.url AS listing_url,
       up.purchase_price::float8 AS purchase_price, up.purchase_date::text, up.ownership_pct::float8 AS ownership_pct, up.notes, up.corrections, up.valuation_inputs,
       v.central::float8 AS estimate, v.valued_on::text AS estimate_on,
       v0.central::float8 AS first_estimate, v0.valued_on::text AS first_estimate_on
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
     LEFT JOIN LATERAL (
       SELECT CASE WHEN available THEN central END AS central, valued_on FROM analytics.property_valuations p
       WHERE p.fastnum = up.fastnum ORDER BY valued_on DESC, model DESC LIMIT 1) v ON true
     LEFT JOIN LATERAL (
       SELECT central, valued_on FROM analytics.property_valuations p
       WHERE p.fastnum = up.fastnum AND available ORDER BY valued_on, model DESC LIMIT 1) v0 ON true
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

export type PropertyDetails = {
  purchasePrice: number | null; // kr.
  purchaseDate: string | null; // YYYY-MM-DD
  ownershipPct: number | null; // (0, 100]
  notes: string | null;
};

// Validates and stores the private details of one of the user's properties.
export async function updatePropertyDetails(
  db: pg.Pool,
  userId: number,
  userPropertyId: number,
  d: PropertyDetails,
) {
  if (
    d.purchasePrice !== null &&
    !(
      Number.isSafeInteger(d.purchasePrice) &&
      d.purchasePrice > 0 &&
      d.purchasePrice < 1e11
    )
  )
    throw Error("Kaupverð verður að vera jákvæð tala í krónum.");
  if (d.purchaseDate !== null) {
    const t = Date.parse(d.purchaseDate);
    if (
      !/^\d{4}-\d{2}-\d{2}$/u.test(d.purchaseDate) ||
      Number.isNaN(t) ||
      t > Date.now() ||
      t < Date.parse("1900-01-01")
    )
      throw Error("Ógild kaupdagsetning.");
  }
  if (d.ownershipPct !== null && !(d.ownershipPct > 0 && d.ownershipPct <= 100))
    throw Error("Eignarhlutur er á bilinu 0–100 %.");
  if (d.notes !== null && d.notes.length > 5000)
    throw Error("Athugasemdir mega vera í mesta lagi 5000 stafir.");
  const r = await db.query(
    `UPDATE app.user_properties SET purchase_price = $3, purchase_date = $4, ownership_pct = $5, notes = $6, updated_at = now()
     WHERE user_property_id = $1 AND user_id = $2`,
    [
      userPropertyId,
      userId,
      d.purchasePrice,
      d.purchaseDate,
      d.ownershipPct === null ? null : Math.round(d.ownershipPct * 100) / 100,
      d.notes || null,
    ],
  );
  if (!r.rowCount) throw Error("Eignin fannst ekki á þínum lista.");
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

// Events a watch can notify about (app.watchlist_items.events).
export const WATCH_EVENTS = [
  "listed",
  "price_changed",
  "removed",
  "relisted",
  "sold_reported",
  "sold_confirmed",
  "registered_sale",
  "valuation_changed", // property watches only (0015)
  "renovation_found", // property and staðfang watches (0017)
];
const DEFAULT_EVENTS = WATCH_EVENTS.filter(
  (e) => e !== "valuation_changed" && e !== "renovation_found",
);
const ADDRESS_EVENTS = WATCH_EVENTS.filter((e) => e !== "valuation_changed");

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
  // 'web': notifications on the website only, never email (0022, D39).
  frequency: "instant" | "daily" | "weekly" | "web",
  events?: string[],
) {
  if (events && !events.every((e) => WATCH_EVENTS.includes(e)))
    throw Error("Óþekkt tegund tilkynningar.");
  if (events && !events.length) throw Error("Veldu minnst eina breytingu.");
  if (!["instant", "daily", "weekly", "web"].includes(frequency))
    throw Error("Ógild tíðni tilkynninga.");
  const valid =
    (type === "property" && /^\d{7}$/u.test(key)) ||
    (type === "address" && /^\d{1,10}$/u.test(key)) ||
    (type === "area" && /^\d{3}$/u.test(key)) ||
    (type === "street" && /^[\p{L} .'-]{2,60}\|\d{3}$/u.test(key)) ||
    (type === "listing" && /^\d{1,12}$/u.test(key)) ||
    (type === "search" && parseSavedSearch(key) !== null);
  if (!valid) throw Error("Ógilt vöktunarviðfang.");
  const count = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM app.watchlist_items WHERE user_id = $1",
    [userId],
  );
  if (count.rows[0].n >= 100) throw Error("Hámark 100 vaktanir á aðgang.");
  await db.query(
    `INSERT INTO app.watchlist_items (user_id, target_type, target_key, label, frequency, events)
     VALUES ($1, $2, $3, $4, $5, coalesce($6::text[], $7::text[]))
     ON CONFLICT (user_id, target_type, target_key) DO UPDATE SET active = true, frequency = excluded.frequency,
       label = coalesce(excluded.label, app.watchlist_items.label), events = CASE WHEN $6::text[] IS NULL THEN app.watchlist_items.events ELSE excluded.events END`,
    [
      userId,
      type,
      key,
      label?.slice(0, 80) || null,
      frequency,
      events ?? null,
      type === "property"
        ? WATCH_EVENTS
        : type === "address"
          ? ADDRESS_EVENTS
          : DEFAULT_EVENTS,
    ],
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
