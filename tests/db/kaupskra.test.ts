// Integration tests for the Kaupskrá pipeline against PostgreSQL.
// Skipped when no database server is reachable (see tests/db/helpers.ts).
// All rows are synthetic test data.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import { loadKaupskra } from "../../lib/etl/sources/kaupskra";
import { retryFailed, runJob, type Job } from "../../lib/etl/runner";
import { freshDatabase, HEADER, kaupskraFile, type Row } from "./helpers";

let db: pg.Pool | null = null;
let next: { bytes: Buffer; options?: Record<string, unknown> } | null = null;
const job: Job = {
  name: "test_kaupskra",
  description: "test",
  source: "hms_kaupskra",
  frequency: "daily",
  async run(ctx) {
    const r = await loadKaupskra(
      ctx,
      { bytes: next!.bytes, url: null, retrievedAt: new Date().toISOString() },
      { today: "2026-12-20", ...next!.options },
    );
    return r.status === "skipped" ? { status: "skipped" } : undefined;
  },
};
const load = (
  rows: Row[],
  options?: Record<string, unknown>,
  header?: string,
) => {
  next = { bytes: kaupskraFile(rows, header), options };
  return runJob(job, { trigger: "manual" }, db!);
};
const one = async <T extends pg.QueryResultRow>(
  sql: string,
  params: unknown[] = [],
) => (await db!.query<T>(sql, params)).rows[0];

before(async () => {
  db = await freshDatabase([job]);
});
after(async () => {
  await db?.end();
});

const base: Row[] = [
  {
    id: "1001",
    fastnum: "9100001",
    fepilog: "010101",
    area: "82.4",
    price: "80000",
  },
  {
    id: "1002",
    fastnum: "9100002",
    fepilog: "010201",
    area: "82.4",
    price: "84000",
    date: "2026-06-02",
    registered: "2026-06-10",
  },
  // A bundle: one agreement, apartment + garage, price covers both.
  { id: "1003", fastnum: "9100003", fepilog: "010202", price: "95000" },
  {
    id: "1003",
    fastnum: "9100007",
    fepilog: "020001",
    type: "Bílskúr",
    area: "24",
    price: "95000",
  },
  // HMS marked unsuitable.
  { id: "1004", fastnum: "9100004", heinum: "9000007", unsuitable: "1" },
];

test(
  "initial import loads raw, staging and core and reconciles",
  { skip: !process.env.DATABASE_URL && !process.env.TEST_DATABASE_URL },
  async (t) => {
    if (!db) return t.skip("no database");
    const r = await load(base);
    assert.equal(r.status, "succeeded", r.error ?? "");
    assert.equal(r.counts.inserted, 5);
    assert.equal(
      (await one<{ n: number }>("SELECT count(*)::int n FROM raw.hms_kaupskra"))
        .n,
      5,
    );
    assert.equal(
      (
        await one<{ n: number }>(
          "SELECT count(*)::int n FROM core.transactions",
        )
      ).n,
      4,
    );
    const bundle = await one<{
      property_count: number;
      price_isk: number;
      suitable_for_valuation: boolean;
      exclusion_reasons: string[];
    }>(
      "SELECT property_count, price_isk, suitable_for_valuation, exclusion_reasons FROM core.transactions WHERE faerslunumer = '1003'",
    );
    assert.equal(bundle.property_count, 2);
    assert.equal(bundle.price_isk, 95_000_000); // thousands of ISK → ISK
    assert.equal(bundle.suitable_for_valuation, false);
    assert.ok(bundle.exclusion_reasons.includes("bundle"));
    assert.ok(bundle.exclusion_reasons.includes("non_residential"));
    const unsuitable = await one<{ exclusion_reasons: string[] }>(
      "SELECT exclusion_reasons FROM core.transactions WHERE faerslunumer = '1004'",
    );
    assert.deepEqual(unsuitable.exclusion_reasons, ["hms_unsuitable"]);
    assert.equal(
      (
        await one<{ s: boolean }>(
          "SELECT suitable_for_valuation s FROM core.transactions WHERE faerslunumer = '1001'",
        )
      ).s,
      true,
    );
    const unit = await one<{
      floor_code: string;
      position_code: string;
      matshluti: string;
    }>("SELECT * FROM core.property_units WHERE fastnum = '9100002'");
    assert.deepEqual(
      [unit.matshluti, unit.floor_code, unit.position_code],
      ["01", "02", "01"],
    );
    const mat = await one<{ value_isk: number }>(
      "SELECT value_isk FROM core.property_assessments WHERE fastnum = '9100001' AND kind = 'fasteignamat' AND ended_batch_id IS NULL",
    );
    assert.equal(mat.value_isk, 75_000_000);
    const rec = await db.query<{ passed: boolean }>(
      "SELECT passed FROM ops.reconciliation_results WHERE run_id = $1",
      [r.runId],
    );
    assert.equal(rec.rowCount, 3);
    assert.ok(rec.rows.every((x) => x.passed));
    const wm = await one<{ value: string }>(
      "SELECT value FROM ops.source_watermarks WHERE source_code = 'hms_kaupskra' AND watermark_key = 'max_registered_at'",
    );
    assert.match(wm.value, /^2026-06-10/u);
  },
);

test("loading the identical file again is a no-op", async (t) => {
  if (!db) return t.skip("no database");
  const r = await load(base);
  assert.equal(r.status, "skipped");
  assert.equal(
    (
      await one<{ n: number }>(
        "SELECT count(*)::int n FROM ops.import_batches WHERE status = 'loaded'",
      )
    ).n,
    1,
  );
});

test("incremental load versions changed rows, adds new ones and ends removed ones", async (t) => {
  if (!db) return t.skip("no database");
  const changed = base
    .map((r) => (r.id === "1002" ? { ...r, price: "83000" } : r))
    .filter((r) => r.id !== "1004");
  // Register revision only (annual assessment): must not version the row.
  changed[0] = { ...changed[0], matNow: "76000" };
  const r = await load(
    [
      ...changed,
      {
        id: "1005",
        fastnum: "9100005",
        heinum: "9000007",
        fepilog: "010201",
        area: "95",
        price: "99000",
      },
    ],
    { minShareOfPrevious: 0.5 },
  );
  assert.equal(r.status, "succeeded", r.error ?? "");
  assert.deepEqual(
    [r.counts.inserted, r.counts.updated, r.counts.removed, r.counts.unchanged],
    [1, 1, 1, 3],
  );
  const versions = await db.query<{
    version: number;
    end_reason: string | null;
  }>(
    "SELECT version, end_reason FROM raw.hms_kaupskra WHERE row_key = '1002|9100002' ORDER BY version",
  );
  assert.deepEqual(
    versions.rows.map((v) => [v.version, v.end_reason]),
    [
      [1, "changed"],
      [2, null],
    ],
  );
  assert.equal(
    (
      await one<{ n: number }>(
        "SELECT count(*)::int n FROM raw.hms_kaupskra WHERE row_key = '1001|9100001'",
      )
    ).n,
    1,
  );
  assert.equal(
    (
      await one<{ p: number }>(
        "SELECT price_isk p FROM core.transactions WHERE faerslunumer = '1002'",
      )
    ).p,
    83_000_000,
  );
  // The removed agreement stays in core, flagged, never deleted.
  assert.notEqual(
    (
      await one<{ b: number | null }>(
        "SELECT removed_batch_id b FROM core.transactions WHERE faerslunumer = '1004'",
      )
    ).b,
    null,
  );
  // Assessment history: the old value ended, the new one is current.
  const mats = await db.query<{ value_isk: number; ended: boolean }>(
    "SELECT value_isk, ended_batch_id IS NOT NULL ended FROM core.property_assessments WHERE fastnum = '9100001' AND kind = 'fasteignamat' ORDER BY first_batch_id",
  );
  assert.deepEqual(
    mats.rows.map((m) => [m.value_isk, m.ended]),
    [
      [75_000_000, true],
      [76_000_000, false],
    ],
  );
});

test("a removed row that returns becomes a new version (restored)", async (t) => {
  if (!db) return t.skip("no database");
  const rows = base.map((r) =>
    r.id === "1002" ? { ...r, price: "83000" } : r,
  );
  rows[0] = { ...rows[0], matNow: "76000" };
  const r = await load([
    ...rows,
    {
      id: "1005",
      fastnum: "9100005",
      heinum: "9000007",
      fepilog: "010201",
      area: "95",
      price: "99000",
    },
  ]);
  assert.equal(r.status, "succeeded", r.error ?? "");
  const v = await db.query<{ version: number }>(
    "SELECT version FROM raw.hms_kaupskra WHERE row_key = '1004|9100004' ORDER BY version",
  );
  assert.deepEqual(
    v.rows.map((x) => x.version),
    [1, 2],
  );
  assert.equal(
    (
      await one<{ b: number | null }>(
        "SELECT removed_batch_id b FROM core.transactions WHERE faerslunumer = '1004'",
      )
    ).b,
    null,
  );
});

test("an unexpectedly small file is refused and nothing is marked removed", async (t) => {
  if (!db) return t.skip("no database");
  const before = await one<{ v: string }>(
    "SELECT value v FROM ops.source_watermarks WHERE source_code = 'hms_kaupskra' AND watermark_key = 'content_sha256'",
  );
  const r = await load(base.slice(0, 1));
  assert.equal(r.status, "failed");
  assert.match(r.error ?? "", /allow-mass-removal/u);
  assert.equal(
    (
      await one<{ n: number }>(
        "SELECT count(*)::int n FROM raw.hms_kaupskra WHERE end_reason = 'removed' AND ended_batch_id IS NOT NULL AND row_key <> '1004|9100004'",
      )
    ).n,
    0,
  );
  const afterWm = await one<{ v: string }>(
    "SELECT value v FROM ops.source_watermarks WHERE source_code = 'hms_kaupskra' AND watermark_key = 'content_sha256'",
  );
  assert.equal(
    afterWm.v,
    before.v,
    "watermark must not advance after a failed import",
  );
});

test("a schema change that drops a required column fails without changes", async (t) => {
  if (!db) return t.skip("no database");
  const rawBefore = await one<{ n: number }>(
    "SELECT count(*)::int n FROM raw.hms_kaupskra",
  );
  const header = HEADER.replace(";KAUPVERD", ";VERD");
  const r = await load(base, {}, header);
  assert.equal(r.status, "failed");
  assert.match(r.error ?? "", /kaupverd/u);
  assert.equal(
    (await one<{ n: number }>("SELECT count(*)::int n FROM raw.hms_kaupskra"))
      .n,
    rawBefore.n,
  );
});

test("structurally invalid rows are kept as rejections with reasons", async (t) => {
  if (!db) return t.skip("no database");
  const rows = [
    ...base,
    {
      id: "1006",
      fastnum: "9100006",
      date: "2027-01-05",
      registered: "2027-01-06",
    },
    { id: "1007", fastnum: "12AB" },
  ];
  const r = await load(rows);
  assert.equal(r.status, "succeeded", r.error ?? "");
  assert.equal(r.counts.rejected, 2);
  const rej = await db.query<{ record_key: string; reasons: string[] }>(
    "SELECT record_key, reasons FROM ops.rejected_records WHERE status = 'open' ORDER BY record_key",
  );
  assert.deepEqual(
    rej.rows.map((x) => [x.record_key, x.reasons[0]]),
    [
      ["1006|9100006", "future_contract_date"],
      ["1007|12AB", "invalid_fastnum"],
    ],
  );
  // A rejected row is not in core.
  assert.equal(
    (
      await one<{ n: number }>(
        "SELECT count(*)::int n FROM core.transactions WHERE faerslunumer IN ('1006','1007')",
      )
    ).n,
    0,
  );
});

test("a dry run reports counts but changes nothing", async (t) => {
  if (!db) return t.skip("no database");
  const n = await one<{ n: number }>(
    "SELECT count(*)::int n FROM raw.hms_kaupskra",
  );
  next = {
    bytes: kaupskraFile([...base, { id: "1010", fastnum: "9100010" }]),
    options: { minShareOfPrevious: 0.5 },
  };
  const r = await runJob(job, { trigger: "manual", dryRun: true }, db);
  assert.equal(r.status, "succeeded", r.error ?? "");
  assert.equal(r.counts.inserted, 1);
  assert.equal(
    (await one<{ n: number }>("SELECT count(*)::int n FROM raw.hms_kaupskra"))
      .n,
    n.n,
  );
});

test("a job that is already running is not started twice", async (t) => {
  if (!db) return t.skip("no database");
  const holder = await db.connect();
  await holder.query(
    "SELECT pg_advisory_lock(hashtext('fasteign-job:test_kaupskra'))",
  );
  try {
    const r = await load(base);
    assert.equal(r.status, "locked");
  } finally {
    await holder.query(
      "SELECT pg_advisory_unlock(hashtext('fasteign-job:test_kaupskra'))",
    );
    holder.release();
  }
});

test("failed runs are retried with backoff up to the attempt limit", async (t) => {
  if (!db) return t.skip("no database");
  next = { bytes: kaupskraFile(base, HEADER.replace(";KAUPVERD", ";X")) };
  const failed = await runJob(job, { trigger: "schedule" }, db);
  assert.equal(failed.status, "failed");
  // Too early: nothing retried.
  assert.equal((await retryFailed([job], db, new Date())).length, 0);
  // After the backoff the retry runs (and fails again with the same file).
  const later = new Date(Date.now() + 6 * 60_000);
  const retried = await retryFailed([job], db, later);
  assert.equal(retried.length, 1);
  assert.equal(
    (
      await one<{ attempt: number; trigger: string }>(
        "SELECT attempt, trigger FROM ops.job_runs WHERE run_id = $1",
        [retried[0].runId],
      )
    ).attempt,
    2,
  );
  // Third attempt allowed after a longer wait, then the limit (3) stops it.
  assert.equal(
    (await retryFailed([job], db, new Date(Date.now() + 8 * 60_000))).length,
    0,
  );
  assert.equal(
    (await retryFailed([job], db, new Date(Date.now() + 30 * 60_000))).length,
    1,
  );
  assert.equal(
    (await retryFailed([job], db, new Date(Date.now() + 120 * 60_000))).length,
    0,
  );
});
