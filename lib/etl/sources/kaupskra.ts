// HMS Kaupskrá fasteigna → raw (versioned) → staging (typed) → core.
//
// HMS publishes the complete register daily and revises existing rows, so
// every load compares the full file with the current raw versions:
//   new rows       → version 1 (or the next version when a removed row returns)
//   changed rows   → the current version ends ('changed'), a new one starts
//   missing rows   → the current version ends ('removed')
//   unchanged rows → no write at all
// The whole load is one transaction: a failure leaves raw, core and the
// watermark exactly as they were.
import type pg from "pg";
import { decodeCSV } from "../../data";
import { insertUnnest } from "../bulk";
import type { JobContext } from "../runner";
import { applyVersioned } from "../versioned";
import { sha256, type FileInput, type LoadOptions } from "../files";
import { postcodeScope, SCOPE_WATERMARK, type PostcodeScope } from "../scope";
import { linkBuildings } from "./buildings";
import {
  REGISTER_FIELDS,
  REQUIRED_HEADERS,
  decodeFepilog,
  normalizeKaupskraRow,
  rawPayload,
  rowHash,
  rowKey,
  type StagingRow,
} from "./kaupskra-normalize";

export const SOURCE = "hms_kaupskra";
export const KAUPSKRA_URL =
  "https://frs3o1zldvgn.objectstorage.eu-frankfurt-1.oci.customer-oci.com/n/frs3o1zldvgn/b/public_data_for_download/o/kaupskra.csv";

export async function loadKaupskra(
  ctx: JobContext,
  input: FileInput,
  opts: LoadOptions = {},
) {
  const today = opts.today ?? new Date().toISOString().slice(0, 10);
  const scope = opts.scope ?? postcodeScope();
  const digest = sha256(input.bytes);
  const db = ctx.db;

  const already = await db.query<{ batch_id: number; row_count: number }>(
    `SELECT batch_id, row_count FROM ops.import_batches
     WHERE source_code = $1 AND content_sha256 = $2 AND status = 'loaded' AND postcode_scope = $3`,
    [SOURCE, digest, scope.spec],
  );
  // The same file is loaded again when the postcode scope changed since.
  if (already.rowCount) {
    ctx.counts.unchanged = already.rows[0].row_count ?? 0;
    ctx.summary.sameFileAs = already.rows[0].batch_id;
    await ctx.log("info", "Sama skrá þegar hlaðin; ekkert gert", {
      batch: already.rows[0].batch_id,
    });
    return { status: "skipped" as const, batchId: already.rows[0].batch_id };
  }

  const { headers, records, scopedOut } = scopeRecords(
    decodeCSV(input.bytes),
    scope,
  );
  const csv = { headers, records };
  const missing = REQUIRED_HEADERS.filter((h) => !csv.headers.includes(h));
  if (missing.length)
    throw Error(`Snið skrár breyttist: vantar ${missing.join(", ")}`);
  const previousHeaders = await ctx.getWatermark("headers");
  if (previousHeaders && previousHeaders !== csv.headers.join(",")) {
    const before = new Set(previousHeaders.split(","));
    const now = new Set(csv.headers);
    ctx.summary.schemaChange = {
      added: csv.headers.filter((h) => !before.has(h)),
      removed: [...before].filter((h) => !now.has(h)),
    };
    await ctx.log(
      "warn",
      "Dálkar í heimild breyttust",
      ctx.summary.schemaChange as Record<string, unknown>,
    );
  }
  ctx.counts.extracted = csv.records.length + scopedOut.rows;
  ctx.summary.scope = {
    postcodes: scope.spec,
    rowsInScope: csv.records.length,
    rowsOutOfScope: scopedOut.rows,
  };
  if (csv.records.length < (opts.minRows ?? 1))
    throw Error(`Of fáar línur á svæðinu í skrá (${csv.records.length})`);

  // Rows leaving because of the scope are not counted as removed by HMS.
  const current = await db.query<{ n: number }>(
    `SELECT count(*)::int AS n FROM raw.hms_kaupskra
     WHERE ended_batch_id IS NULL AND NOT row_key = ANY($1::text[])`,
    [scopedOut.keys],
  );
  const previousRows = current.rows[0].n;
  const minShare = opts.minShareOfPrevious ?? 0.9;
  if (
    previousRows > 0 &&
    csv.records.length < previousRows * minShare &&
    !opts.allowMassRemoval
  )
    throw Error(
      `Skráin hefur ${csv.records.length} línur en ${previousRows} eru virkar (< ${Math.round(minShare * 100)} %). ` +
        "Ekkert var merkt fjarlægt. Keyrðu með --allow-mass-removal ef þetta er rétt.",
    );

  // Parse and validate in memory; duplicates within the file are rejected.
  const seen = new Set<string>();
  const rawRows: [string, string, string, string][] = [];
  const staging: StagingRow[] = [];
  const rejections: { key: string; reasons: string[]; payload: string }[] = [];
  const register = new Map<
    string,
    { date: string; values: Record<string, string> }
  >();
  for (const r of csv.records) {
    const key = rowKey(r);
    const s = normalizeKaupskraRow(r, today);
    if (seen.has(key)) {
      ctx.counts.duplicated++;
      rejections.push({
        key: `${key}#dup`,
        reasons: ["duplicate_row_key"],
        payload: JSON.stringify(r),
      });
      continue;
    }
    seen.add(key);
    if (!s.faerslunumer || !s.fastnum) {
      rejections.push({ key, reasons: s.reasons, payload: JSON.stringify(r) });
      continue;
    }
    const payload = rawPayload(r);
    rawRows.push([key, rowHash(payload), JSON.stringify(payload), s.fastnum]);
    staging.push(s);
    if (!s.valid)
      rejections.push({ key, reasons: s.reasons, payload: JSON.stringify(r) });
    // Register values: one set per FASTNUM, from its latest contract.
    if (/^\d{7}$/u.test(s.fastnum)) {
      const values: Record<string, string> = {};
      for (const f of REGISTER_FIELDS)
        if ((r[f] ?? "").trim()) values[f] = r[f].trim();
      const date = s.contractDate ?? "";
      const prev = register.get(s.fastnum);
      if (!prev || date > prev.date) register.set(s.fastnum, { date, values });
    }
  }
  ctx.counts.rejected = rejections.length;

  // The batch row is committed first so a failed load stays visible.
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
    const stats = await applyRaw(
      client,
      batchId,
      rawRows,
      register,
      scopedOut.keys,
    );
    Object.assign(ctx.counts, {
      inserted: stats.inserted,
      updated: stats.changed,
      unchanged: stats.unchanged,
      removed: stats.removed,
    });
    ctx.summary.raw = stats;
    ctx.throwIfAborted();

    await loadStaging(client, batchId, staging);
    await recordRejections(client, ctx.runId, batchId, rejections);
    const core = await applyCore(client, batchId);
    ctx.summary.core = core;
    ctx.throwIfAborted();

    const reconciliation = await reconcile(
      client,
      ctx.runId,
      batchId,
      csv.records.length - ctx.counts.duplicated,
      staging.length,
    );
    ctx.summary.reconciliation = reconciliation;
    if (reconciliation.some((r) => !r.passed))
      throw Error("Afstemming milli laga stóðst ekki; hætt við innlestur");

    const maxRegistered = await client.query<{ m: string | null }>(
      "SELECT max(registered_at)::text AS m FROM core.transactions",
    );
    await ctx.setWatermark(client, "content_sha256", digest);
    if (input.etag) await ctx.setWatermark(client, "etag", input.etag);
    if (input.lastModified)
      await ctx.setWatermark(client, "last_modified", input.lastModified);
    if (maxRegistered.rows[0].m)
      await ctx.setWatermark(
        client,
        "max_registered_at",
        maxRegistered.rows[0].m,
      );
    await ctx.setWatermark(client, "headers", csv.headers.join(","));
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
      await ctx.log("info", "Prufukeyrsla: engu breytt", { ...stats });
    } else {
      await client.query("COMMIT");
      await ctx.log("info", "Kaupskrá hlaðin", {
        batch: batchId,
        ...stats,
        ...core,
      });
    }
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

// Keeps the agreements with at least one property in the postcode scope, all
// of their rows included, so a bundle is never split. Returns the row keys of
// the rest, to end any stored versions of them as out of scope.
export function scopeRecords(
  csv: { headers: string[]; records: Record<string, string>[] },
  scope: PostcodeScope,
) {
  const inScope = new Set<string>();
  for (const r of csv.records)
    if (scope.has(r.postnr)) inScope.add((r.faerslunumer ?? "").trim());
  const records: Record<string, string>[] = [];
  const keys = new Set<string>();
  let rows = 0;
  for (const r of csv.records) {
    if (inScope.has((r.faerslunumer ?? "").trim())) records.push(r);
    else {
      rows++;
      keys.add(rowKey(r));
    }
  }
  return {
    headers: csv.headers,
    records,
    scopedOut: { rows, keys: [...keys] },
  };
}

async function applyRaw(
  client: pg.PoolClient,
  batchId: number,
  rows: [string, string, string, string][],
  register: Map<string, { date: string; values: Record<string, string> }>,
  outOfScope: string[],
) {
  const versions = await applyVersioned(
    client,
    "raw.hms_kaupskra",
    batchId,
    rows.map(([k, h, p]) => [k, h, p]),
    outOfScope,
  );

  // Register values per FASTNUM (×1000 → ISK happens in core).
  const reg: [string, string, string][] = [];
  for (const [fastnum, { values }] of register)
    for (const [f, v] of Object.entries(values)) reg.push([fastnum, f, v]);
  await client.query(
    `CREATE TEMP TABLE tmp_register (fastnum text, field text, value text, PRIMARY KEY (fastnum, field)) ON COMMIT DROP`,
  );
  await insertUnnest(
    client,
    "tmp_register",
    [
      { name: "fastnum", type: "text" },
      { name: "field", type: "text" },
      { name: "value", type: "text" },
    ],
    reg,
  );
  const regEnded = await client.query(
    `UPDATE raw.hms_register_values r SET ended_batch_id = $1
     FROM tmp_register t WHERE r.fastnum = t.fastnum AND r.field = t.field AND r.ended_batch_id IS NULL AND r.value <> t.value`,
    [batchId],
  );
  const regInserted = await client.query(
    `INSERT INTO raw.hms_register_values (fastnum, field, value, first_batch_id)
     SELECT t.fastnum, t.field, t.value, $1 FROM tmp_register t
     WHERE NOT EXISTS (SELECT 1 FROM raw.hms_register_values r
                       WHERE r.fastnum = t.fastnum AND r.field = t.field AND r.ended_batch_id IS NULL)`,
    [batchId],
  );
  return {
    ...versions,
    registerChanged: regEnded.rowCount ?? 0,
    registerInserted: regInserted.rowCount ?? 0,
  };
}

async function loadStaging(
  client: pg.PoolClient,
  batchId: number,
  rows: StagingRow[],
) {
  // Staging keeps only the latest batch: it is a working area, raw is the history.
  await client.query("DELETE FROM staging.hms_transactions");
  await insertUnnest(
    client,
    "staging.hms_transactions",
    [
      { name: "batch_id", type: "bigint" },
      { name: "row_key", type: "text" },
      { name: "faerslunumer", type: "text" },
      { name: "fastnum", type: "text" },
      { name: "emnr", type: "text" },
      { name: "skjalanumer", type: "text" },
      { name: "heinum", type: "text" },
      { name: "address_text", type: "text" },
      { name: "postcode", type: "text" },
      { name: "municipality_code", type: "text" },
      { name: "municipality_name", type: "text" },
      { name: "contract_date", type: "date" },
      { name: "registered_at", type: "timestamp" },
      { name: "price_isk", type: "bigint" },
      { name: "assessment_isk", type: "bigint" },
      { name: "built_year", type: "integer" },
      { name: "fepilog", type: "text" },
      { name: "area_m2", type: "numeric" },
      { name: "lot_area", type: "numeric" },
      { name: "lot_unit", type: "text" },
      { name: "rooms", type: "integer" },
      { name: "property_type_source", type: "text" },
      { name: "property_type", type: "text" },
      { name: "complete", type: "boolean" },
      { name: "hms_suitability", type: "text" },
      { name: "valid", type: "boolean" },
      { name: "reasons", type: "text", cast: "text[]" },
      { name: "warnings", type: "text", cast: "text[]" },
    ],
    rows.map((s) => [
      batchId,
      s.rowKey,
      s.faerslunumer,
      s.fastnum,
      s.emnr,
      s.skjalanumer,
      s.heinum,
      s.addressText,
      s.postcode,
      s.municipalityCode,
      s.municipalityName,
      s.contractDate,
      s.registeredAt,
      s.priceIsk,
      s.assessmentIsk,
      s.builtYear,
      s.fepilog,
      s.areaM2,
      s.lotArea,
      s.lotUnit,
      s.rooms,
      s.propertyTypeSource,
      s.propertyType,
      s.complete,
      s.hmsSuitability,
      s.valid,
      `{${s.reasons.join(",")}}`,
      `{${s.warnings.join(",")}}`,
    ]),
  );
}

async function recordRejections(
  client: pg.PoolClient,
  runId: number,
  batchId: number,
  rejections: { key: string; reasons: string[]; payload: string }[],
) {
  // Rejections that no longer occur are resolved by this batch.
  const keys = rejections.map((r) => r.key);
  await client.query(
    `UPDATE ops.rejected_records SET status = 'reprocessed', resolved_at = now()
     WHERE source_code = $1 AND status = 'open' AND NOT (record_key = ANY($2::text[]))`,
    [SOURCE, keys],
  );
  for (let i = 0; i < rejections.length; i += 2000) {
    const part = rejections.slice(i, i + 2000);
    await client.query(
      `INSERT INTO ops.rejected_records (source_code, batch_id, run_id, record_key, reasons, payload)
       SELECT $1, $2, $3, k, string_to_array(r, ','), p::jsonb FROM unnest($4::text[], $5::text[], $6::text[]) AS u(k, r, p)
       ON CONFLICT (source_code, record_key) WHERE status = 'open'
       DO UPDATE SET reasons = excluded.reasons, batch_id = excluded.batch_id, run_id = excluded.run_id, payload = excluded.payload`,
      [
        SOURCE,
        batchId,
        runId,
        part.map((r) => r.key),
        part.map((r) => r.reasons.join(",")),
        part.map((r) => r.payload),
      ],
    );
  }
}

async function applyCore(client: pg.PoolClient, batchId: number) {
  // Transactions: one per FAERSLUNUMER from valid staging rows.
  const tx = await client.query<{ inserted: boolean }>(
    `INSERT INTO core.transactions AS t (faerslunumer, emnr, skjalanumer, contract_date, registered_at, price_isk,
       property_count, municipality_code, complete, hms_suitability, suitable_for_valuation, first_batch_id, updated_batch_id)
     SELECT faerslunumer, min(emnr), min(skjalanumer), max(contract_date), max(registered_at), max(price_isk),
       count(DISTINCT fastnum), min(municipality_code), bool_and(coalesce(complete, false)),
       string_agg(DISTINCT hms_suitability, ',' ORDER BY hms_suitability), false, $1, $1
     FROM staging.hms_transactions WHERE batch_id = $1 AND valid GROUP BY faerslunumer
     ON CONFLICT (faerslunumer) DO UPDATE SET
       emnr = excluded.emnr, skjalanumer = excluded.skjalanumer, contract_date = excluded.contract_date,
       registered_at = excluded.registered_at, price_isk = excluded.price_isk, property_count = excluded.property_count,
       municipality_code = excluded.municipality_code, complete = excluded.complete, hms_suitability = excluded.hms_suitability,
       removed_batch_id = NULL, updated_batch_id = $1, updated_at = now()
     WHERE (t.emnr, t.skjalanumer, t.contract_date, t.registered_at, t.price_isk, t.property_count, t.municipality_code,
            t.complete, t.hms_suitability, t.removed_batch_id IS NULL)
       IS DISTINCT FROM (excluded.emnr, excluded.skjalanumer, excluded.contract_date, excluded.registered_at,
            excluded.price_isk, excluded.property_count, excluded.municipality_code, excluded.complete,
            excluded.hms_suitability, true)
     RETURNING (xmax = 0) AS inserted`,
    [batchId],
  );
  const txRemoved = await client.query(
    `UPDATE core.transactions t SET removed_batch_id = $1, updated_at = now()
     WHERE t.removed_batch_id IS NULL AND NOT EXISTS (
       SELECT 1 FROM staging.hms_transactions s WHERE s.batch_id = $1 AND s.valid AND s.faerslunumer = t.faerslunumer)`,
    [batchId],
  );

  // Unit rows of each agreement. Rows that left a still-present agreement go.
  await client.query(
    `INSERT INTO core.transaction_properties AS p (faerslunumer, fastnum, row_key, heinum, address_text, postcode, area_m2,
       rooms, built_year, property_type, fepilog, assessment_at_sale_isk)
     SELECT faerslunumer, fastnum, row_key, heinum, address_text, postcode, area_m2, rooms, built_year, property_type,
       fepilog, assessment_isk
     FROM staging.hms_transactions WHERE batch_id = $1 AND valid
     ON CONFLICT (faerslunumer, fastnum) DO UPDATE SET row_key = excluded.row_key, heinum = excluded.heinum,
       address_text = excluded.address_text, postcode = excluded.postcode, area_m2 = excluded.area_m2,
       rooms = excluded.rooms, built_year = excluded.built_year, property_type = excluded.property_type,
       fepilog = excluded.fepilog, assessment_at_sale_isk = excluded.assessment_at_sale_isk
     WHERE (p.row_key, p.heinum, p.address_text, p.postcode, p.area_m2, p.rooms, p.built_year, p.property_type, p.fepilog,
            p.assessment_at_sale_isk) IS DISTINCT FROM (excluded.row_key, excluded.heinum, excluded.address_text,
            excluded.postcode, excluded.area_m2, excluded.rooms, excluded.built_year, excluded.property_type,
            excluded.fepilog, excluded.assessment_at_sale_isk)`,
    [batchId],
  );
  await client.query(
    `DELETE FROM core.transaction_properties p
     USING core.transactions t
     WHERE p.faerslunumer = t.faerslunumer AND t.removed_batch_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM staging.hms_transactions s WHERE s.batch_id = $1 AND s.valid AND s.row_key = p.row_key)`,
    [batchId],
  );

  // Suitability as a comparable sale. Conservative: any doubt excludes.
  await client.query(`
    WITH docs AS (
      SELECT emnr, skjalanumer FROM core.transactions
      WHERE removed_batch_id IS NULL AND emnr IS NOT NULL AND skjalanumer IS NOT NULL
      GROUP BY emnr, skjalanumer HAVING count(*) > 1
    ), dup AS (
      -- Same unit, contract date and price under two agreement numbers: one
      -- sale registered twice. The later registration is flagged.
      SELECT t.faerslunumer, first_value(t.faerslunumer) OVER w AS first_id, row_number() OVER w AS n
      FROM core.transactions t JOIN core.transaction_properties p USING (faerslunumer)
      WHERE t.removed_batch_id IS NULL AND t.property_count = 1 AND t.price_isk IS NOT NULL
      WINDOW w AS (PARTITION BY p.fastnum, t.contract_date, t.price_isk ORDER BY t.registered_at NULLS LAST, t.faerslunumer)
    ), flags AS (
      SELECT t.faerslunumer,
        array_remove(ARRAY[
          CASE WHEN t.property_count > 1 THEN 'bundle' END,
          CASE WHEN coalesce(t.hms_suitability, '') <> '0' THEN 'hms_unsuitable' END,
          CASE WHEN NOT coalesce(t.complete, false) THEN 'incomplete' END,
          CASE WHEN t.price_isk IS NULL THEN 'missing_price' END,
          CASE WHEN EXISTS (SELECT 1 FROM core.transaction_properties p WHERE p.faerslunumer = t.faerslunumer
                            AND (p.property_type = 'other' OR p.property_type IS NULL)) THEN 'non_residential' END,
          CASE WHEN EXISTS (SELECT 1 FROM core.transaction_properties p WHERE p.faerslunumer = t.faerslunumer
                            AND (p.area_m2 IS NULL OR p.area_m2 <= 0)) THEN 'missing_area' END,
          CASE WHEN d.emnr IS NOT NULL THEN 'repeated_document' END,
          CASE WHEN dup.n > 1 THEN 'probable_duplicate_registration' END
        ], NULL) AS reasons,
        CASE WHEN dup.n > 1 THEN dup.first_id END AS duplicate_of
      FROM core.transactions t
      LEFT JOIN docs d ON d.emnr = t.emnr AND d.skjalanumer = t.skjalanumer
      LEFT JOIN dup ON dup.faerslunumer = t.faerslunumer
      WHERE t.removed_batch_id IS NULL
    )
    UPDATE core.transactions t SET exclusion_reasons = f.reasons, suitable_for_valuation = cardinality(f.reasons) = 0,
      probable_duplicate_of = f.duplicate_of
    FROM flags f WHERE f.faerslunumer = t.faerslunumer
      AND (t.exclusion_reasons, t.suitable_for_valuation, t.probable_duplicate_of)
          IS DISTINCT FROM (f.reasons, cardinality(f.reasons) = 0, f.duplicate_of)`);

  // Property units: attributes from each unit's latest contract.
  const units = await client.query<{ inserted: boolean }>(
    `INSERT INTO core.property_units AS u (fastnum, heinum, fepilog, matshluti, floor_code, position_code, property_type,
       property_type_source, area_m2, rooms, built_year, address_text, postcode, municipality_code, attributes_row_key,
       attributes_date, first_batch_id, updated_batch_id)
     SELECT DISTINCT ON (fastnum) fastnum, heinum, fepilog,
       CASE WHEN fepilog ~ '^[0-9]{6}$' THEN substr(fepilog, 1, 2) END,
       CASE WHEN fepilog ~ '^[0-9]{6}$' THEN substr(fepilog, 3, 2) END,
       CASE WHEN fepilog ~ '^[0-9]{6}$' THEN substr(fepilog, 5, 2) END,
       property_type, property_type_source, area_m2, rooms, built_year, address_text, postcode, municipality_code,
       row_key, contract_date, $1, $1
     FROM staging.hms_transactions WHERE batch_id = $1 AND valid
     ORDER BY fastnum, contract_date DESC, registered_at DESC NULLS LAST, faerslunumer DESC
     ON CONFLICT (fastnum) DO UPDATE SET heinum = excluded.heinum, fepilog = excluded.fepilog,
       matshluti = excluded.matshluti, floor_code = excluded.floor_code, position_code = excluded.position_code,
       property_type = excluded.property_type, property_type_source = excluded.property_type_source,
       area_m2 = excluded.area_m2, rooms = excluded.rooms, built_year = excluded.built_year,
       address_text = excluded.address_text, postcode = excluded.postcode, municipality_code = excluded.municipality_code,
       attributes_row_key = excluded.attributes_row_key, attributes_date = excluded.attributes_date,
       attributes_source = 'kaupskra', updated_batch_id = $1, updated_at = now()
     WHERE (u.heinum, u.fepilog, u.property_type, u.area_m2, u.rooms, u.built_year, u.address_text, u.postcode,
            u.attributes_row_key) IS DISTINCT FROM (excluded.heinum, excluded.fepilog, excluded.property_type,
            excluded.area_m2, excluded.rooms, excluded.built_year, excluded.address_text, excluded.postcode,
            excluded.attributes_row_key)
     RETURNING (xmax = 0) AS inserted`,
    [batchId],
  );

  // Official assessments: current register values, ×1000 to ISK, versioned.
  const kinds = {
    fasteignamat_gildandi: "fasteignamat",
    fyrirhugad_fasteignamat: "fasteignamat_fyrirhugad",
    brunabotamat_gildandi: "brunabotamat",
  };
  await client.query(
    `CREATE TEMP TABLE tmp_assess ON COMMIT DROP AS
    SELECT r.fastnum, (jsonb_object($2::text[]) ->> r.field) AS kind,
      round(replace(r.value, ',', '.')::numeric * 1000)::bigint AS value_isk
    FROM raw.hms_register_values r
    WHERE r.ended_batch_id IS NULL AND r.first_batch_id = $1 AND r.value ~ '^[0-9]+([.,][0-9]+)?$'
      AND replace(r.value, ',', '.')::numeric > 0`,
    [batchId, Object.entries(kinds).flat()],
  );
  await client.query(
    `UPDATE core.property_assessments a SET ended_batch_id = $1
     FROM tmp_assess t WHERE a.fastnum = t.fastnum AND a.kind = t.kind AND a.ended_batch_id IS NULL AND a.value_isk <> t.value_isk`,
    [batchId],
  );
  const assessments = await client.query(
    `INSERT INTO core.property_assessments (fastnum, kind, value_isk, first_batch_id)
     SELECT t.fastnum, t.kind, t.value_isk, $1 FROM tmp_assess t
     WHERE NOT EXISTS (SELECT 1 FROM core.property_assessments a WHERE a.fastnum = t.fastnum AND a.kind = t.kind AND a.ended_batch_id IS NULL)`,
    [batchId],
  );
  const links = await linkBuildings(client);
  return {
    ...links,
    transactionsInserted: tx.rows.filter((r) => r.inserted).length,
    transactionsUpdated: tx.rows.filter((r) => !r.inserted).length,
    transactionsRemoved: txRemoved.rowCount ?? 0,
    unitsInserted: units.rows.filter((r) => r.inserted).length,
    unitsUpdated: units.rows.filter((r) => !r.inserted).length,
    assessmentsChanged: assessments.rowCount ?? 0,
  };
}

async function reconcile(
  client: pg.PoolClient,
  runId: number,
  batchId: number,
  fileRows: number,
  stagedRows: number,
) {
  const q = async (sql: string) =>
    (await client.query<{ n: number }>(sql, [batchId])).rows[0].n;
  const rawCurrent = await q(
    "SELECT count(*)::int AS n FROM raw.hms_kaupskra WHERE ended_batch_id IS NULL AND $1::bigint IS NOT NULL",
  );
  const staging = await q(
    "SELECT count(*)::int AS n FROM staging.hms_transactions WHERE batch_id = $1",
  );
  const stagingValid = await q(
    "SELECT count(*)::int AS n FROM staging.hms_transactions WHERE batch_id = $1 AND valid",
  );
  const coreRows = await q(
    `SELECT count(*)::int AS n FROM core.transaction_properties p JOIN core.transactions t USING (faerslunumer)
     WHERE t.removed_batch_id IS NULL AND $1::bigint IS NOT NULL`,
  );
  const rejectedInFile = fileRows - stagedRows;
  const checks = [
    {
      code: "file_vs_raw_current",
      left: ["unique file rows with identifiers", stagedRows],
      right: ["current raw rows", rawCurrent],
    },
    {
      code: "raw_vs_staging",
      left: ["current raw rows", rawCurrent],
      right: ["staging rows", staging],
    },
    {
      code: "staging_valid_vs_core",
      left: ["valid staging rows", stagingValid],
      right: ["core unit rows of present agreements", coreRows],
    },
  ] as const;
  const out = [];
  for (const c of checks) {
    const passed = c.left[1] === c.right[1];
    await client.query(
      `INSERT INTO ops.reconciliation_results (run_id, batch_id, check_code, left_label, left_count, right_label, right_count, passed, detail)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [
        runId,
        batchId,
        c.code,
        c.left[0],
        c.left[1],
        c.right[0],
        c.right[1],
        passed,
        JSON.stringify({ rejectedInFile }),
      ],
    );
    out.push({ code: c.code, left: c.left[1], right: c.right[1], passed });
  }
  return out;
}
