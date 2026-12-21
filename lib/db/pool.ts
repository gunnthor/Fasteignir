// PostgreSQL connection pool shared by the worker, scripts and (server-only)
// route handlers. Configured by DATABASE_URL; the website uses the restricted
// fasteign_web role, the worker the owner role (docs/HETZNER_DEPLOYMENT.md).
import pg from "pg";

// Return dates and timestamps as strings: no implicit local-time conversion.
pg.types.setTypeParser(1082, (v) => v); // date
pg.types.setTypeParser(1114, (v) => v); // timestamp without time zone
pg.types.setTypeParser(1184, (v) => new Date(v).toISOString()); // timestamptz
// bigint: ISK amounts fit safely in a double up to 9e15.
pg.types.setTypeParser(20, (v) => {
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw Error(`bigint out of range: ${v}`);
  return n;
});
pg.types.setTypeParser(1700, (v) => Number(v)); // numeric

let pool: pg.Pool | null = null;

export const databaseConfigured = () => Boolean(process.env.DATABASE_URL);

export function getPool(): pg.Pool {
  if (pool) return pool;
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) throw Error("DATABASE_URL is not set");
  pool = new pg.Pool({
    connectionString,
    max: Number(process.env.DATABASE_POOL_MAX) || 5,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 10_000,
    application_name: process.env.DATABASE_APP_NAME || "fasteign",
    // A runaway query must not hold the small shared server.
    statement_timeout: Number(process.env.DATABASE_STATEMENT_TIMEOUT_MS) || 0,
    // JIT compilation cost seconds on the search's correlated subqueries
    // (their estimates are inflated) and saved nothing measurable (D30).
    // DATABASE_JIT=on restores the server default.
    ...(process.env.DATABASE_JIT === "on" ? {} : { options: "-c jit=off" }),
  });
  pool.on("error", (e) =>
    console.error(
      JSON.stringify({
        level: "error",
        msg: "pg pool error",
        error: e.message,
      }),
    ),
  );
  return pool;
}

export async function closePool() {
  const p = pool;
  pool = null;
  if (p) await p.end();
}

export type Queryable = Pick<pg.PoolClient, "query">;

// Runs fn in one transaction on a dedicated client.
export async function withTransaction<T>(
  fn: (client: pg.PoolClient) => Promise<T>,
  existing?: pg.Pool,
): Promise<T> {
  const client = await (existing ?? getPool()).connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}
