// Reykjavík's per-unit register from LUKR (D44, migration 0026): every space
// of every fasteign in Reykjavík, current at download, from the city's open
// ArcGIS layer "Mannvirkjaupplýsingar – herbergi" (docs/DATA_SOURCES.md
// §1.3; the city asks to be told what was taken and when,
// docs/LUKR_NOTIFICATION.md).
//
// Download: a count, then pages of 2 000 rows in OBJECTID order, spaced by the
// source's request interval (about 46 requests); the download must have as
// many rows as the count. Load: raw rows versioned (raw.lukr_units), one
// row per fastanúmer in core.register_units with its staðfang, the assessment
// year of its values, and the homes Kaupskrá does not have added to
// core.property_units (attributes_source 'register'). Advertisements stating
// one of the added fastanúmer are matched again.
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import type pg from "pg";
import { registerAssessmentYear } from "../../valuation/assessment-db";
import { insertUnnest } from "../bulk";
import { archiveFile, sha256 } from "../files";
import { politeFetch } from "../http";
import { matchListings } from "../listings/match";
import type { Job, JobContext } from "../runner";
import { postcodeScope } from "../scope";
import { applyVersioned } from "../versioned";
import { linkBuildings } from "./buildings";
import {
  aggregateUnits,
  LUKR_FIELDS,
  parseFeatures,
  rawRows,
  type LukrFeature,
  type RegisterUnit,
} from "./lukr-units-parse";

export const SOURCE = "lukr_units";
export const LUKR_UNITS_URL =
  "https://lukrgatt.reykjavik.is/server/rest/services/OpinGognTolfraedi/Mannvirkjaupplysingar_herbergi/FeatureServer/0/query";
const PAGE = 2000;
const MAX_PAGES = 150;
// The register's values belong to Kaupskrá's current assessment year when at
// least this share of the units both have agree exactly (99,7 % on
// 2026-12-25); to the year before when they agree with the values Kaupskrá
// replaced (the city updating later than HMS after 31 December).
export const SAME_YEAR_SHARE = 0.9;
const MIN_OVERLAP = 10;

export type LukrInput = {
  bytes: Buffer;
  features: LukrFeature[];
  url: string | null;
  retrievedAt: string;
  archivePath?: string | null;
};

async function sourceConfig(db: pg.Pool) {
  const r = await db.query<{
    min_request_interval_ms: number;
    config: Record<string, unknown>;
  }>(
    "SELECT min_request_interval_ms, config FROM ops.data_sources WHERE source_code = $1",
    [SOURCE],
  );
  if (!r.rowCount)
    throw Error(`Gagnalind ${SOURCE} er ekki skráð (ops.data_sources)`);
  return r.rows[0];
}

const arcgisJson = (body: Buffer) => {
  const json = JSON.parse(body.toString("utf8")) as {
    error?: { message?: string; code?: number };
  };
  if (json.error)
    throw Error(
      `LUKR svaraði með villu: ${json.error.message ?? json.error.code ?? "óþekkt"}`,
    );
  return json;
};

export async function downloadLukr(ctx: JobContext): Promise<LukrInput> {
  const cfg = await sourceConfig(ctx.db);
  const url =
    typeof cfg.config.url === "string" ? cfg.config.url : LUKR_UNITS_URL;
  const fetchOpts = {
    minIntervalMs: cfg.min_request_interval_ms,
    signal: ctx.signal,
    timeoutMs: 120_000,
    headers: { Accept: "application/json" },
  };
  const counted = arcgisJson(
    (
      await politeFetch(
        `${url}?${new URLSearchParams({ where: "1=1", returnCountOnly: "true", f: "json" })}`,
        fetchOpts,
      )
    ).body,
  ) as { count?: number };
  const expected = Number(counted.count);
  if (!Number.isInteger(expected) || expected <= 0)
    throw Error("LUKR: fjöldi lína kom ekki fram");
  const features: LukrFeature[] = [];
  for (let page = 0; ; page++) {
    if (page >= MAX_PAGES) throw Error("LUKR: of margar síður");
    ctx.throwIfAborted();
    const q = new URLSearchParams({
      where: "1=1",
      outFields: LUKR_FIELDS.join(","),
      returnGeometry: "true",
      outSR: "4326",
      orderByFields: "OBJECTID",
      resultOffset: String(page * PAGE),
      resultRecordCount: String(PAGE),
      f: "json",
    });
    const json = arcgisJson(
      (await politeFetch(`${url}?${q}`, fetchOpts)).body,
    ) as { exceededTransferLimit?: boolean };
    const list = parseFeatures(json);
    features.push(...list);
    if (!json.exceededTransferLimit || !list.length) break;
  }
  if (features.length !== expected)
    throw Error(
      `LUKR: ${features.length} línur sóttar en ${expected} eru í laginu; engu breytt.`,
    );
  const retrievedAt = new Date().toISOString();
  const bytes = Buffer.from(
    JSON.stringify({ count: expected, features }),
    "utf8",
  );
  const archivePath = ctx.dryRun
    ? null
    : await archiveFile(SOURCE, bytes, "json", retrievedAt).catch(async (e) => {
        await ctx.log("warn", "Ekki tókst að vista afrit af skrá", {
          error: (e as Error).message,
        });
        return null;
      });
  await ctx.log("info", "Lag sótt frá LUKR", {
    url,
    rows: features.length,
    bytes: bytes.length,
  });
  return { bytes, features, url, retrievedAt, archivePath };
}

export async function readLukrFile(file: string): Promise<LukrInput> {
  let bytes = await readFile(file);
  if (file.endsWith(".gz")) bytes = gunzipSync(bytes);
  return {
    bytes,
    features: parseFeatures(JSON.parse(bytes.toString("utf8"))),
    url: null,
    retrievedAt: new Date().toISOString(),
    archivePath: file,
  };
}

const REGISTER_COLUMNS = [
  { name: "fastnum", type: "text" },
  { name: "landnr", type: "text" },
  { name: "matshluti", type: "text" },
  { name: "floor_code", type: "text" },
  { name: "unit_code", type: "text" },
  { name: "fepilog", type: "text" },
  { name: "street", type: "text" },
  { name: "house_number", type: "text" },
  { name: "use_text", type: "text" },
  { name: "uses", type: "jsonb" },
  { name: "type_code", type: "text" },
  { name: "residential", type: "boolean" },
  { name: "home_spaces", type: "int" },
  { name: "property_type", type: "text" },
  { name: "area_m2", type: "numeric" },
  { name: "register_rooms", type: "int" },
  { name: "rooms", type: "int" },
  { name: "built_year", type: "int" },
  { name: "fasteignamat_isk", type: "bigint" },
  { name: "lodamat_isk", type: "bigint" },
  { name: "brunabotamat_isk", type: "bigint" },
  { name: "lon", type: "float8" },
  { name: "lat", type: "float8" },
  { name: "row_count", type: "int" },
];
const registerRow = (u: RegisterUnit) => [
  u.fastnum,
  u.landnr,
  u.matshluti,
  u.floorCode,
  u.unitCode,
  u.fepilog,
  u.street,
  u.houseNumber,
  u.useText,
  JSON.stringify(u.uses),
  u.typeCode,
  u.residential,
  u.homeSpaces,
  u.propertyType,
  u.areaM2,
  u.registerRooms,
  u.rooms,
  u.builtYear,
  u.fasteignamatIsk,
  u.lodamatIsk,
  u.brunabotamatIsk,
  u.lon,
  u.lat,
  u.rowCount,
];

// core.register_units from this load: upserted when changed, removed when the
// layer no longer has the fastanúmer.
async function applyRegister(
  client: pg.ClientBase,
  batchId: number,
  units: RegisterUnit[],
) {
  await client.query(
    `CREATE TEMP TABLE tmp_register (${REGISTER_COLUMNS.map((c) => `${c.name} ${c.type}`).join(", ")}) ON COMMIT DROP`,
  );
  await insertUnnest(
    client,
    "tmp_register",
    REGISTER_COLUMNS,
    units.map(registerRow),
  );
  await client.query("ANALYZE tmp_register");
  const removed = await client.query(
    `UPDATE core.register_units r SET removed_batch_id = $1, updated_at = now()
     WHERE r.removed_batch_id IS NULL AND NOT EXISTS (SELECT 1 FROM tmp_register t WHERE t.fastnum = r.fastnum)`,
    [batchId],
  );
  const upserted = await client.query<{ inserted: boolean }>(
    `INSERT INTO core.register_units AS r (fastnum, landnr, matshluti, floor_code, unit_code, fepilog, street,
       house_number, use_text, uses, type_code, residential, home_spaces, property_type, area_m2, register_rooms, rooms,
       built_year,
       fasteignamat_isk, lodamat_isk, brunabotamat_isk, geom, row_count, first_batch_id, updated_batch_id)
     SELECT t.fastnum, t.landnr, t.matshluti, t.floor_code, t.unit_code, t.fepilog, t.street, t.house_number,
       t.use_text, ARRAY(SELECT jsonb_array_elements_text(t.uses)), t.type_code, t.residential, t.home_spaces,
       t.property_type,
       t.area_m2, t.register_rooms, t.rooms, t.built_year, t.fasteignamat_isk, t.lodamat_isk, t.brunabotamat_isk,
       CASE WHEN t.lon IS NOT NULL AND t.lat IS NOT NULL THEN ST_SetSRID(ST_MakePoint(t.lon, t.lat), 4326) END,
       t.row_count, $1, $1
     FROM tmp_register t
     ON CONFLICT (fastnum) DO UPDATE SET landnr = excluded.landnr, matshluti = excluded.matshluti,
       floor_code = excluded.floor_code, unit_code = excluded.unit_code, fepilog = excluded.fepilog,
       street = excluded.street, house_number = excluded.house_number, use_text = excluded.use_text,
       uses = excluded.uses, type_code = excluded.type_code, residential = excluded.residential,
       home_spaces = excluded.home_spaces, property_type = excluded.property_type, area_m2 = excluded.area_m2, register_rooms = excluded.register_rooms,
       rooms = excluded.rooms, built_year = excluded.built_year, fasteignamat_isk = excluded.fasteignamat_isk,
       lodamat_isk = excluded.lodamat_isk, brunabotamat_isk = excluded.brunabotamat_isk, geom = excluded.geom,
       row_count = excluded.row_count, removed_batch_id = NULL, updated_batch_id = $1, updated_at = now()
     WHERE (r.landnr, r.matshluti, r.floor_code, r.unit_code, r.fepilog, r.street, r.house_number, r.use_text, r.uses,
            r.type_code, r.residential, r.home_spaces, r.property_type, r.area_m2, r.register_rooms, r.rooms, r.built_year,
            r.fasteignamat_isk, r.lodamat_isk, r.brunabotamat_isk, ST_AsEWKB(r.geom), r.row_count, r.removed_batch_id)
       IS DISTINCT FROM
           (excluded.landnr, excluded.matshluti, excluded.floor_code, excluded.unit_code, excluded.fepilog,
            excluded.street, excluded.house_number, excluded.use_text, excluded.uses, excluded.type_code,
            excluded.residential, excluded.home_spaces, excluded.property_type, excluded.area_m2, excluded.register_rooms, excluded.rooms,
            excluded.built_year, excluded.fasteignamat_isk, excluded.lodamat_isk, excluded.brunabotamat_isk,
            ST_AsEWKB(excluded.geom), excluded.row_count, NULL::bigint)
     RETURNING (xmax = 0) AS inserted`,
    [batchId],
  );
  return {
    inserted: upserted.rows.filter((r) => r.inserted).length,
    updated: upserted.rows.filter((r) => !r.inserted).length,
    removed: removed.rowCount ?? 0,
  };
}

// The staðfang of each unit, in order of trust: the parcel's address with the
// unit's street and number ("exact"), the staðfang most of the building's
// Kaupskrá units carry ("building"), the parcel's only address on the street
// ("street"), the parcel's only address ("parcel"), else the nearest address
// on the same street within about 130 m ("nearest"). Checked on the units
// Kaupskrá has: "exact" resolves 99,6 % of those with a number, and the rest
// leave about 700 of 19 000 homes to "nearest".
export async function resolveStadfong(client: pg.ClientBase) {
  await client.query(
    `CREATE TEMP TABLE tmp_heinum ON COMMIT DROP AS
     WITH r AS (
       SELECT fastnum, landnr, matshluti, lower(street) AS st, house_number AS hn
       FROM core.register_units WHERE removed_batch_id IS NULL
     ), a AS (
       SELECT heinum, landnr, lower(street) AS st, house_number::text || coalesce(upper(house_letter), '') AS hn
       FROM core.addresses WHERE removed_batch_id IS NULL AND landnr IS NOT NULL
     ), exact AS (
       SELECT r.fastnum, min(a.heinum) AS heinum FROM r JOIN a ON a.landnr = r.landnr AND a.st = r.st AND a.hn = r.hn
       GROUP BY 1 HAVING count(*) = 1
     ), building AS (
       SELECT r.fastnum, s.heinum FROM r JOIN (
         SELECT ru.landnr, ru.matshluti, mode() WITHIN GROUP (ORDER BY p.heinum) AS heinum
         FROM core.register_units ru JOIN core.property_units p USING (fastnum)
         WHERE p.attributes_source = 'kaupskra' AND p.heinum IS NOT NULL AND ru.removed_batch_id IS NULL
           AND ru.landnr IS NOT NULL AND ru.matshluti IS NOT NULL
         GROUP BY 1, 2) s ON s.landnr = r.landnr AND s.matshluti = r.matshluti
     ), street AS (
       SELECT r.fastnum, min(a.heinum) AS heinum FROM r JOIN a ON a.landnr = r.landnr AND a.st = r.st
       GROUP BY 1 HAVING count(*) = 1
     ), parcel AS (
       SELECT r.fastnum, min(a.heinum) AS heinum FROM r JOIN a ON a.landnr = r.landnr
       GROUP BY 1 HAVING count(*) = 1
     )
     SELECT r.fastnum, coalesce(e.heinum, b.heinum, s.heinum, p.heinum) AS heinum,
       CASE WHEN e.heinum IS NOT NULL THEN 'exact' WHEN b.heinum IS NOT NULL THEN 'building'
            WHEN s.heinum IS NOT NULL THEN 'street' WHEN p.heinum IS NOT NULL THEN 'parcel' END AS method
     FROM r LEFT JOIN exact e USING (fastnum) LEFT JOIN building b USING (fastnum)
       LEFT JOIN street s USING (fastnum) LEFT JOIN parcel p USING (fastnum)`,
  );
  await client.query(
    `UPDATE tmp_heinum t SET heinum = n.heinum, method = 'nearest'
     FROM core.register_units r
     CROSS JOIN LATERAL (
       SELECT a.heinum FROM core.addresses a
       WHERE a.removed_batch_id IS NULL AND a.geom IS NOT NULL
         -- Index-friendly box first (0,0012° ≈ 130 m north–south, 58 m east–west).
         AND a.geom && ST_Expand(r.geom, 0.0012) AND lower(a.street) = lower(r.street)
       ORDER BY a.geom <-> r.geom LIMIT 1) n
     WHERE t.heinum IS NULL AND r.fastnum = t.fastnum AND r.geom IS NOT NULL`,
  );
  const changed = await client.query(
    `UPDATE core.register_units r SET heinum = t.heinum, heinum_method = t.method, updated_at = now()
     FROM tmp_heinum t WHERE t.fastnum = r.fastnum AND (r.heinum, r.heinum_method) IS DISTINCT FROM (t.heinum, t.method)`,
  );
  const methods = await client.query<{ method: string | null; n: number }>(
    "SELECT method, count(*)::int AS n FROM tmp_heinum GROUP BY 1 ORDER BY 1",
  );
  return {
    changed: changed.rowCount ?? 0,
    byMethod: Object.fromEntries(
      methods.rows.map((m) => [m.method ?? "none", m.n]),
    ),
  };
}

// Which assessment year the loaded values are: Kaupskrá's current year when
// they agree with its current values for the units both have, the year
// before when they agree with the values it replaced, else unknown (null).
export async function stampAssessmentYear(
  client: pg.ClientBase,
  today: string,
) {
  const r = await client.query<{
    n: number;
    current: number;
    previous: number;
  }>(
    `SELECT count(*)::int AS n,
       count(*) FILTER (WHERE a.value_isk = r.fasteignamat_isk)::int AS current,
       count(*) FILTER (WHERE prev.value_isk = r.fasteignamat_isk)::int AS previous
     FROM core.register_units r
     JOIN core.property_units p ON p.fastnum = r.fastnum AND p.attributes_source = 'kaupskra'
     JOIN core.property_assessments a ON a.fastnum = r.fastnum AND a.kind = 'fasteignamat' AND a.ended_batch_id IS NULL
     LEFT JOIN LATERAL (
       SELECT x.value_isk FROM core.property_assessments x
       WHERE x.fastnum = r.fastnum AND x.kind = 'fasteignamat' AND x.ended_batch_id IS NOT NULL
       ORDER BY x.ended_batch_id DESC LIMIT 1) prev ON true
     WHERE r.removed_batch_id IS NULL AND r.fasteignamat_isk > 0`,
  );
  const { n, current, previous } = r.rows[0];
  let year: number | null = null;
  if (n >= MIN_OVERLAP) {
    const registerYear = await registerAssessmentYear(client, today);
    if (current >= n * SAME_YEAR_SHARE) year = registerYear;
    else if (previous >= n * SAME_YEAR_SHARE) year = registerYear - 1;
  }
  await client.query(
    `UPDATE core.register_units SET assessment_year = $1, updated_at = now()
     WHERE removed_batch_id IS NULL AND assessment_year IS DISTINCT FROM $1`,
    [year],
  );
  return {
    overlap: n,
    sameAsCurrent: n ? Math.round((current / n) * 1000) / 1000 : null,
    sameAsPrevious: n ? Math.round((previous / n) * 1000) / 1000 : null,
    year,
  };
}

// Homes the Kaupskrá register lacks, added to core.property_units (only in
// the postcode scope, with a staðfang). Rows added earlier are updated from
// the register; a unit with Kaupskrá attributes is never touched.
export async function addRegisterHomes(
  client: pg.ClientBase,
  batchId: number,
  retrievedAt: string,
) {
  const scope = postcodeScope();
  const candidates = await client.query<{ fastnum: string; postcode: string }>(
    `SELECT r.fastnum, a.postcode FROM core.register_units r JOIN core.addresses a ON a.heinum = r.heinum
     WHERE r.removed_batch_id IS NULL AND r.residential AND r.property_type <> 'other' AND r.home_spaces BETWEEN 1 AND 2
       AND NOT EXISTS (SELECT 1 FROM core.property_units p WHERE p.fastnum = r.fastnum AND p.attributes_source = 'kaupskra')`,
  );
  const wanted = candidates.rows
    .filter((c) => scope.has(c.postcode))
    .map((c) => c.fastnum);
  const r = await client.query<{ fastnum: string; inserted: boolean }>(
    `INSERT INTO core.property_units AS u (fastnum, heinum, fepilog, matshluti, floor_code, position_code, property_type,
       property_type_source, area_m2, rooms, built_year, address_text, postcode, municipality_code, attributes_source,
       attributes_date, first_batch_id, updated_batch_id)
     SELECT r.fastnum, r.heinum, r.fepilog, r.matshluti, r.floor_code,
       CASE WHEN r.fepilog ~ '^[0-9]{6}$' THEN substr(r.fepilog, 5, 2) END,
       r.property_type,
       CASE WHEN r.property_type = 'apartment' THEN 'Fjölbýli' WHEN r.type_code = '1' THEN 'Einbýli' ELSE 'Sérbýli' END,
       r.area_m2, r.rooms, r.built_year,
       trim(a.street || ' ' || coalesce(a.house_number::text, '') || coalesce(a.house_letter, '')),
       a.postcode, a.municipality_code, 'register', $2::date, $1, $1
     FROM core.register_units r JOIN core.addresses a ON a.heinum = r.heinum
     WHERE r.fastnum = ANY($3::text[])
     ON CONFLICT (fastnum) DO UPDATE SET heinum = excluded.heinum, fepilog = excluded.fepilog,
       matshluti = excluded.matshluti, floor_code = excluded.floor_code, position_code = excluded.position_code,
       property_type = excluded.property_type, property_type_source = excluded.property_type_source,
       area_m2 = excluded.area_m2, rooms = excluded.rooms, built_year = excluded.built_year,
       address_text = excluded.address_text, postcode = excluded.postcode, municipality_code = excluded.municipality_code,
       attributes_date = excluded.attributes_date, updated_batch_id = $1, updated_at = now()
     WHERE u.attributes_source = 'register'
       AND (u.heinum, u.fepilog, u.property_type, u.area_m2, u.rooms, u.built_year, u.address_text, u.postcode)
           IS DISTINCT FROM (excluded.heinum, excluded.fepilog, excluded.property_type, excluded.area_m2,
                             excluded.rooms, excluded.built_year, excluded.address_text, excluded.postcode)
     RETURNING u.fastnum, (xmax = 0) AS inserted`,
    [batchId, retrievedAt.slice(0, 10), wanted],
  );
  // Rows added earlier that the register no longer gives as a home (removed
  // from the layer, no staðfang, no longer a home) go, unless something
  // refers to the fastanúmer: an advertisement, a user's property, watch,
  // comparison or plan, a valuation or a renovation entry.
  const dropped = await client.query(
    `DELETE FROM core.property_units u
     WHERE u.attributes_source = 'register' AND NOT (u.fastnum = ANY($1::text[]))
       AND NOT EXISTS (SELECT 1 FROM core.listings l WHERE l.fastnum = u.fastnum)
       AND NOT EXISTS (SELECT 1 FROM app.user_properties x WHERE x.fastnum = u.fastnum)
       AND NOT EXISTS (SELECT 1 FROM app.watchlist_items w WHERE w.target_type = 'property' AND w.target_key = u.fastnum)
       AND NOT EXISTS (SELECT 1 FROM app.property_comparisons c WHERE u.fastnum = ANY(c.fastnums))
       AND NOT EXISTS (SELECT 1 FROM app.maintenance_plans m WHERE m.fastnum = u.fastnum)
       AND NOT EXISTS (SELECT 1 FROM analytics.property_valuations v WHERE v.fastnum = u.fastnum)
       AND NOT EXISTS (SELECT 1 FROM core.renovation_events e WHERE e.fastnum = u.fastnum)`,
    [wanted],
  );
  return {
    candidates: wanted.length,
    outOfScope: candidates.rows.length - wanted.length,
    insertedFastnums: r.rows.filter((x) => x.inserted).map((x) => x.fastnum),
    updated: r.rows.filter((x) => !x.inserted).length,
    dropped: dropped.rowCount ?? 0,
  };
}

export async function loadLukrUnits(
  ctx: JobContext,
  input: LukrInput,
  opts: {
    today?: string;
    allowMassRemoval?: boolean;
    minShareOfPrevious?: number;
  } = {},
) {
  const db = ctx.db;
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const digest = sha256(input.bytes);
  const already = await db.query<{ batch_id: number; row_count: number }>(
    `SELECT batch_id, row_count FROM ops.import_batches
     WHERE source_code = $1 AND content_sha256 = $2 AND status = 'loaded'`,
    [SOURCE, digest],
  );
  if (already.rowCount) {
    ctx.counts.unchanged = already.rows[0].row_count ?? 0;
    await ctx.log("info", "Sama lag þegar hlaðið; ekkert gert", {
      batch: already.rows[0].batch_id,
    });
    return { status: "skipped" as const, batchId: already.rows[0].batch_id };
  }
  ctx.counts.extracted = input.features.length;
  if (!input.features.length) throw Error("Engar línur í laginu frá LUKR");
  const { rows, rejections } = rawRows(input.features);
  ctx.counts.rejected = rejections.length;
  const current = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM raw.lukr_units WHERE ended_batch_id IS NULL",
  );
  const minShare = opts.minShareOfPrevious ?? 0.9;
  if (
    current.rows[0].n > 0 &&
    rows.length < current.rows[0].n * minShare &&
    !opts.allowMassRemoval
  )
    throw Error(
      `Lagið hefur ${rows.length} línur en ${current.rows[0].n} eru virkar; engu breytt.`,
    );
  const units = aggregateUnits(input.features, Number(today.slice(0, 4)));
  const batch = await db.query<{ batch_id: number }>(
    `INSERT INTO ops.import_batches (source_code, run_id, source_url, retrieved_at, content_sha256, bytes, row_count,
       archive_path, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'loading') RETURNING batch_id`,
    [
      SOURCE,
      ctx.runId,
      input.url,
      input.retrievedAt,
      digest,
      input.bytes.length,
      rows.length,
      input.archivePath ?? null,
    ],
  );
  const batchId = batch.rows[0].batch_id;
  ctx.batchId = batchId;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = 0");
    const stats = await applyVersioned(client, "raw.lukr_units", batchId, rows);
    Object.assign(ctx.counts, {
      inserted: stats.inserted,
      updated: stats.changed,
      unchanged: stats.unchanged,
      removed: stats.removed,
    });
    ctx.summary.raw = stats;
    await client.query(
      `UPDATE ops.rejected_records SET status = 'reprocessed', resolved_at = now()
       WHERE source_code = $1 AND status = 'open' AND NOT (record_key = ANY($2::text[]))`,
      [SOURCE, rejections.map((r) => r.key)],
    );
    for (const r of rejections)
      await client.query(
        `INSERT INTO ops.rejected_records (source_code, batch_id, run_id, record_key, reasons, payload) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (source_code, record_key) WHERE status = 'open'
         DO UPDATE SET batch_id = excluded.batch_id, run_id = excluded.run_id, reasons = excluded.reasons, payload = excluded.payload`,
        [SOURCE, batchId, ctx.runId, r.key, r.reasons, r.payload],
      );
    ctx.summary.register = await applyRegister(client, batchId, units);
    ctx.summary.stadfong = await resolveStadfong(client);
    ctx.summary.assessment = await stampAssessmentYear(client, today);
    const homes = await addRegisterHomes(client, batchId, input.retrievedAt);
    ctx.summary.homes = {
      candidates: homes.candidates,
      outOfScope: homes.outOfScope,
      inserted: homes.insertedFastnums.length,
      updated: homes.updated,
      dropped: homes.dropped,
    };
    ctx.summary.links = await linkBuildings(client);
    // Advertisements stating a fastanúmer the register now has.
    const rematch = await client.query(
      `UPDATE core.listings SET matched_at = NULL
       WHERE fastnum IS NULL AND coalesce(match_status, '') NOT IN ('accepted', 'rejected')
         AND source_fastnum = ANY($1::text[])`,
      [homes.insertedFastnums],
    );
    ctx.summary.listings = rematch.rowCount
      ? { rematched: rematch.rowCount, ...(await matchListings(client)) }
      : { rematched: 0 };
    await client.query(
      `INSERT INTO ops.reconciliation_results (run_id, batch_id, check_code, left_label, left_count, right_label, right_count, passed)
       SELECT $1, $2, 'units_vs_core', 'fastanúmer in layer', $3::bigint, 'present register units', count(*), count(*) = $3::bigint
       FROM core.register_units WHERE removed_batch_id IS NULL`,
      [ctx.runId, batchId, units.length],
    );
    await client.query(
      `INSERT INTO ops.reconciliation_results (run_id, batch_id, check_code, left_label, left_count, right_label, right_count, passed)
       SELECT $1, $2, 'homes_vs_units', 'register homes to add', $3::bigint, 'register units in core.property_units',
         count(*), count(*) >= $3::bigint
       FROM core.property_units WHERE attributes_source = 'register'`,
      [ctx.runId, batchId, homes.candidates],
    );
    await ctx.setWatermark(client, "content_sha256", digest);
    await client.query(
      "UPDATE ops.import_batches SET status = 'loaded', completed_at = now() WHERE batch_id = $1",
      [batchId],
    );
    if (ctx.dryRun) {
      await client.query("ROLLBACK");
      await db.query(
        "UPDATE ops.import_batches SET status = 'failed', completed_at = now() WHERE batch_id = $1",
        [batchId],
      );
    } else await client.query("COMMIT");
    await ctx.log(
      "info",
      ctx.dryRun
        ? "Prufukeyrsla LUKR-skrár: engu breytt"
        : "Eignaskrá Reykjavíkur hlaðin",
      { batch: batchId, ...stats },
    );
    return { status: "loaded" as const, batchId };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    await db
      .query(
        "UPDATE ops.import_batches SET status = 'failed', completed_at = now() WHERE batch_id = $1",
        [batchId],
      )
      .catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export const lukrUnitsJob: Job = {
  name: "lukr_units_import",
  description:
    "Eignaskrá Reykjavíkur úr LUKR: allar eignir í Reykjavík með stærð, herbergjum, byggingarári og fasteignamati; bætir við íbúðum sem ekki hafa selst frá 2006.",
  source: SOURCE,
  frequency: "weekly",
  // After Staðfangaskrá (10), before the weekly rematch of advertisements (50).
  runOrder: 15,
  async run(ctx) {
    const input =
      typeof ctx.params.file === "string"
        ? await readLukrFile(ctx.params.file)
        : await downloadLukr(ctx);
    const r = await loadLukrUnits(ctx, input, {
      allowMassRemoval: ctx.params.allowMassRemoval === true,
    });
    return r.status === "skipped"
      ? { status: "skipped", message: "Sama lag og áður" }
      : undefined;
  },
};
