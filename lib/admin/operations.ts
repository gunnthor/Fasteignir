// Changes made from the administration pages, without Next.js dependencies so
// the DB tests can call them. The server actions in app/kerfisstjorn/actions.ts
// call requireAdmin() before any of these and pass the administrator's id.
// Every change is validated here (not only in the form), runs in one
// transaction and writes an app.audit_log row with the old and new value.
import type pg from "pg";
import { audit } from "../auth/accounts";
import {
  enableProblem,
  parseAssumption,
  parseJobEdit,
  parseSetting,
} from "./rules";

export const actor = (userId: number) => `user:${userId}`;

async function inTransaction<T>(
  db: pg.Pool,
  fn: (client: pg.PoolClient) => Promise<T>,
) {
  const client = await db.connect();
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

// Returns the stored value; throws an Icelandic message when it is invalid.
export function updateSetting(
  db: pg.Pool,
  adminId: number,
  key: string,
  raw: string,
) {
  return inTransaction(db, async (client) => {
    const r = await client.query<{ value: unknown }>(
      "SELECT value FROM ops.system_settings WHERE key = $1 FOR UPDATE",
      [key],
    );
    if (!r.rowCount) throw Error("Stillingin fannst ekki.");
    const before = r.rows[0].value;
    const parsed = parseSetting(key, raw, before);
    if (!parsed.ok) throw Error(parsed.error);
    if (JSON.stringify(parsed.value) === JSON.stringify(before))
      return { value: before, changed: false };
    await client.query(
      "UPDATE ops.system_settings SET value = $2, updated_at = now(), updated_by = $3 WHERE key = $1",
      [key, JSON.stringify(parsed.value), actor(adminId)],
    );
    await audit(client, adminId, "setting_changed", "setting", key, {
      from: before,
      to: parsed.value,
    });
    return { value: parsed.value, changed: true };
  });
}

type JobDefinition = {
  enabled: boolean;
  frequency: string;
  timeout_seconds: number;
  max_attempts: number;
};

// Schedule edits survive syncJobDefinitions (lib/etl/runner.ts), which only
// refreshes descriptions and sources of existing jobs.
export function updateJobDefinition(
  db: pg.Pool,
  adminId: number,
  job: string,
  input: Parameters<typeof parseJobEdit>[0],
) {
  return inTransaction(db, async (client) => {
    const parsed = parseJobEdit(input);
    if (!parsed.ok) throw Error(parsed.error);
    const edit = parsed.value;
    const r = await client.query<JobDefinition>(
      "SELECT enabled, frequency, timeout_seconds, max_attempts FROM ops.job_definitions WHERE job_name = $1 FOR UPDATE",
      [job],
    );
    if (!r.rowCount) throw Error("Verkið fannst ekki.");
    const before = r.rows[0];
    const after: JobDefinition = {
      enabled: edit.enabled,
      frequency: edit.frequency,
      timeout_seconds: edit.timeoutSeconds,
      max_attempts: edit.maxAttempts,
    };
    const changes = Object.fromEntries(
      (Object.keys(after) as (keyof JobDefinition)[])
        .filter((k) => before[k] !== after[k])
        .map((k) => [k, { from: before[k], to: after[k] }]),
    );
    if (!Object.keys(changes).length) return { changed: false };
    await client.query(
      `UPDATE ops.job_definitions SET enabled = $2, frequency = $3, timeout_seconds = $4, max_attempts = $5, updated_at = now()
       WHERE job_name = $1`,
      [
        job,
        after.enabled,
        after.frequency,
        after.timeout_seconds,
        after.max_attempts,
      ],
    );
    await audit(client, adminId, "job_schedule_changed", "job", job, changes);
    return { changed: true };
  });
}

export function setSourceEnabled(
  db: pg.Pool,
  adminId: number,
  source: string,
  enabled: boolean,
) {
  return inTransaction(db, async (client) => {
    const r = await client.query<{ classification: string; enabled: boolean }>(
      "SELECT classification, enabled FROM ops.data_sources WHERE source_code = $1 FOR UPDATE",
      [source],
    );
    if (!r.rowCount) throw Error("Gagnalindin fannst ekki.");
    const problem = enableProblem(r.rows[0].classification, enabled);
    if (problem) throw Error(problem);
    if (r.rows[0].enabled === enabled) return { changed: false };
    await client.query(
      "UPDATE ops.data_sources SET enabled = $2, updated_at = now() WHERE source_code = $1",
      [source, enabled],
    );
    await audit(
      client,
      adminId,
      enabled ? "source_enabled" : "source_disabled",
      "source",
      source,
    );
    return { changed: true };
  });
}

// Maintenance service-life assumptions (core.maintenance_assumptions). A row
// replaces the built-in default for one component; deleting it restores the
// default. Only components the planner knows can be overridden.
export function updateAssumption(
  db: pg.Pool,
  adminId: number,
  input: Parameters<typeof parseAssumption>[0],
) {
  return inTransaction(db, async (client) => {
    const parsed = parseAssumption(input);
    if (!parsed.ok) throw Error(parsed.error);
    const a = parsed.value;
    const prior = await client.query(
      "SELECT life_min, life_typical, life_max, basis, source, note FROM core.maintenance_assumptions WHERE component = $1 FOR UPDATE",
      [a.component],
    );
    await client.query(
      `INSERT INTO core.maintenance_assumptions (component, life_min, life_typical, life_max, basis, source, note, updated_at, updated_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, now(), $8)
       ON CONFLICT (component) DO UPDATE SET life_min = $2, life_typical = $3, life_max = $4, basis = $5,
         source = $6, note = $7, updated_at = now(), updated_by = $8`,
      [
        a.component,
        a.min,
        a.typical,
        a.max,
        a.basis,
        a.source,
        a.note,
        adminId,
      ],
    );
    await audit(
      client,
      adminId,
      "maintenance_assumption_changed",
      "maintenance_assumption",
      a.component,
      {
        from: prior.rows[0] ?? null,
        to: a,
      },
    );
  });
}

export function resetAssumption(
  db: pg.Pool,
  adminId: number,
  component: string,
) {
  return inTransaction(db, async (client) => {
    const r = await client.query(
      "DELETE FROM core.maintenance_assumptions WHERE component = $1 RETURNING life_min, life_typical, life_max, basis, source, note",
      [component],
    );
    if (r.rowCount)
      await audit(
        client,
        adminId,
        "maintenance_assumption_reset",
        "maintenance_assumption",
        component,
        {
          from: r.rows[0],
        },
      );
    return (r.rowCount ?? 0) > 0;
  });
}
