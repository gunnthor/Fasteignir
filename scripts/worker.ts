// Fasteign background worker CLI (docs/OPERATIONS.md).
//
//   npm run worker -- migrate                  apply database migrations
//   npm run worker -- status                   migrations, jobs, last runs, watermarks
//   npm run worker -- sync-jobs                register job definitions
//   npm run worker -- run <job> [options]      run one job now
//        --dry-run  --file <path>  --force  --allow-mass-removal  --param key=value
//   npm run worker -- run-scheduled <every_3h|daily|weekly|monthly> [--dry-run]
//   npm run worker -- retry-failed             retry failed runs (exponential backoff)
//   npm run worker -- process-requests         run jobs requested from the admin dashboard
//   npm run worker -- invite <email> [--admin]  invitation link (bootstraps the first administrator)
//   npm run worker -- reset-link <email>       single-use password reset link (24 h)
//
// Exit code is non-zero when a run failed. SIGINT/SIGTERM stop gracefully:
// the running job is cancelled and its transaction rolled back.
import {
  createInvitation,
  createPasswordResetForEmail,
} from "../lib/auth/accounts";
import { closePool, getPool } from "../lib/db/pool";
import { loadMigrations, migrate, migrationStatus } from "../lib/db/migrate";
import { findJob, JOBS } from "../lib/etl/jobs";
import { registerChecks } from "../lib/etl/quality";
import {
  logLine,
  processRequests,
  requestShutdown,
  retryFailed,
  runJob,
  runScheduled,
  syncJobDefinitions,
  type Frequency,
  type RunResult,
} from "../lib/etl/runner";

function parseArgs(argv: string[]) {
  const positional: string[] = [];
  const params: Record<string, unknown> = {};
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--dry-run") dryRun = true;
    else if (a === "--force") params.force = true;
    else if (a === "--allow-mass-removal") params.allowMassRemoval = true;
    else if (a === "--admin") params.admin = true;
    else if (a === "--file") params.file = argv[++i];
    else if (a === "--param") {
      const [k, ...v] = (argv[++i] ?? "").split("=");
      const value = v.join("=");
      params[k] =
        value === "true"
          ? true
          : value === "false"
            ? false
            : /^-?\d+(\.\d+)?$/u.test(value)
              ? Number(value)
              : value;
    } else if (a.startsWith("--")) throw Error(`Unknown option ${a}`);
    else positional.push(a);
  }
  return { positional, params, dryRun };
}

const failed = (results: RunResult[]) =>
  results.some((r) => r.status === "failed");

async function main() {
  const [command, ...rest] = process.argv.slice(2);
  const { positional, params, dryRun } = parseArgs(rest);
  const db = getPool();
  switch (command) {
    case "migrate": {
      const client = await db.connect();
      try {
        const applied = await migrate(client, await loadMigrations(), (m) =>
          logLine("info", m),
        );
        logLine(
          "info",
          applied.length
            ? `applied ${applied.length} migration(s)`
            : "database is up to date",
        );
      } finally {
        client.release();
      }
      await syncJobDefinitions(JOBS, db);
      await registerChecks(db);
      return 0;
    }
    case "sync-jobs":
      await syncJobDefinitions(JOBS, db);
      await registerChecks(db);
      logLine("info", `registered ${JOBS.length} jobs`);
      return 0;
    case "status": {
      const client = await db.connect();
      try {
        const status = await migrationStatus(client, await loadMigrations());
        console.table(
          status.map((s) => ({
            migration: s.name,
            state: s.state,
            applied: s.appliedAt ?? "",
          })),
        );
      } finally {
        client.release();
      }
      const jobs = await db.query(
        `SELECT d.job_name, d.frequency, d.enabled, r.status AS last_status, r.started_at AS last_start, r.duration_ms,
           r.inserted, r.updated, r.unchanged, r.rejected, left(r.error_message, 60) AS error
         FROM ops.job_definitions d
         LEFT JOIN LATERAL (SELECT * FROM ops.job_runs x WHERE x.job_name = d.job_name ORDER BY started_at DESC LIMIT 1) r ON true
         ORDER BY d.frequency, d.run_order`,
      );
      console.table(jobs.rows);
      const marks = await db.query(
        "SELECT source_code, watermark_key, left(value, 70) AS value, updated_at FROM ops.source_watermarks ORDER BY 1, 2",
      );
      console.table(marks.rows);
      return 0;
    }
    case "run": {
      const name = positional[0];
      const job = name ? findJob(name) : null;
      if (!job)
        throw Error(
          `Unknown job ${name ?? ""}. Jobs: ${JOBS.map((j) => j.name).join(", ")}`,
        );
      await syncJobDefinitions(JOBS, db);
      const r = await runJob(
        job,
        { trigger: params.file ? "backfill" : "manual", dryRun, params },
        db,
      );
      console.log(JSON.stringify(r, null, 2));
      return r.status === "failed" || r.status === "cancelled" ? 1 : 0;
    }
    case "run-scheduled": {
      const frequency = positional[0] as Frequency;
      if (!["every_3h", "daily", "weekly", "monthly"].includes(frequency))
        throw Error("Frequency must be every_3h, daily, weekly or monthly");
      await syncJobDefinitions(JOBS, db);
      const results = await runScheduled(JOBS, frequency, { dryRun }, db);
      for (const r of results)
        logLine(r.status === "failed" ? "error" : "info", "scheduled result", {
          job: r.job,
          status: r.status,
          error: r.error,
        });
      return failed(results) ? 1 : 0;
    }
    case "retry-failed":
      return failed(await retryFailed(JOBS, db)) ? 1 : 0;
    case "process-requests":
      return failed(await processRequests(JOBS, db)) ? 1 : 0;
    case "invite": {
      // Printed for the operator only; the link is a credential until used.
      const token = await createInvitation(
        db,
        positional[0] ?? "",
        params.admin ? "admin" : "user",
        null,
      );
      const base = (
        process.env.FASTEIGN_SITE_URL ?? "http://localhost:3000"
      ).replace(/\/$/u, "");
      console.log(`${base}/innskraning/bod/${token}`);
      return 0;
    }
    case "reset-link": {
      // Like invite: printed for the operator only, no email is sent (D10).
      const token = await createPasswordResetForEmail(
        db,
        positional[0] ?? "",
        null,
      );
      const base = (
        process.env.FASTEIGN_SITE_URL ?? "http://localhost:3000"
      ).replace(/\/$/u, "");
      console.log(`${base}/innskraning/endurstilla/${token}`);
      return 0;
    }
    default:
      console.log(
        "Commands: migrate | status | sync-jobs | run <job> | run-scheduled <frequency> | retry-failed | process-requests | invite <email> [--admin] | reset-link <email>",
      );
      console.log(
        `Jobs: ${JOBS.map((j) => `${j.name} (${j.frequency})`).join(", ")}`,
      );
      return command ? 2 : 0;
  }
}

process.on("SIGINT", () => requestShutdown("SIGINT"));
process.on("SIGTERM", () => requestShutdown("SIGTERM"));

main()
  .then(async (code) => {
    await closePool();
    process.exitCode = code;
  })
  .catch(async (e: unknown) => {
    logLine("error", (e as Error).message);
    await closePool().catch(() => {});
    process.exitCode = 1;
  });
