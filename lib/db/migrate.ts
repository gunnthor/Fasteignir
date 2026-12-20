// Forward-only SQL migrations from db/migrations/NNNN_name.sql.
// Each file runs in its own transaction under an advisory lock; applied files
// are recorded with a SHA-256 checksum and must never be edited afterwards.
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type pg from "pg";

const LOCK = 727_001; // arbitrary, project-specific advisory lock id
const FILE = /^(\d{4})_[a-z0-9_]+\.sql$/;

export type Migration = {
  version: string;
  name: string;
  sql: string;
  checksum: string;
};

export async function loadMigrations(
  dir = path.join(process.cwd(), "db", "migrations"),
): Promise<Migration[]> {
  const files = (await readdir(dir)).filter((f) => FILE.test(f)).sort();
  const seen = new Set<string>();
  const out: Migration[] = [];
  for (const name of files) {
    const version = FILE.exec(name)![1];
    if (seen.has(version))
      throw Error(`Duplicate migration version ${version}`);
    seen.add(version);
    // Normalize line endings so a CRLF checkout has the same checksum.
    const sql = (await readFile(path.join(dir, name), "utf8")).replace(
      /\r\n/g,
      "\n",
    );
    out.push({
      version,
      name,
      sql,
      checksum: createHash("sha256").update(sql).digest("hex"),
    });
  }
  return out;
}

export type MigrationStatus = {
  version: string;
  name: string;
  state: "applied" | "pending" | "modified";
  appliedAt?: string;
};

async function ensureTable(client: pg.ClientBase) {
  await client.query("CREATE SCHEMA IF NOT EXISTS ops");
  await client.query(`CREATE TABLE IF NOT EXISTS ops.schema_migrations (
    version text PRIMARY KEY,
    name text NOT NULL,
    checksum text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now(),
    duration_ms integer NOT NULL
  )`);
}

export async function migrationStatus(
  client: pg.ClientBase,
  migrations: Migration[],
): Promise<MigrationStatus[]> {
  await ensureTable(client);
  const { rows } = await client.query<{
    version: string;
    checksum: string;
    applied_at: string;
  }>("SELECT version, checksum, applied_at FROM ops.schema_migrations");
  const applied = new Map(rows.map((r) => [r.version, r]));
  return migrations.map((m) => {
    const a = applied.get(m.version);
    return {
      version: m.version,
      name: m.name,
      state: !a
        ? "pending"
        : a.checksum === m.checksum
          ? "applied"
          : "modified",
      appliedAt: a?.applied_at,
    };
  });
}

export async function migrate(
  client: pg.ClientBase,
  migrations: Migration[],
  log: (msg: string) => void = () => {},
) {
  await client.query("SELECT pg_advisory_lock($1)", [LOCK]);
  try {
    const status = await migrationStatus(client, migrations);
    const modified = status.filter((s) => s.state === "modified");
    if (modified.length)
      throw Error(
        `Applied migrations were edited: ${modified.map((m) => m.name).join(", ")}. Add a new migration instead.`,
      );
    const applied: string[] = [];
    for (const m of migrations) {
      if (status.find((s) => s.version === m.version)?.state === "applied")
        continue;
      const started = Date.now();
      await client.query("BEGIN");
      try {
        await client.query(m.sql);
        await client.query(
          "INSERT INTO ops.schema_migrations (version, name, checksum, duration_ms) VALUES ($1, $2, $3, $4)",
          [m.version, m.name, m.checksum, Date.now() - started],
        );
        await client.query("COMMIT");
      } catch (e) {
        await client.query("ROLLBACK");
        throw Error(`Migration ${m.name} failed: ${(e as Error).message}`);
      }
      log(`applied ${m.name} (${Date.now() - started} ms)`);
      applied.push(m.name);
    }
    return applied;
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [LOCK]);
  }
}
