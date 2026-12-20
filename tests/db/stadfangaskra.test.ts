// Staðfangaskrá loads against PostgreSQL: rejected rows are kept with reasons
// and resolved when a later file no longer contains them. Synthetic rows.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import { runJob, type Job } from "../../lib/etl/runner";
import { loadStadfangaskra } from "../../lib/etl/sources/stadfangaskra";
import { freshDatabase } from "./helpers";

let db: pg.Pool | null = null;
let next: Buffer | null = null;
const job: Job = {
  name: "test_stadfangaskra",
  description: "test",
  source: "hms_stadfangaskra",
  frequency: "weekly",
  async run(ctx) {
    await loadStadfangaskra(ctx, {
      bytes: next!,
      url: null,
      retrievedAt: new Date().toISOString(),
    });
  },
};
const HEADER =
  "hnitnum,heinum,landnr,svfnr,postnr,heiti_nf,husnr,n_hnit_wgs84,e_hnit_wgs84,yfirfarid,teghnit";
const row = (hnitnum: string, house: number) =>
  `${hnitnum},${9000000 + house},${800000 + house},0000,108,Prófunargata,${house},64.13,-21.86,1,1`;
const load = (rows: string[]) => {
  next = Buffer.from([HEADER, ...rows].join("\n"), "utf8");
  return runJob(job, { trigger: "manual" }, db!);
};
const open = async () =>
  (
    await db!.query<{ record_key: string; reasons: string[] }>(
      "SELECT record_key, reasons FROM ops.rejected_records WHERE source_code = 'hms_stadfangaskra' AND status = 'open'",
    )
  ).rows;

before(async () => {
  db = await freshDatabase([job]);
});
after(async () => {
  await db?.end();
});

test("rejections are recorded with reasons and resolved when they no longer occur", async (t) => {
  if (!db) return t.skip("no database");
  const first = await load([row("1001", 1), row("x2", 2), row("1003", 3)]);
  assert.equal(first.status, "succeeded");
  assert.deepEqual(await open(), [
    { record_key: "row:1", reasons: ["invalid_hnitnum"] },
  ]);
  const second = await load([row("1001", 1), row("1002", 2), row("1003", 3)]);
  assert.equal(second.status, "succeeded");
  assert.deepEqual(await open(), []);
  const resolved = await db.query(
    "SELECT status, resolved_at FROM ops.rejected_records WHERE source_code = 'hms_stadfangaskra'",
  );
  assert.equal(resolved.rows[0].status, "reprocessed");
  assert.ok(resolved.rows[0].resolved_at);
});
