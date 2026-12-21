// Data quality checks. Each check is a query returning
// (entity_type, entity_key, message, detail). Open issues are upserted;
// issues a check no longer finds are resolved. Results feed the admin
// dashboard (Gagnagæði). Checks never modify the data they inspect.
import type { Job } from "./runner";
import { CONFLICT_SQL } from "../renovation-filters";

type Check = {
  code: string;
  description: string;
  severity: "info" | "warning" | "error";
  entityType: string;
  sql: string;
};

const LIMIT = 5000; // stored entities per check; the summary has the full count

export const CHECKS: Check[] = [
  {
    code: "probable_duplicate_registration",
    description:
      "Sama eign, dagsetning og verð skráð undir tveimur færslunúmerum",
    severity: "warning",
    entityType: "transaction",
    sql: `SELECT faerslunumer AS key, 'Líklega tvískráð sala; fyrri skráning ' || probable_duplicate_of AS message,
            jsonb_build_object('duplicate_of', probable_duplicate_of) AS detail
          FROM core.transactions WHERE removed_batch_id IS NULL AND probable_duplicate_of IS NOT NULL`,
  },
  {
    code: "repeated_document",
    description:
      "Sama skjalanúmer (EMNR + SKJALANUMER) á fleiri en einni færslu",
    severity: "info",
    entityType: "document",
    sql: `SELECT emnr || '/' || skjalanumer AS key, count(*) || ' færslur með sama skjal' AS message,
            jsonb_build_object('faerslunumer', array_agg(faerslunumer ORDER BY faerslunumer)) AS detail
          FROM core.transactions WHERE removed_batch_id IS NULL AND emnr IS NOT NULL AND skjalanumer IS NOT NULL
          GROUP BY emnr, skjalanumer HAVING count(*) > 1`,
  },
  {
    code: "price_differs_within_agreement",
    description: "Mismunandi kaupverð á línum sama kaupsamnings",
    severity: "warning",
    entityType: "transaction",
    sql: `SELECT faerslunumer AS key, 'Kaupverð er ekki eins á öllum línum samnings' AS message,
            jsonb_build_object('prices', array_agg(DISTINCT price_isk)) AS detail
          FROM staging.hms_transactions WHERE valid GROUP BY faerslunumer HAVING count(DISTINCT price_isk) > 1`,
  },
  {
    code: "invalid_floor_area",
    description: "Flatarmál vantar, er núll eða ósennilegt (> 2.000 m² íbúð)",
    severity: "warning",
    entityType: "transaction_property",
    sql: `SELECT row_key AS key, CASE WHEN area_m2 IS NULL OR area_m2 <= 0 THEN 'Flatarmál vantar' ELSE 'Ósennilegt flatarmál: ' || area_m2 || ' m²' END AS message,
            jsonb_build_object('fastnum', fastnum, 'area_m2', area_m2, 'type', property_type) AS detail
          FROM core.transaction_properties
          WHERE property_type IN ('apartment', 'house') AND (area_m2 IS NULL OR area_m2 <= 0 OR (property_type = 'apartment' AND area_m2 > 2000))`,
  },
  {
    code: "suspicious_price_per_sqm",
    description:
      "Fermetraverð utan 50.000–3.000.000 kr. í annars nothæfri sölu",
    severity: "warning",
    entityType: "transaction",
    sql: `SELECT t.faerslunumer AS key, 'Fermetraverð ' || round(t.price_isk / p.area_m2) || ' kr./m²' AS message,
            jsonb_build_object('price_isk', t.price_isk, 'area_m2', p.area_m2, 'fastnum', p.fastnum) AS detail
          FROM core.transactions t JOIN core.transaction_properties p USING (faerslunumer)
          WHERE t.removed_batch_id IS NULL AND t.suitable_for_valuation AND p.area_m2 > 0
            AND (t.price_isk / p.area_m2 < 50000 OR t.price_isk / p.area_m2 > 3000000)`,
  },
  {
    code: "registered_before_contract",
    description: "Þinglýsing skráð á undan dagsetningu samnings",
    severity: "warning",
    entityType: "transaction",
    sql: `SELECT faerslunumer AS key, 'Þinglýst ' || registered_at::date || ' en samningur ' || contract_date AS message, NULL::jsonb AS detail
          FROM core.transactions WHERE removed_batch_id IS NULL AND registered_at::date < contract_date - 1`,
  },
  {
    code: "built_after_sale",
    description: "Byggingarár síðar en söluár",
    severity: "info",
    entityType: "transaction_property",
    sql: `SELECT p.row_key AS key, 'Byggt ' || p.built_year || ', selt ' || t.contract_date AS message, NULL::jsonb AS detail
          FROM core.transaction_properties p JOIN core.transactions t USING (faerslunumer)
          WHERE t.removed_batch_id IS NULL AND p.built_year > extract(year FROM t.contract_date) + 1`,
  },
  {
    code: "unit_code_changed",
    description:
      "FEPILOG eignar breyttist milli samninga (sögu þarf að túlka varlega)",
    severity: "info",
    entityType: "property_unit",
    sql: `SELECT fastnum AS key, 'Mismunandi merking: ' || string_agg(DISTINCT fepilog, ', ') AS message, NULL::jsonb AS detail
          FROM core.transaction_properties WHERE fepilog IS NOT NULL GROUP BY fastnum HAVING count(DISTINCT fepilog) > 1`,
  },
  {
    code: "unit_without_address",
    description: "Eign með staðfang (HEINUM) sem finnst ekki í staðfangaskrá",
    severity: "info",
    entityType: "property_unit",
    sql: `SELECT u.fastnum AS key, 'Staðfang ' || coalesce(u.heinum, '(vantar)') || ' finnst ekki' AS message,
            jsonb_build_object('address', u.address_text) AS detail
          FROM core.property_units u
          WHERE EXISTS (SELECT 1 FROM core.addresses)
            AND (u.heinum IS NULL OR NOT EXISTS (SELECT 1 FROM core.addresses a WHERE a.heinum = u.heinum))`,
  },
  {
    code: "address_location_ambiguous",
    description: "Hnit staðfangs ósamræmd (meira en 60 m á milli punkta)",
    severity: "info",
    entityType: "address",
    sql: `SELECT heinum AS key, street || ' ' || coalesce(house_number::text, '') || ': ' || point_count || ' punktar' AS message, NULL::jsonb AS detail
          FROM core.addresses WHERE removed_batch_id IS NULL AND location_status = 'ambiguous'`,
  },
  {
    code: "source_volume_change",
    description:
      "Fjöldi lína í heimild breyttist um meira en 5 % milli innlestra",
    severity: "warning",
    entityType: "source",
    sql: `SELECT source_code AS key, 'Línufjöldi ' || prev || ' → ' || cur AS message,
            jsonb_build_object('previous', prev, 'current', cur) AS detail
          FROM (SELECT source_code, row_count AS cur,
                  lag(row_count) OVER (PARTITION BY source_code ORDER BY batch_id) AS prev,
                  row_number() OVER (PARTITION BY source_code ORDER BY batch_id DESC) AS n
                FROM ops.import_batches WHERE status = 'loaded') b
          WHERE n = 1 AND prev IS NOT NULL AND prev > 0 AND abs(cur - prev)::numeric / prev > 0.05`,
  },
  {
    code: "stale_source",
    description: "Engin vel heppnuð keyrsla innan væntanlegs tíma",
    severity: "warning",
    entityType: "job",
    sql: `SELECT d.job_name AS key, 'Síðast heppnað: ' || coalesce(max(r.finished_at)::text, 'aldrei') AS message, NULL::jsonb AS detail
          FROM ops.job_definitions d
          LEFT JOIN ops.job_runs r ON r.job_name = d.job_name AND r.status IN ('succeeded', 'skipped') AND NOT r.dry_run
          WHERE d.enabled AND d.frequency <> 'on_demand'
          GROUP BY d.job_name, d.frequency
          HAVING coalesce(max(r.finished_at), '-infinity') < now() - CASE d.frequency
            WHEN 'every_3h' THEN interval '12 hours' WHEN 'daily' THEN interval '3 days'
            WHEN 'weekly' THEN interval '15 days' ELSE interval '45 days' END
            AND EXISTS (SELECT 1 FROM ops.job_runs x WHERE x.job_name = d.job_name AND x.finished_at IS NOT NULL)`,
  },
  {
    code: "renovation_conflict",
    description:
      "Misvísandi upplýsingar um framkvæmdir á sama byggingarhluta (neitun eftir verk, eða ártöl 3–7 árum á skjön)",
    severity: "warning",
    entityType: "renovation",
    sql: `SELECT target || '|' || component AS key,
            CASE WHEN denied THEN 'Verk sagt unnið en neitað síðar' ELSE 'Sama verk dagsett á mismunandi árum' END
              || ' (' || component || ', færslur ' || array_to_string(ids, ', ') || ')' AS message,
            jsonb_build_object('ids', ids, 'fastnum', fastnum, 'component', component) AS detail
          FROM (${CONFLICT_SQL}) c`,
  },
];

export async function registerChecks(
  db: import("pg").Pool,
  checks: Check[] = CHECKS,
) {
  for (const c of checks)
    await db.query(
      `INSERT INTO ops.data_quality_checks (check_code, description, severity, entity_type) VALUES ($1, $2, $3, $4)
       ON CONFLICT (check_code) DO UPDATE SET description = excluded.description, severity = excluded.severity, entity_type = excluded.entity_type`,
      [c.code, c.description, c.severity, c.entityType],
    );
}

export const qualityJob: Job = {
  name: "data_quality_checks",
  description:
    "Gagnagæðaprófanir: tvískráningar, ósennileg verð og flatarmál, dagsetningar, ótengd staðföng, breytingar á magni heimilda.",
  frequency: "daily",
  runOrder: 90,
  async run(ctx) {
    await registerChecks(ctx.db);
    const enabled = await ctx.db.query<{ check_code: string }>(
      "SELECT check_code FROM ops.data_quality_checks WHERE enabled",
    );
    const on = new Set(enabled.rows.map((r) => r.check_code));
    const results: Record<string, number> = {};
    for (const c of CHECKS) {
      if (!on.has(c.code)) continue;
      ctx.throwIfAborted();
      const client = await ctx.db.connect();
      try {
        await client.query("BEGIN");
        const found = await client.query<{
          key: string;
          message: string;
          detail: unknown;
        }>(`SELECT * FROM (${c.sql}) q ORDER BY key LIMIT ${LIMIT + 1}`);
        const rows = found.rows.slice(0, LIMIT);
        results[c.code] = found.rows.length > LIMIT ? -1 : rows.length;
        if (!ctx.dryRun) {
          await client.query(
            `INSERT INTO ops.data_quality_issues (check_code, entity_type, entity_key, message, detail, last_run_id)
             SELECT $1, $2, k, m, d::jsonb, $6 FROM unnest($3::text[], $4::text[], $5::text[]) AS u(k, m, d)
             ON CONFLICT (check_code, entity_type, entity_key) DO UPDATE SET message = excluded.message, detail = excluded.detail,
               last_detected_at = now(), last_run_id = excluded.last_run_id,
               status = CASE WHEN ops.data_quality_issues.status = 'accepted' THEN 'accepted' ELSE 'open' END,
               resolved_at = CASE WHEN ops.data_quality_issues.status = 'accepted' THEN ops.data_quality_issues.resolved_at END`,
            [
              c.code,
              c.entityType,
              rows.map((r) => r.key),
              rows.map((r) => r.message),
              rows.map((r) =>
                r.detail == null ? null : JSON.stringify(r.detail),
              ),
              ctx.runId,
            ],
          );
          // Only resolve when the full set was seen (not truncated by LIMIT).
          if (found.rows.length <= LIMIT)
            await client.query(
              `UPDATE ops.data_quality_issues SET status = 'resolved', resolved_at = now()
               WHERE check_code = $1 AND status = 'open' AND NOT (entity_key = ANY($2::text[]))`,
              [c.code, rows.map((r) => r.key)],
            );
        }
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK").catch(() => {});
        await ctx.log("error", `Prófun ${c.code} mistókst`, {
          error: (e as Error).message,
        });
        results[c.code] = -2;
      } finally {
        client.release();
      }
    }
    ctx.summary.checks = results;
    ctx.counts.extracted = Object.values(results)
      .filter((n) => n > 0)
      .reduce((a, b) => a + b, 0);
    await ctx.log("info", "Gagnagæðaprófunum lokið", results);
  },
};
