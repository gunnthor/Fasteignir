// Property comparison (§16) from the database: register facts, last sale,
// assessment and advertisement facts for up to five properties, and the
// user's saved comparisons (0016). Saved comparisons are private: every query
// filters by the session's user id.
import type pg from "pg";
import type { Queryable } from "../db/pool";
import {
  MAX_COMPARE,
  parseCostInputs,
  type CostInputs,
} from "../property-compare";

export type CompareUnit = {
  fastnum: string;
  address: string | null;
  postcode: string | null;
  property_type: string | null;
  area_m2: number | null;
  rooms: number | null;
  built_year: number | null;
  last_sale_date: string | null;
  last_sale_price: number | null;
  // The last contract covered several properties: its price is not this
  // property's alone.
  last_sale_bundle: boolean;
  assessment: number | null;
  assessment_planned: number | null;
  // Latest matched advertisement (asking prices only).
  listing_status: string | null;
  listing_url: string | null;
  asking_price: number | null;
  original_price: number | null;
  asking_ppm: number | null;
  bedrooms: number | null;
  days_on_market: number | null;
  days_known: boolean | null;
  reductions: number | null;
  reduced_by: number | null;
};

export async function compareUnits(
  db: Queryable,
  fastnums: string[],
): Promise<CompareUnit[]> {
  if (!fastnums.length) return [];
  const r = await db.query<CompareUnit>(
    `SELECT u.fastnum,
       coalesce(u.address_text, a.street || ' ' || a.house_number || coalesce(a.house_letter, '')) AS address,
       coalesce(a.postcode, u.postcode) AS postcode, u.property_type, u.area_m2::float8 AS area_m2, u.rooms,
       coalesce(u.built_year, b.built_year) AS built_year,
       s.contract_date::text AS last_sale_date, s.price_isk::float8 AS last_sale_price,
       coalesce(s.property_count > 1, false) AS last_sale_bundle,
       (SELECT value_isk::float8 FROM core.property_assessments pa
         WHERE pa.fastnum = u.fastnum AND pa.kind = 'fasteignamat' AND pa.ended_batch_id IS NULL LIMIT 1) AS assessment,
       (SELECT value_isk::float8 FROM core.property_assessments pa
         WHERE pa.fastnum = u.fastnum AND pa.kind = 'fasteignamat_fyrirhugad' AND pa.ended_batch_id IS NULL LIMIT 1) AS assessment_planned,
       l.status AS listing_status, l.url AS listing_url,
       CASE WHEN l.status IN ('active', 'reserved') THEN l.current_price::float8 END AS asking_price,
       CASE WHEN l.status IN ('active', 'reserved') THEN l.original_price::float8 END AS original_price,
       CASE WHEN l.status IN ('active', 'reserved') THEN l.price_per_m2::float8 END AS asking_ppm,
       l.bedrooms,
       CASE WHEN l.status IN ('active', 'reserved') THEN l.days_on_market END AS days_on_market,
       CASE WHEN l.status IN ('active', 'reserved') THEN l.days_known END AS days_known,
       CASE WHEN l.status IN ('active', 'reserved') THEN l.reductions END AS reductions,
       CASE WHEN l.status IN ('active', 'reserved') THEN l.reduced_by::float8 END AS reduced_by
     FROM core.property_units u
     LEFT JOIN core.addresses a ON a.heinum = u.heinum
     LEFT JOIN core.buildings b ON b.building_id = u.building_id
     LEFT JOIN LATERAL (
       SELECT t.contract_date, t.price_isk, t.property_count
       FROM core.transaction_properties tp JOIN core.transactions t USING (faerslunumer)
       WHERE tp.fastnum = u.fastnum AND t.removed_batch_id IS NULL
       ORDER BY t.contract_date DESC LIMIT 1) s ON true
     LEFT JOIN LATERAL (
       SELECT f.* FROM analytics.listing_facts f WHERE f.fastnum = u.fastnum
       ORDER BY (f.status IN ('active', 'reserved')) DESC, f.last_seen_at DESC LIMIT 1) l ON true
     WHERE u.fastnum = ANY($1::text[])`,
    [fastnums],
  );
  // Keep the order the user chose.
  return fastnums
    .map((f) => r.rows.find((x) => x.fastnum === f))
    .filter((x): x is CompareUnit => Boolean(x));
}

// --- Saved comparisons -----------------------------------------------------

const MAX_PER_USER = 50;

export type SavedComparison = {
  comparison_id: number;
  name: string;
  fastnums: string[];
  inputs: CostInputs;
  updated_at: string;
};

export async function listComparisons(db: Queryable, userId: number) {
  const r = await db.query<SavedComparison>(
    `SELECT comparison_id, name, fastnums, inputs, updated_at FROM app.property_comparisons
     WHERE user_id = $1 ORDER BY updated_at DESC`,
    [userId],
  );
  return r.rows;
}

export async function getComparison(
  db: Queryable,
  userId: number,
  id: number,
): Promise<SavedComparison | null> {
  if (!Number.isSafeInteger(id) || id <= 0) return null;
  const r = await db.query<SavedComparison>(
    `SELECT comparison_id, name, fastnums, inputs, updated_at FROM app.property_comparisons
     WHERE comparison_id = $1 AND user_id = $2`,
    [id, userId],
  );
  const row = r.rows[0];
  if (!row) return null;
  // Inputs were validated on save; parse again to drop unknown fields.
  let inputs: CostInputs = {};
  try {
    inputs = parseCostInputs(row.inputs, row.fastnums);
  } catch {
    inputs = {};
  }
  return { ...row, inputs };
}

// Creates a comparison, or updates one of the user's own when id is given.
// Returns the id. Throws Icelandic messages.
export async function saveComparison(
  db: pg.Pool,
  userId: number,
  c: { id: number | null; name: string; fastnums: string[]; inputs: unknown },
) {
  const name = c.name.trim().replace(/\s+/gu, " ");
  if (!name) throw Error("Gefðu samanburðinum nafn.");
  if (name.length > 80) throw Error("Nafnið má vera mest 80 stafir.");
  if (!c.fastnums.length || c.fastnums.length > MAX_COMPARE)
    throw Error(`Veldu 1–${MAX_COMPARE} eignir.`);
  if (c.fastnums.some((f) => !/^\d{7}$/u.test(f)))
    throw Error("Ógilt fastanúmer.");
  const inputs = parseCostInputs(c.inputs, c.fastnums);
  const known = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM core.property_units WHERE fastnum = ANY($1::text[])",
    [c.fastnums],
  );
  if (known.rows[0].n !== new Set(c.fastnums).size)
    throw Error("Eitt fastanúmeranna fannst ekki í kaupskrá.");
  try {
    if (c.id) {
      const r = await db.query<{ comparison_id: number }>(
        `UPDATE app.property_comparisons SET name = $3, fastnums = $4, inputs = $5, updated_at = now()
         WHERE comparison_id = $1 AND user_id = $2 RETURNING comparison_id`,
        [c.id, userId, name, c.fastnums, JSON.stringify(inputs)],
      );
      if (!r.rowCount) throw Error("Samanburðurinn fannst ekki.");
      return r.rows[0].comparison_id;
    }
    const count = await db.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM app.property_comparisons WHERE user_id = $1",
      [userId],
    );
    if (count.rows[0].n >= MAX_PER_USER)
      throw Error(`Hámark ${MAX_PER_USER} vistaðir samanburðir á aðgang.`);
    const r = await db.query<{ comparison_id: number }>(
      `INSERT INTO app.property_comparisons (user_id, name, fastnums, inputs)
       VALUES ($1, $2, $3, $4) RETURNING comparison_id`,
      [userId, name, c.fastnums, JSON.stringify(inputs)],
    );
    return r.rows[0].comparison_id;
  } catch (e) {
    if ((e as { code?: string }).code === "23505")
      throw Error("Þú átt þegar samanburð með þessu nafni.");
    throw e;
  }
}

export async function deleteComparison(
  db: Queryable,
  userId: number,
  id: number,
) {
  await db.query(
    "DELETE FROM app.property_comparisons WHERE comparison_id = $1 AND user_id = $2",
    [id, userId],
  );
}
