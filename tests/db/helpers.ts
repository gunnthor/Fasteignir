// Integration-test database: a separate database whose name must end in
// "_test". It is recreated from the migrations for every test file, so the
// development and production databases are never touched.
import pg from "pg";
import { loadMigrations, migrate } from "../../lib/db/migrate";
import { syncJobDefinitions, type Job } from "../../lib/etl/runner";

export function testUrl() {
  const explicit = process.env.TEST_DATABASE_URL;
  if (explicit) return explicit;
  const base = process.env.DATABASE_URL;
  if (!base) return null;
  const u = new URL(base);
  u.pathname = "/fasteign_test";
  return u.toString();
}

export async function freshDatabase(jobs: Job[] = []) {
  const url = testUrl();
  if (!url) return null;
  const u = new URL(url);
  const name = u.pathname.slice(1);
  if (!/_test$/u.test(name))
    throw Error(
      `Refusing to reset ${name}: test database names must end in _test`,
    );
  const admin = new URL(url);
  admin.pathname = "/postgres";
  const a = new pg.Client({ connectionString: admin.toString() });
  try {
    await a.connect();
  } catch {
    return null; // no database server: integration tests are skipped
  }
  await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await a.query(`CREATE DATABASE ${name}`);
  await a.end();
  const pool = new pg.Pool({ connectionString: url, max: 4 });
  const client = await pool.connect();
  try {
    await migrate(client, await loadMigrations());
  } finally {
    client.release();
  }
  await syncJobDefinitions(jobs, pool);
  return pool;
}

// Windows-1252 Kaupskrá CSV like the real file (semicolons, CRLF).
export const HEADER =
  "FAERSLUNUMER;EMNR;SKJALANUMER;FASTNUM;HEIMILISFANG;POSTNR;HEINUM;SVFN;SVEITARFELAG;UTGDAG;THINGLYSTDAGS;KAUPVERD;FASTEIGNAMAT;FASTEIGNAMAT_GILDANDI;FYRIRHUGAD_FASTEIGNAMAT;BRUNABOTAMAT_GILDANDI;BYGGAR;FEPILOG;EINFLM;LOD_FLM;LOD_FLMEIN;FJHERB;TEGUND;FULLBUID;ONOTHAEFUR_SAMNINGUR";

export type Row = Partial<Record<string, string>> & {
  id: string;
  fastnum: string;
};
export function kaupskraRow(r: Row) {
  const v = {
    FAERSLUNUMER: r.id,
    EMNR: r.emnr ?? "411",
    SKJALANUMER: r.doc ?? `T-${r.id}/2026`,
    FASTNUM: r.fastnum,
    HEIMILISFANG: r.address ?? "Prófunargata 5",
    POSTNR: r.postcode ?? "108",
    HEINUM: r.heinum ?? "9000005",
    SVFN: "0000",
    SVEITARFELAG: "Reykjavíkurborg            ",
    UTGDAG: `${r.date ?? "2026-05-01"} 00:00:00.0`,
    THINGLYSTDAGS: `${r.registered ?? "2026-05-08"} 09:00:00.0`,
    KAUPVERD: r.price ?? "80000",
    FASTEIGNAMAT: r.assessment ?? "70000",
    FASTEIGNAMAT_GILDANDI: r.matNow ?? "75000",
    FYRIRHUGAD_FASTEIGNAMAT: r.matNext ?? "78000",
    BRUNABOTAMAT_GILDANDI: r.fire ?? "60000",
    BYGGAR: r.built ?? "1966",
    FEPILOG: r.fepilog ?? "010201",
    EINFLM: r.area ?? "82.4",
    LOD_FLM: "",
    LOD_FLMEIN: "",
    FJHERB: r.rooms ?? "3",
    TEGUND: r.type ?? "Fjölbýli",
    FULLBUID: r.complete ?? "1",
    ONOTHAEFUR_SAMNINGUR: r.unsuitable ?? "0",
  };
  return Object.values(v).join(";");
}
export function kaupskraFile(rows: Row[], header = HEADER) {
  const text = [header, ...rows.map(kaupskraRow)].join("\r\n") + "\r\n";
  const bytes = Buffer.alloc(text.length);
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    // Windows-1252 covers the Icelandic letters at their Latin-1 code points.
    bytes[i] = c < 256 ? c : 63;
  }
  return bytes;
}
