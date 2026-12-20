// Job runner: execution history, locking, timeouts, retries and watermarks.
//
// Every execution is one row in ops.job_runs. A job holds a session-level
// advisory lock while it runs, so two workers never run the same job and a
// crashed worker's lock disappears with its connection. Watermarks are only
// written by the job inside the transaction that commits its data, so a failed
// run never advances them.
import os from "node:os";
import type pg from "pg";
import { getPool } from "../db/pool";

export type Frequency =
  "every_3h" | "daily" | "weekly" | "monthly" | "on_demand";
export type Trigger = "schedule" | "manual" | "retry" | "backfill" | "admin";
export type Level = "debug" | "info" | "warn" | "error";

export type Counts = {
  extracted: number;
  inserted: number;
  updated: number;
  unchanged: number;
  removed: number;
  rejected: number;
  unmatched: number;
  duplicated: number;
};
export const zeroCounts = (): Counts => ({
  extracted: 0,
  inserted: 0,
  updated: 0,
  unchanged: 0,
  removed: 0,
  rejected: 0,
  unmatched: 0,
  duplicated: 0,
});

export type JobContext = {
  runId: number;
  jobName: string;
  sourceCode: string | null;
  trigger: Trigger;
  dryRun: boolean;
  params: Record<string, unknown>;
  db: pg.Pool;
  signal: AbortSignal;
  counts: Counts;
  summary: Record<string, unknown>;
  batchId: number | null;
  log: (
    level: Level,
    message: string,
    detail?: Record<string, unknown>,
  ) => Promise<void>;
  getWatermark: (key: string) => Promise<string | null>;
  // Call with the client of the transaction that commits the data.
  setWatermark: (
    client: pg.ClientBase,
    key: string,
    value: string,
  ) => Promise<void>;
  throwIfAborted: () => void;
};

export type JobOutcome = {
  status?: "succeeded" | "skipped";
  message?: string;
} | void;

export type Job = {
  name: string;
  description: string;
  source?: string;
  frequency: Frequency;
  runOrder?: number;
  run: (ctx: JobContext) => Promise<JobOutcome>;
};

export type RunResult = {
  runId: number | null;
  job: string;
  status: "succeeded" | "failed" | "skipped" | "cancelled" | "locked";
  counts: Counts;
  summary: Record<string, unknown>;
  error?: string;
  durationMs: number;
};

const lockKey = (job: string) => `fasteign-job:${job}`;

// Structured stdout logging (journald on the server).
export function logLine(
  level: Level,
  message: string,
  detail?: Record<string, unknown>,
) {
  const line = JSON.stringify({
    at: new Date().toISOString(),
    level,
    msg: message,
    ...detail,
  });
  if (level === "error" || level === "warn") console.error(line);
  else if (level !== "debug" || process.env.FASTEIGN_DEBUG === "1")
    console.log(line);
}

// Signals graceful shutdown to running jobs (SIGINT/SIGTERM in scripts/worker.ts).
const shutdown = new AbortController();
export const shutdownSignal = shutdown.signal;
export const requestShutdown = (reason = "shutdown requested") =>
  shutdown.abort(new Error(reason));

export async function runJob(
  job: Job,
  options: {
    trigger: Trigger;
    dryRun?: boolean;
    params?: Record<string, unknown>;
    retryOf?: number;
    attempt?: number;
    requireEnabled?: boolean;
  },
  db: pg.Pool = getPool(),
): Promise<RunResult> {
  const started = Date.now();
  const counts = zeroCounts();
  const summary: Record<string, unknown> = {};
  const def = await db.query<{
    enabled: boolean;
    timeout_seconds: number;
    source_code: string | null;
  }>(
    "SELECT enabled, timeout_seconds, source_code FROM ops.job_definitions WHERE job_name = $1",
    [job.name],
  );
  if (!def.rowCount)
    throw Error(
      `Job ${job.name} is not registered in ops.job_definitions (run: npm run worker -- sync-jobs)`,
    );
  const {
    enabled,
    timeout_seconds: timeoutSeconds,
    source_code: sourceCode,
  } = def.rows[0];
  if (
    !enabled &&
    options.requireEnabled !== false &&
    options.trigger === "schedule"
  )
    return {
      runId: null,
      job: job.name,
      status: "skipped",
      counts,
      summary: { reason: "disabled" },
      durationMs: 0,
    };
  if (sourceCode) {
    const src = await db.query<{ enabled: boolean }>(
      "SELECT enabled FROM ops.data_sources WHERE source_code = $1",
      [sourceCode],
    );
    if (src.rows[0] && !src.rows[0].enabled && options.trigger === "schedule")
      return {
        runId: null,
        job: job.name,
        status: "skipped",
        counts,
        summary: { reason: "source disabled" },
        durationMs: 0,
      };
  }

  // The lock lives on its own connection for the whole run.
  const lockClient = await db.connect();
  let locked = false;
  try {
    const got = await lockClient.query<{ ok: boolean }>(
      "SELECT pg_try_advisory_lock(hashtext($1)) AS ok",
      [lockKey(job.name)],
    );
    locked = got.rows[0].ok;
    if (!locked) {
      logLine("warn", "job already running elsewhere; skipped", {
        job: job.name,
      });
      return {
        runId: null,
        job: job.name,
        status: "locked",
        counts,
        summary,
        durationMs: Date.now() - started,
      };
    }
    // Any 'running' row for this job is from a worker that died.
    await db.query(
      `UPDATE ops.job_runs SET status = 'failed', finished_at = now(),
         error_message = coalesce(error_message, 'Keyrsla rofnaði (worker stöðvaðist)')
       WHERE job_name = $1 AND status = 'running'`,
      [job.name],
    );
    const inserted = await db.query<{ run_id: number }>(
      `INSERT INTO ops.job_runs (job_name, source_code, trigger, dry_run, attempt, retry_of, status, params, host, pid)
       VALUES ($1, $2, $3, $4, $5, $6, 'running', $7, $8, $9) RETURNING run_id`,
      [
        job.name,
        sourceCode,
        options.trigger,
        Boolean(options.dryRun),
        options.attempt ?? 1,
        options.retryOf ?? null,
        JSON.stringify(options.params ?? {}),
        os.hostname(),
        process.pid,
      ],
    );
    const runId = inserted.rows[0].run_id;
    const timeout = AbortSignal.timeout(timeoutSeconds * 1000);
    const signal = AbortSignal.any([timeout, shutdownSignal]);
    const ctx: JobContext = {
      runId,
      jobName: job.name,
      sourceCode,
      trigger: options.trigger,
      dryRun: Boolean(options.dryRun),
      params: options.params ?? {},
      db,
      signal,
      counts,
      summary,
      batchId: null,
      async log(level, message, detail) {
        logLine(level, message, { job: job.name, runId, ...detail });
        if (level === "debug") return;
        await db
          .query(
            "INSERT INTO ops.job_run_events (run_id, level, message, detail) VALUES ($1, $2, $3, $4)",
            [runId, level, message, detail ? JSON.stringify(detail) : null],
          )
          .catch(() => {});
      },
      async getWatermark(key) {
        if (!sourceCode) return null;
        const r = await db.query<{ value: string }>(
          "SELECT value FROM ops.source_watermarks WHERE source_code = $1 AND watermark_key = $2",
          [sourceCode, key],
        );
        return r.rows[0]?.value ?? null;
      },
      async setWatermark(client, key, value) {
        if (!sourceCode) throw Error("setWatermark needs a job with a source");
        if (ctx.dryRun) return;
        await client.query(
          `INSERT INTO ops.source_watermarks (source_code, watermark_key, value, updated_at, run_id)
           VALUES ($1, $2, $3, now(), $4)
           ON CONFLICT (source_code, watermark_key) DO UPDATE SET value = excluded.value, updated_at = now(), run_id = excluded.run_id`,
          [sourceCode, key, value, runId],
        );
      },
      throwIfAborted() {
        if (signal.aborted)
          throw signal.reason instanceof Error
            ? signal.reason
            : Error("aborted");
      },
    };
    let status: RunResult["status"] = "succeeded";
    let error: string | undefined;
    let detail: string | undefined;
    try {
      const outcome = await job.run(ctx);
      if (outcome?.status === "skipped") status = "skipped";
      if (outcome?.message) summary.message = outcome.message;
    } catch (e) {
      const err = e as Error;
      status = shutdownSignal.aborted ? "cancelled" : "failed";
      error = timeout.aborted
        ? `Tímamörk (${timeoutSeconds} s) runnu út`
        : err.message;
      detail = err.stack?.slice(0, 4000);
      logLine("error", "job failed", { job: job.name, runId, error });
    }
    await db.query(
      `UPDATE ops.job_runs SET status = $2, finished_at = now(),
         extracted = $3, inserted = $4, updated = $5, unchanged = $6, removed = $7,
         rejected = $8, unmatched = $9, duplicated = $10, summary = $11,
         error_message = $12, error_detail = $13, batch_id = $14,
         watermark_after = (SELECT string_agg(watermark_key || '=' || value, '; ' ORDER BY watermark_key)
                            FROM ops.source_watermarks WHERE source_code = $15 AND run_id = $1)
       WHERE run_id = $1`,
      [
        runId,
        status,
        counts.extracted,
        counts.inserted,
        counts.updated,
        counts.unchanged,
        counts.removed,
        counts.rejected,
        counts.unmatched,
        counts.duplicated,
        JSON.stringify(summary),
        error ?? null,
        detail ?? null,
        ctx.batchId,
        sourceCode,
      ],
    );
    logLine(status === "failed" ? "error" : "info", "job finished", {
      job: job.name,
      runId,
      status,
      ...counts,
    });
    return {
      runId,
      job: job.name,
      status,
      counts,
      summary,
      error,
      durationMs: Date.now() - started,
    };
  } finally {
    if (locked)
      await lockClient
        .query("SELECT pg_advisory_unlock(hashtext($1))", [lockKey(job.name)])
        .catch(() => {});
    lockClient.release();
  }
}

// Registers code-defined jobs. Keeps operator changes (enabled, frequency,
// timeouts) made in the admin dashboard; only descriptions are refreshed.
export async function syncJobDefinitions(jobs: Job[], db: pg.Pool = getPool()) {
  for (const j of jobs)
    await db.query(
      `INSERT INTO ops.job_definitions (job_name, description, source_code, frequency, run_order)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (job_name) DO UPDATE SET description = excluded.description, source_code = excluded.source_code`,
      [j.name, j.description, j.source ?? null, j.frequency, j.runOrder ?? 100],
    );
}

// Runs every enabled job of a frequency in order. One failure never stops the
// others (sources are isolated).
export async function runScheduled(
  jobs: Job[],
  frequency: Frequency,
  opts: { dryRun?: boolean } = {},
  db: pg.Pool = getPool(),
) {
  const defs = await db.query<{ job_name: string }>(
    "SELECT job_name FROM ops.job_definitions WHERE frequency = $1 AND enabled ORDER BY run_order, job_name",
    [frequency],
  );
  const byName = new Map(jobs.map((j) => [j.name, j]));
  const results: RunResult[] = [];
  for (const { job_name } of defs.rows) {
    if (shutdownSignal.aborted) break;
    const job = byName.get(job_name);
    if (!job) {
      logLine("warn", "job definition has no implementation", {
        job: job_name,
      });
      continue;
    }
    try {
      results.push(
        await runJob(job, { trigger: "schedule", dryRun: opts.dryRun }, db),
      );
    } catch (e) {
      logLine("error", "job could not start", {
        job: job_name,
        error: (e as Error).message,
      });
      results.push({
        runId: null,
        job: job_name,
        status: "failed",
        counts: zeroCounts(),
        summary: {},
        error: (e as Error).message,
        durationMs: 0,
      });
    }
  }
  return results;
}

// Exponential backoff for failed scheduled runs: retry after 5, 10, 20 ...
// minutes, up to max_attempts, unless the job has succeeded since.
export async function retryFailed(
  jobs: Job[],
  db: pg.Pool = getPool(),
  now = new Date(),
) {
  const { rows } = await db.query<{
    run_id: number;
    job_name: string;
    status: string;
    attempt: number;
    max_attempts: number;
    finished_at: string;
    params: Record<string, unknown>;
  }>(
    `SELECT DISTINCT ON (r.job_name) r.run_id, r.job_name, r.status, r.attempt, d.max_attempts, r.finished_at, r.params
     FROM ops.job_runs r JOIN ops.job_definitions d USING (job_name)
     WHERE d.enabled AND NOT r.dry_run AND r.status <> 'skipped'
     ORDER BY r.job_name, r.started_at DESC, r.run_id DESC`,
  );
  const byName = new Map(jobs.map((j) => [j.name, j]));
  const results: RunResult[] = [];
  for (const r of rows) {
    if (r.status !== "failed" || r.attempt >= r.max_attempts) continue;
    const waitMs = 5 * 60_000 * 2 ** (r.attempt - 1);
    if (now.getTime() - Date.parse(r.finished_at) < waitMs) continue;
    const job = byName.get(r.job_name);
    if (!job) continue;
    results.push(
      await runJob(
        job,
        {
          trigger: "retry",
          retryOf: r.run_id,
          attempt: r.attempt + 1,
          params: r.params,
        },
        db,
      ),
    );
  }
  return results;
}

// Admin-requested runs (ops.job_requests), oldest first.
export async function processRequests(jobs: Job[], db: pg.Pool = getPool()) {
  const byName = new Map(jobs.map((j) => [j.name, j]));
  const results: RunResult[] = [];
  for (;;) {
    if (shutdownSignal.aborted) break;
    const picked = await db.query<{
      request_id: number;
      job_name: string;
      params: Record<string, unknown>;
    }>(
      `UPDATE ops.job_requests SET status = 'started', picked_at = now()
       WHERE request_id = (SELECT request_id FROM ops.job_requests WHERE status = 'pending'
                           ORDER BY requested_at LIMIT 1 FOR UPDATE SKIP LOCKED)
       RETURNING request_id, job_name, params`,
    );
    const req = picked.rows[0];
    if (!req) break;
    const job = byName.get(req.job_name);
    if (!job) {
      await db.query(
        "UPDATE ops.job_requests SET status = 'failed' WHERE request_id = $1",
        [req.request_id],
      );
      continue;
    }
    const { dryRun, ...params } = req.params ?? {};
    const result = await runJob(
      job,
      { trigger: "admin", params, dryRun: dryRun === true },
      db,
    );
    await db.query(
      "UPDATE ops.job_requests SET status = $2, run_id = $3 WHERE request_id = $1",
      [
        req.request_id,
        result.status === "succeeded" || result.status === "skipped"
          ? "done"
          : "failed",
        result.runId,
      ],
    );
    results.push(result);
  }
  return results;
}
