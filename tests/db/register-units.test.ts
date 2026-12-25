// The Reykjavík register (LUKR, D44) loads against PostgreSQL: one unit per
// fastanúmer, its staðfang, and homes Kaupskrá does not have added to the
// units the site values; only those. Synthetic rows.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type pg from "pg";
import { runJob, type Job } from "../../lib/etl/runner";
import type { LukrFeature } from "../../lib/etl/sources/lukr-units-parse";
import { loadKaupskra } from "../../lib/etl/sources/kaupskra";
import { loadLukrUnits } from "../../lib/etl/sources/lukr-units";
import { loadStadfangaskra } from "../../lib/etl/sources/stadfangaskra";
import { freshDatabase, kaupskraFile } from "./helpers";

let db: pg.Pool | null = null;
let features: LukrFeature[] = [];
let options: Record<string, unknown> = {};
const retrievedAt = "2026-12-25T10:00:00Z";
const lukr: Job = {
  name: "test_lukr_units",
  description: "test",
  source: "lukr_units",
  frequency: "weekly",
  async run(ctx) {
    const bytes = Buffer.from(JSON.stringify({ features }), "utf8");
    const r = await loadLukrUnits(
      ctx,
      { bytes, features, url: null, retrievedAt },
      { today: "2026-12-25", ...options },
    );
    return r.status === "skipped" ? { status: "skipped" } : undefined;
  },
};
const stadfong: Job = {
  name: "test_stadfangaskra",
  description: "test",
  source: "hms_stadfangaskra",
  frequency: "weekly",
  async run(ctx) {
    const header =
      "hnitnum,heinum,landnr,svfnr,postnr,heiti_nf,husnr,n_hnit_wgs84,e_hnit_wgs84,yfirfarid,teghnit";
    await loadStadfangaskra(ctx, {
      bytes: Buffer.from(
        [
          header,
          "1005,9000005,800005,0000,108,Prófunargata,5,64.13,-21.86,1,1",
          "1007,9000007,800007,0000,108,Prófunargata,7,64.1302,-21.8603,1,1",
        ].join("\n"),
        "utf8",
      ),
      url: null,
      retrievedAt,
    });
  },
};
const kaupskra: Job = {
  name: "test_kaupskra",
  description: "test",
  source: "hms_kaupskra",
  frequency: "daily",
  async run(ctx) {
    await loadKaupskra(
      ctx,
      {
        bytes: kaupskraFile([{ id: "1001", fastnum: "9100001" }]),
        url: null,
        retrievedAt,
      },
      { today: "2026-12-20" },
    );
  },
};

const space = (
  fastnum: number,
  extra: Record<string, unknown> = {},
  geometry = { x: -21.86, y: 64.13 },
): LukrFeature => ({
  attributes: {
    LANDNR: 800005,
    MHLNR: "01",
    HEITI: "Prófunargata",
    HNR: "5",
    HAED: "02",
    EIN: "1",
    FASTANUMER: fastnum,
    FNUM: 1,
    FJHERB: 4,
    GERD: "3",
    NOTKTEXTI: "Íbúð",
    EINFLM: 80,
    FASTEIGNAMAT: 60000,
    LODAMAT: 8000,
    BRUNABOTAMAT: 50000,
    BYGGAR: "1990",
    ...extra,
  },
  geometry,
});
const layer = [
  // Sold since 2006: Kaupskrá has it, the register only describes it.
  space(9100001, { HAED: "01" }),
  // Never sold: a flat with its storeroom.
  space(9100003, { HAED: "03" }),
  space(9100003, {
    HAED: "00",
    EIN: "4",
    NOTKTEXTI: "Geymsla",
    EINFLM: 6,
    FASTEIGNAMAT: 0,
    LODAMAT: 0,
  }),
  // A rental block let as one fasteign: not a home.
  space(9100004, { MHLNR: "02", EIN: "1" }),
  space(9100004, { MHLNR: "02", EIN: "2" }),
  space(9100004, { MHLNR: "02", EIN: "3" }),
  // A shop.
  space(9100005, { NOTKTEXTI: "Verslun", GERD: "5" }),
  // Number 7 on the same street, no staðfang at its own number in the
  // layer's spelling: placed at the nearest staðfang of the street.
  space(9100006, { LANDNR: 999999, HNR: "7B" }, { x: -21.8602, y: 64.1301 }),
];
const load = (f: LukrFeature[], o: Record<string, unknown> = {}) => {
  features = f;
  options = o;
  return runJob(lukr, { trigger: "manual" }, db!);
};
const rows = async <T extends pg.QueryResultRow>(sql: string) =>
  (await db!.query<T>(sql)).rows;

before(async () => {
  db = await freshDatabase([lukr, stadfong, kaupskra]);
  if (!db) return;
  await runJob(stadfong, { trigger: "manual" }, db);
  await runJob(kaupskra, { trigger: "manual" }, db);
});
after(async () => {
  await db?.end();
});

test("the register gives one unit per fastanúmer and adds only unsold homes", async (t) => {
  if (!db) return t.skip("no database");
  const run = await load(layer);
  assert.equal(run.status, "succeeded");
  const units = await rows<{
    fastnum: string;
    area_m2: string;
    rooms: number;
    fasteignamat_isk: string;
    home_spaces: number;
    property_type: string;
    heinum: string | null;
    heinum_method: string | null;
  }>(
    `SELECT fastnum, area_m2, rooms, fasteignamat_isk, home_spaces, property_type, heinum, heinum_method
     FROM core.register_units WHERE removed_batch_id IS NULL ORDER BY fastnum`,
  );
  assert.deepEqual(
    units.map((u) => [
      u.fastnum,
      u.property_type,
      u.home_spaces,
      u.heinum_method,
    ]),
    [
      ["9100001", "apartment", 1, "exact"],
      ["9100003", "apartment", 1, "exact"],
      ["9100004", "apartment", 3, "exact"],
      ["9100005", "other", 0, "exact"],
      ["9100006", "apartment", 1, "nearest"],
    ],
  );
  const flat = units.find((u) => u.fastnum === "9100003")!;
  assert.equal(Number(flat.area_m2), 86);
  assert.equal(flat.rooms, 3);
  assert.equal(Number(flat.fasteignamat_isk), 68_000_000);
  // Homes Kaupskrá lacks, at their staðfang; never the block or the shop.
  const homes = await rows<{
    fastnum: string;
    address_text: string;
    postcode: string;
    fepilog: string;
    area_m2: string;
  }>(
    `SELECT fastnum, address_text, postcode, fepilog, area_m2 FROM core.property_units
     WHERE attributes_source = 'register' ORDER BY fastnum`,
  );
  assert.deepEqual(
    homes.map((h) => [h.fastnum, h.address_text, h.postcode, h.fepilog]),
    [
      ["9100003", "Prófunargata 5", "108", "010301"],
      ["9100006", "Prófunargata 7", "108", "010201"],
    ],
  );
  // The Kaupskrá unit keeps Kaupskrá's facts.
  const sold = await rows<{ attributes_source: string; area_m2: string }>(
    "SELECT attributes_source, area_m2 FROM core.property_units WHERE fastnum = '9100001'",
  );
  assert.deepEqual(sold, [{ attributes_source: "kaupskra", area_m2: 82.4 }]);
  const checks = await rows<{ check_code: string; passed: boolean }>(
    `SELECT check_code, passed FROM ops.reconciliation_results
     WHERE check_code IN ('homes_vs_units', 'units_vs_core') ORDER BY check_code`,
  );
  assert.deepEqual(checks, [
    { check_code: "homes_vs_units", passed: true },
    { check_code: "units_vs_core", passed: true },
  ]);
  // Too few units overlap Kaupskrá to tell the assessment year.
  const years = await rows<{ assessment_year: number | null }>(
    "SELECT DISTINCT assessment_year FROM core.register_units",
  );
  assert.deepEqual(years, [{ assessment_year: null }]);
});

test("the same layer again changes nothing", async (t) => {
  if (!db) return t.skip("no database");
  const run = await load(layer);
  assert.equal(run.status, "skipped");
});

test("a home that leaves the layer leaves the units unless something refers to it", async (t) => {
  if (!db) return t.skip("no database");
  // A watched home stays; the unwatched one goes.
  await db.query(
    `INSERT INTO app.users (email, password_hash) VALUES ('test@example.invalid', 'x')`,
  );
  await db.query(
    `INSERT INTO app.watchlist_items (user_id, target_type, target_key)
     SELECT user_id, 'property', '9100006' FROM app.users`,
  );
  const fewer = layer.filter(
    (f) =>
      f.attributes.FASTANUMER !== 9100003 &&
      f.attributes.FASTANUMER !== 9100006,
  );
  const refused = await load(fewer);
  assert.equal(refused.status, "failed");
  const run = await load(fewer, { allowMassRemoval: true });
  assert.equal(run.status, "succeeded");
  const homes = await rows<{ fastnum: string }>(
    "SELECT fastnum FROM core.property_units WHERE attributes_source = 'register' ORDER BY fastnum",
  );
  assert.deepEqual(homes, [{ fastnum: "9100006" }]);
  const removed = await rows<{ fastnum: string }>(
    "SELECT fastnum FROM core.register_units WHERE removed_batch_id IS NOT NULL ORDER BY fastnum",
  );
  assert.deepEqual(removed, [{ fastnum: "9100003" }, { fastnum: "9100006" }]);
});
