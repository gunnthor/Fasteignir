// The postcode scope at import (lib/etl/scope.ts): rows outside it are not
// loaded, stored rows that fall outside it end as 'out_of_scope', bundles are
// kept whole, and a scope change reloads a file that was already loaded.
// All rows are synthetic test data.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import { runJob, type Job } from "../../lib/etl/runner";
import { parseScope, type PostcodeScope } from "../../lib/etl/scope";
import { loadKaupskra } from "../../lib/etl/sources/kaupskra";
import { freshDatabase, kaupskraFile, type Row } from "./helpers";

const skip = !process.env.DATABASE_URL && !process.env.TEST_DATABASE_URL;
let db: pg.Pool | null = null;
let next: { bytes: Buffer; scope: PostcodeScope } | null = null;
const job: Job = {
  name: "test_scope_kaupskra",
  description: "test",
  source: "hms_kaupskra",
  frequency: "daily",
  async run(ctx) {
    const r = await loadKaupskra(
      ctx,
      { bytes: next!.bytes, url: null, retrievedAt: new Date().toISOString() },
      { today: "2026-12-20", scope: next!.scope },
    );
    return r.status === "skipped" ? { status: "skipped" } : undefined;
  },
};
const rows: Row[] = [
  { id: "2001", fastnum: "9200001", postcode: "108" },
  { id: "2002", fastnum: "9200002", postcode: "230" }, // Reykjanesbær
  { id: "2003", fastnum: "9200003", postcode: "270" },
  { id: "2004", fastnum: "9200004", postcode: "600" }, // Akureyri
  // One agreement in two postcodes: kept whole because one is in scope.
  { id: "2005", fastnum: "9200005", postcode: "220", fepilog: "010101" },
  { id: "2005", fastnum: "9200006", postcode: "240", fepilog: "010102" },
];
const bytes = kaupskraFile(rows);
const run = async (spec: string) => {
  next = { bytes, scope: parseScope(spec) };
  return runJob(job, { trigger: "manual" }, db!);
};
const q = async <T extends pg.QueryResultRow>(sql: string) =>
  (await db!.query<T>(sql)).rows;

before(async () => {
  db = await freshDatabase([job]);
});
after(async () => {
  await db?.end();
});

test(
  "a nationwide load, then a narrower scope ends the rest as out of scope",
  { skip },
  async () => {
    assert.equal((await run("all")).status, "succeeded");
    assert.equal(
      (
        await q<{ n: number }>(
          "SELECT count(*)::int n FROM core.transactions WHERE removed_batch_id IS NULL",
        )
      )[0].n,
      5,
    );

    // Same file, new scope: loaded again, not skipped as "same file".
    const r = await run("101-229,270-271");
    assert.equal(r.status, "succeeded");
    const ended = await q<{ row_key: string; end_reason: string }>(
      "SELECT row_key, end_reason FROM raw.hms_kaupskra WHERE ended_batch_id IS NOT NULL ORDER BY row_key",
    );
    assert.deepEqual(ended, [
      { row_key: "2002|9200002", end_reason: "out_of_scope" },
      { row_key: "2004|9200004", end_reason: "out_of_scope" },
    ]);
    const present = await q<{ faerslunumer: string }>(
      "SELECT faerslunumer::text FROM core.transactions WHERE removed_batch_id IS NULL ORDER BY 1",
    );
    assert.deepEqual(
      present.map((p) => p.faerslunumer),
      ["2001", "2003", "2005"],
    );
    const bundle = await q<{ n: number }>(
      "SELECT count(*)::int n FROM core.transaction_properties WHERE faerslunumer = '2005'",
    );
    assert.equal(bundle[0].n, 2);
    const checks = await q<{ passed: boolean }>(
      `SELECT passed FROM ops.reconciliation_results WHERE batch_id = (SELECT max(batch_id) FROM ops.import_batches)`,
    );
    assert.ok(checks.length > 0 && checks.every((c) => c.passed));
    const summary = await q<{ s: { scope: Record<string, unknown> } }>(
      "SELECT summary AS s FROM ops.job_runs ORDER BY run_id DESC LIMIT 1",
    );
    assert.deepEqual(summary[0].s.scope, {
      postcodes: "101-229,270-271",
      rowsInScope: 4,
      rowsOutOfScope: 2,
    });

    // Same file and scope again: skipped.
    assert.equal((await run("101-229,270-271")).status, "skipped");
  },
);
