// HMS Staðfangaskrá → raw (versioned by HNITNUM) → core land parcels,
// addresses, address points and aliases; then links property units to
// buildings (landnúmer + matshluti).
import { createHash } from "node:crypto";
import type pg from "pg";
import { decodeCSV } from "../../data";
import {
  addressKey,
  expandRange,
  normalizeSpace,
} from "../../matching/address";
import { insertUnnest } from "../bulk";
import type { JobContext } from "../runner";
import { applyVersioned } from "../versioned";
import { sha256, type FileInput, type LoadOptions } from "../files";
import { postcodeScope, SCOPE_WATERMARK } from "../scope";
import { linkBuildings } from "./buildings";

export const SOURCE = "hms_stadfangaskra";
export const STADFANGASKRA_URL =
  "https://hmsstgsftpprodweu001.blob.core.windows.net/fasteignaskra/Stadfangaskra.csv";
const REQUIRED = [
  "hnitnum",
  "heinum",
  "landnr",
  "svfnr",
  "postnr",
  "heiti_nf",
  "husnr",
  "n_hnit_wgs84",
  "e_hnit_wgs84",
  "yfirfarid",
  "teghnit",
];
// Points of one address must lie this close together to give it a location.
const AGREE_METRES = 60;

const metres = (a: [number, number], b: [number, number]) => {
  const R = 6371008.8,
    rad = Math.PI / 180;
  const dLat = (b[1] - a[1]) * rad,
    dLon = (b[0] - a[0]) * rad;
  const h =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(a[1] * rad) * Math.cos(b[1] * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
};

type Row = Record<string, string>;
const num = (s: string | undefined) => {
  const t = (s ?? "").trim().replace(",", ".");
  if (!t) return null;
  const n = Number(t);
  return Number.isFinite(n) ? n : null;
};

export type AddressRecord = {
  heinum: string;
  landnr: string | null;
  street: string;
  streetDative: string | null;
  houseNumber: number | null;
  houseLetter: string | null;
  numberSuffix: string | null;
  specialName: string | null;
  postcode: string | null;
  municipalityCode: string | null;
  key: string;
  lon: number | null;
  lat: number | null;
  locationStatus: "single" | "agreed" | "ambiguous" | "none";
  pointCount: number;
  aliases: { key: string; kind: "official" | "range" | "dative" }[];
  conflict: boolean;
};

// Pure: groups Staðfangaskrá rows by HEINUM into address records.
export function buildAddresses(rows: Row[]): {
  addresses: AddressRecord[];
  points: {
    hnitnum: string;
    heinum: string;
    lon: number;
    lat: number;
    type: number | null;
    review: number | null;
    accuracy: number | null;
  }[];
} {
  const byHeinum = new Map<string, Row[]>();
  for (const r of rows) {
    const h = (r.heinum ?? "").trim();
    if (!/^\d+$/u.test(h)) continue;
    const list = byHeinum.get(h) ?? [];
    list.push(r);
    byHeinum.set(h, list);
  }
  const addresses: AddressRecord[] = [];
  const points: ReturnType<typeof buildAddresses>["points"] = [];
  for (const [heinum, list] of byHeinum) {
    // Representative row: reviewed first, then lowest HNITNUM.
    const sorted = [...list].sort(
      (a, b) =>
        Number(b.yfirfarid === "1") - Number(a.yfirfarid === "1") ||
        Number(a.hnitnum) - Number(b.hnitnum),
    );
    const r = sorted[0];
    const street = normalizeSpace(r.heiti_nf ?? "");
    if (!street) continue;
    const houseNumber = num(r.husnr);
    const n =
      houseNumber !== null && Number.isInteger(houseNumber) && houseNumber > 0
        ? houseNumber
        : null;
    const letter = (r.bokst ?? "").trim() || null;
    const key = addressKey(street, n, letter);
    const conflict = list.some(
      (x) =>
        normalizeSpace(x.heiti_nf ?? "") !== street ||
        (x.husnr ?? "").trim() !== (r.husnr ?? "").trim() ||
        (x.bokst ?? "").trim() !== (r.bokst ?? "").trim(),
    );
    const usable: [number, number][] = [];
    for (const x of list) {
      const lat = num(x.n_hnit_wgs84),
        lon = num(x.e_hnit_wgs84);
      if (
        lat === null ||
        lon === null ||
        lat < 62 ||
        lat > 67.5 ||
        lon < -25 ||
        lon > -12
      )
        continue;
      points.push({
        hnitnum: x.hnitnum.trim(),
        heinum,
        lon,
        lat,
        type: num(x.teghnit),
        review: num(x.yfirfarid),
        accuracy: num(x.nakv_xy) || null,
      });
      // Revision-needed (2) and missing-identifier (9) points never locate an address.
      if (x.yfirfarid === "2" || x.yfirfarid === "9") continue;
      usable.push([lon, lat]);
    }
    let locationStatus: AddressRecord["locationStatus"] = "none";
    let loc: [number, number] | null = null;
    if (usable.length === 1) {
      locationStatus = "single";
      loc = usable[0];
    } else if (usable.length > 1) {
      const agree = usable.every((p) =>
        usable.every((q) => metres(p, q) <= AGREE_METRES),
      );
      locationStatus = agree ? "agreed" : "ambiguous";
      loc = agree ? usable[0] : null;
    }
    const aliases: AddressRecord["aliases"] = [{ key, kind: "official" }];
    const dative = normalizeSpace(r.heiti_tgf ?? "");
    if (dative && dative !== street)
      aliases.push({ key: addressKey(dative, n, letter), kind: "dative" });
    const suffix = (r.vidsk ?? "").trim() || null;
    const range = suffix
      ? /^(\d{1,4})\s*[-–]\s*(\d{1,4})$/u.exec(suffix)
      : null;
    if (range && n !== null) {
      for (const k of expandRange(Number(range[1]), Number(range[2])))
        if (k !== n)
          aliases.push({ key: addressKey(street, k, null), kind: "range" });
    }
    addresses.push({
      heinum,
      landnr: /^\d+$/u.test((r.landnr ?? "").trim()) ? r.landnr.trim() : null,
      street,
      streetDative: dative || null,
      houseNumber: n,
      houseLetter: letter,
      numberSuffix: suffix,
      specialName: (r.serheiti ?? "").trim() || null,
      postcode: (r.postnr ?? "").trim() || null,
      municipalityCode: (r.svfnr ?? "").trim() || null,
      key,
      lon: loc?.[0] ?? null,
      lat: loc?.[1] ?? null,
      locationStatus,
      pointCount: list.length,
      aliases,
      conflict,
    });
  }
  return { addresses, points };
}

export async function loadStadfangaskra(
  ctx: JobContext,
  input: FileInput,
  opts: LoadOptions = {},
) {
  const db = ctx.db;
  const scope = opts.scope ?? postcodeScope();
  const digest = sha256(input.bytes);
  const already = await db.query<{ batch_id: number; row_count: number }>(
    `SELECT batch_id, row_count FROM ops.import_batches
     WHERE source_code = $1 AND content_sha256 = $2 AND status = 'loaded' AND postcode_scope = $3`,
    [SOURCE, digest, scope.spec],
  );
  // The same file is loaded again when the postcode scope changed since.
  if (already.rowCount) {
    ctx.counts.unchanged = already.rows[0].row_count ?? 0;
    await ctx.log("info", "Sama skrá þegar hlaðin; ekkert gert", {
      batch: already.rows[0].batch_id,
    });
    return { status: "skipped" as const, batchId: already.rows[0].batch_id };
  }
  // Only addresses in the postcode scope are loaded (lib/etl/scope.ts).
  const csv = (() => {
    const all = decodeCSV(input.bytes);
    const records: typeof all.records = [];
    const outKeys = new Set<string>();
    for (const r of all.records)
      if (scope.has(r.postnr)) records.push(r);
      else if (/^\d+$/u.test((r.hnitnum ?? "").trim()))
        outKeys.add(r.hnitnum.trim());
    return {
      headers: all.headers,
      records,
      outRows: all.records.length - records.length,
      outKeys: [...outKeys],
    };
  })();
  const missing = REQUIRED.filter((h) => !csv.headers.includes(h));
  if (missing.length)
    throw Error(`Snið skrár breyttist: vantar ${missing.join(", ")}`);
  ctx.counts.extracted = csv.records.length + csv.outRows;
  ctx.summary.scope = {
    postcodes: scope.spec,
    rowsInScope: csv.records.length,
    rowsOutOfScope: csv.outRows,
  };
  if (!csv.records.length) throw Error("Engin heimilisföng á svæðinu í skrá");
  // Rows leaving because of the scope are not counted as removed by HMS.
  const current = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM raw.hms_stadfangaskra
     WHERE ended_batch_id IS NULL AND NOT hnitnum = ANY($1::text[])`,
    [csv.outKeys],
  );
  const minShare = opts.minShareOfPrevious ?? 0.9;
  if (
    current.rows[0].n > 0 &&
    csv.records.length < current.rows[0].n * minShare &&
    !opts.allowMassRemoval
  )
    throw Error(
      `Skráin hefur ${csv.records.length} línur en ${current.rows[0].n} eru virkar; engu breytt.`,
    );

  const seen = new Set<string>();
  const raw: [string, string, string][] = [];
  const rejections: { key: string; reasons: string[]; payload: string }[] = [];
  for (const r of csv.records) {
    const k = (r.hnitnum ?? "").trim();
    if (!/^\d+$/u.test(k)) {
      rejections.push({
        key: `row:${raw.length + rejections.length}`,
        reasons: ["invalid_hnitnum"],
        payload: JSON.stringify(r),
      });
      continue;
    }
    if (seen.has(k)) {
      ctx.counts.duplicated++;
      continue;
    }
    seen.add(k);
    const { fid: _fid, ...payload } = r;
    const hash = createHash("sha256")
      .update(
        Object.keys(payload)
          .sort()
          .map((x) => `${x}=${payload[x]}`)
          .join("\u001f"),
      )
      .digest("hex")
      .slice(0, 32);
    raw.push([k, hash, JSON.stringify(payload)]);
  }
  ctx.counts.rejected = rejections.length;
  const { addresses, points } = buildAddresses(csv.records);

  const batch = await db.query<{ batch_id: number }>(
    `INSERT INTO ops.import_batches (source_code, run_id, source_url, retrieved_at, source_last_modified, source_etag,
       content_sha256, bytes, row_count, archive_path, postcode_scope, status)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'loading') RETURNING batch_id`,
    [
      SOURCE,
      ctx.runId,
      input.url,
      input.retrievedAt,
      input.lastModified ? new Date(input.lastModified).toISOString() : null,
      input.etag ?? null,
      digest,
      input.bytes.length,
      csv.records.length,
      input.archivePath ?? null,
      scope.spec,
    ],
  );
  const batchId = batch.rows[0].batch_id;
  ctx.batchId = batchId;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    await client.query("SET LOCAL statement_timeout = 0");
    const stats = await applyVersioned(
      client,
      "raw.hms_stadfangaskra",
      batchId,
      raw,
      csv.outKeys,
    );
    Object.assign(ctx.counts, {
      inserted: stats.inserted,
      updated: stats.changed,
      unchanged: stats.unchanged,
      removed: stats.removed,
    });
    ctx.summary.raw = stats;
    // Rejections that no longer occur in this file are resolved by this
    // batch, as in Kaupskrá; the rest are refreshed with the latest reasons.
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
    ctx.summary.core = await applyAddresses(client, batchId, addresses, points);
    ctx.summary.links = await linkBuildings(client);
    const conflicts = addresses.filter((a) => a.conflict).length;
    ctx.summary.conflictingAddresses = conflicts;
    await client.query(
      `INSERT INTO ops.reconciliation_results (run_id, batch_id, check_code, left_label, left_count, right_label, right_count, passed)
       SELECT $1, $2, 'addresses_vs_core', 'addresses in file', $3::bigint, 'present core addresses', count(*), count(*) = $3::bigint
       FROM core.addresses WHERE removed_batch_id IS NULL`,
      [ctx.runId, batchId, addresses.length],
    );
    await ctx.setWatermark(client, "content_sha256", digest);
    if (input.etag) await ctx.setWatermark(client, "etag", input.etag);
    if (input.lastModified)
      await ctx.setWatermark(client, "last_modified", input.lastModified);
    await ctx.setWatermark(client, SCOPE_WATERMARK, scope.spec);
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
        ? "Prufukeyrsla staðfangaskrár: engu breytt"
        : "Staðfangaskrá hlaðin",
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

async function applyAddresses(
  client: pg.PoolClient,
  batchId: number,
  addresses: AddressRecord[],
  points: ReturnType<typeof buildAddresses>["points"],
) {
  // Land parcels.
  const parcels = new Map<string, string | null>();
  for (const a of addresses)
    if (a.landnr && !parcels.has(a.landnr))
      parcels.set(a.landnr, a.municipalityCode);
  await client.query(
    "CREATE TEMP TABLE tmp_parcels (landnr text PRIMARY KEY, municipality_code text) ON COMMIT DROP",
  );
  await insertUnnest(
    client,
    "tmp_parcels",
    [
      { name: "landnr", type: "text" },
      { name: "municipality_code", type: "text" },
    ],
    [...parcels],
  );
  const parcelRes = await client.query(
    `INSERT INTO core.land_parcels AS p (landnr, municipality_code, first_batch_id)
     SELECT landnr, municipality_code, $1 FROM tmp_parcels
     ON CONFLICT (landnr) DO UPDATE SET municipality_code = excluded.municipality_code, updated_at = now()
     WHERE p.municipality_code IS DISTINCT FROM excluded.municipality_code`,
    [batchId],
  );

  await client.query(`CREATE TEMP TABLE tmp_addresses (
    heinum text PRIMARY KEY, landnr text, street text, street_dative text, house_number integer, house_letter text,
    number_suffix text, special_name text, postcode text, municipality_code text, normalized_key text,
    lon double precision, lat double precision, location_status text, point_count integer) ON COMMIT DROP`);
  await insertUnnest(
    client,
    "tmp_addresses",
    [
      { name: "heinum", type: "text" },
      { name: "landnr", type: "text" },
      { name: "street", type: "text" },
      { name: "street_dative", type: "text" },
      { name: "house_number", type: "integer" },
      { name: "house_letter", type: "text" },
      { name: "number_suffix", type: "text" },
      { name: "special_name", type: "text" },
      { name: "postcode", type: "text" },
      { name: "municipality_code", type: "text" },
      { name: "normalized_key", type: "text" },
      { name: "lon", type: "float8" },
      { name: "lat", type: "float8" },
      { name: "location_status", type: "text" },
      { name: "point_count", type: "integer" },
    ],
    addresses.map((a) => [
      a.heinum,
      a.landnr,
      a.street,
      a.streetDative,
      a.houseNumber,
      a.houseLetter,
      a.numberSuffix,
      a.specialName,
      a.postcode,
      a.municipalityCode,
      a.key,
      a.lon,
      a.lat,
      a.locationStatus,
      a.pointCount,
    ]),
  );
  const addrRes = await client.query<{ inserted: boolean }>(
    `INSERT INTO core.addresses AS a (heinum, landnr, street, street_dative, house_number, house_letter, number_suffix,
       special_name, postcode, municipality_code, normalized_key, geom, location_status, point_count, first_batch_id, updated_batch_id)
     SELECT heinum, landnr, street, street_dative, house_number, house_letter, number_suffix, special_name, postcode,
       municipality_code, normalized_key,
       CASE WHEN lon IS NOT NULL THEN ST_SetSRID(ST_MakePoint(lon, lat), 4326) END,
       location_status, point_count, $1, $1
     FROM tmp_addresses
     ON CONFLICT (heinum) DO UPDATE SET landnr = excluded.landnr, street = excluded.street,
       street_dative = excluded.street_dative, house_number = excluded.house_number, house_letter = excluded.house_letter,
       number_suffix = excluded.number_suffix, special_name = excluded.special_name, postcode = excluded.postcode,
       municipality_code = excluded.municipality_code, normalized_key = excluded.normalized_key, geom = excluded.geom,
       location_status = excluded.location_status, point_count = excluded.point_count, removed_batch_id = NULL,
       updated_batch_id = $1, updated_at = now()
     WHERE (a.landnr, a.street, a.street_dative, a.house_number, a.house_letter, a.number_suffix, a.special_name,
            a.postcode, a.municipality_code, a.normalized_key, a.location_status, a.point_count, a.removed_batch_id IS NULL)
        IS DISTINCT FROM (excluded.landnr, excluded.street, excluded.street_dative, excluded.house_number,
            excluded.house_letter, excluded.number_suffix, excluded.special_name, excluded.postcode,
            excluded.municipality_code, excluded.normalized_key, excluded.location_status, excluded.point_count, true)
        OR NOT ST_Equals(coalesce(a.geom, 'POINT EMPTY'::geometry), coalesce(excluded.geom, 'POINT EMPTY'::geometry))
     RETURNING (xmax = 0) AS inserted`,
    [batchId],
  );
  const removed = await client.query(
    `UPDATE core.addresses a SET removed_batch_id = $1, updated_at = now()
     WHERE a.removed_batch_id IS NULL AND NOT EXISTS (SELECT 1 FROM tmp_addresses t WHERE t.heinum = a.heinum)`,
    [batchId],
  );

  // Points: replaced wholesale for present addresses (no history needed: raw keeps it).
  await client.query("DELETE FROM core.address_points");
  await insertUnnest(
    client,
    "core.address_points",
    [
      { name: "hnitnum", type: "text" },
      { name: "heinum", type: "text" },
      { name: "geom", type: "text", cast: "geometry" },
      { name: "point_type", type: "smallint" },
      { name: "review_status", type: "smallint" },
      { name: "accuracy_m", type: "numeric" },
      { name: "updated_batch_id", type: "bigint" },
    ],
    points.map((p) => [
      p.hnitnum,
      p.heinum,
      `SRID=4326;POINT(${p.lon} ${p.lat})`,
      p.type,
      p.review,
      p.accuracy,
      batchId,
    ]),
  );

  // Aliases from the source (manual and historical ones are kept).
  await client.query(
    "DELETE FROM core.address_aliases WHERE source = 'hms_stadfangaskra'",
  );
  const aliasRows: [string, string, string, string][] = [];
  for (const a of addresses)
    for (const al of a.aliases)
      aliasRows.push([al.key, a.postcode ?? "", a.heinum, al.kind]);
  const unique = [
    ...new Map(aliasRows.map((r) => [`${r[0]}|${r[1]}|${r[2]}`, r])).values(),
  ];
  await insertUnnest(
    client,
    "core.address_aliases",
    [
      { name: "alias_key", type: "text" },
      { name: "postcode", type: "text" },
      { name: "heinum", type: "text" },
      { name: "kind", type: "text" },
      { name: "source", type: "text" },
    ],
    unique.map((r) => [...r, "hms_stadfangaskra"]),
  );
  return {
    parcelsChanged: parcelRes.rowCount ?? 0,
    addressesInserted: addrRes.rows.filter((r) => r.inserted).length,
    addressesUpdated: addrRes.rows.filter((r) => !r.inserted).length,
    addressesRemoved: removed.rowCount ?? 0,
    points: points.length,
    aliases: unique.length,
  };
}
