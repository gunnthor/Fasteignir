// Administration against PostgreSQL: settings editor with validation and
// audit, schedule edits the worker honours (and syncJobDefinitions keeps),
// data-source toggles, password reset links and password changes.
// The website's writes run as the restricted fasteign_web role when it
// exists, so missing column grants fail here, not on the server.
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import pg from "pg";
import {
  setSourceEnabled,
  updateJobDefinition,
  updateSetting,
} from "../../lib/admin/operations";
import {
  authenticate,
  changePassword,
  completePasswordReset,
  createPasswordReset,
  createPasswordResetForEmail,
  passwordResetFor,
  startSession,
  userForSession,
} from "../../lib/auth/accounts";
import { hashPassword } from "../../lib/auth/crypto";
import {
  runJob,
  runScheduled,
  syncJobDefinitions,
  type Job,
} from "../../lib/etl/runner";
import { freshDatabase, testUrl } from "./helpers";

const ran: string[] = [];
const job = (name: string, frequency: Job["frequency"], ms = 0): Job => ({
  name,
  description: `Prófunarverk ${name}`,
  source: "hms_kaupskra",
  frequency,
  async run(ctx) {
    ran.push(name);
    if (ms)
      await new Promise<void>((resolve, reject) => {
        const t = setTimeout(resolve, ms);
        ctx.signal.addEventListener("abort", () => {
          clearTimeout(t);
          reject(ctx.signal.reason);
        });
      });
  },
});
const JOBS = [
  job("test_a", "daily"),
  job("test_b", "daily"),
  job("test_slow", "daily", 3000),
];

let db: pg.Pool | null = null;
// The website's connection: the restricted role, or the owner when the
// cluster has no fasteign_web role.
let web: pg.Pool | null = null;
let webRole = false;
let admin = 0,
  user = 0;
const PASSWORD = "upprunalegt-lykilord";

before(async () => {
  db = await freshDatabase(JOBS);
  if (!db) return;
  webRole = Boolean(
    (await db.query("SELECT 1 FROM pg_roles WHERE rolname = 'fasteign_web'"))
      .rowCount,
  );
  web = webRole
    ? new pg.Pool({
        connectionString: testUrl()!,
        options: "-c role=fasteign_web",
        max: 3,
      })
    : db;
  const hash = await hashPassword(PASSWORD);
  admin = (
    await db.query<{ user_id: number }>(
      `INSERT INTO app.users (email, role, password_hash) VALUES ('stjori@example.test', 'admin', $1) RETURNING user_id`,
      [hash],
    )
  ).rows[0].user_id;
  user = (
    await db.query<{ user_id: number }>(
      `INSERT INTO app.users (email, role, password_hash) VALUES ('notandi@example.test', 'user', $1) RETURNING user_id`,
      [hash],
    )
  ).rows[0].user_id;
});
after(async () => {
  if (web && web !== db) await web.end();
  await db?.end();
});

test("the website role may write exactly the administrative columns", async (t) => {
  if (!db) return t.skip("no database");
  if (!webRole) return t.skip("no fasteign_web role in this cluster");
  assert.equal(
    (await web!.query<{ u: string }>("SELECT current_user AS u")).rows[0].u,
    "fasteign_web",
  );
  const can = async (table: string, column: string) =>
    (
      await db!.query<{ ok: boolean }>(
        "SELECT has_column_privilege('fasteign_web', $1, $2, 'UPDATE') AS ok",
        [table, column],
      )
    ).rows[0].ok;
  for (const [table, column] of [
    ["ops.system_settings", "value"],
    ["ops.system_settings", "updated_by"],
    ["ops.job_definitions", "frequency"],
    ["ops.job_definitions", "timeout_seconds"],
    ["ops.job_definitions", "max_attempts"],
    ["ops.data_sources", "enabled"],
  ])
    assert.ok(await can(table, column), `${table}.${column}`);
  for (const [table, column] of [
    ["ops.system_settings", "key"],
    ["ops.job_definitions", "config"],
    ["ops.data_sources", "classification"],
    ["ops.data_sources", "config"],
  ])
    assert.equal(await can(table, column), false, `${table}.${column}`);
});

test("settings: validated server-side, stored as JSON numbers, audited with who changed them", async (t) => {
  if (!db || !web) return t.skip("no database");
  const r = await updateSetting(
    web,
    admin,
    "matching.auto_accept_threshold",
    "0,85",
  );
  assert.deepEqual(r, { value: 0.85, changed: true });
  const row = await db.query<{
    value: unknown;
    text: string;
    updated_by: string;
  }>(
    "SELECT value, value::text AS text, updated_by FROM ops.system_settings WHERE key = 'matching.auto_accept_threshold'",
  );
  assert.equal(row.rows[0].value, 0.85);
  // The worker reads it with value::text::numeric.
  assert.equal(row.rows[0].text, "0.85");
  assert.equal(row.rows[0].updated_by, `user:${admin}`);
  const log = await db.query(
    "SELECT user_id, entity_key, detail FROM app.audit_log WHERE action = 'setting_changed'",
  );
  assert.deepEqual(log.rows, [
    {
      user_id: admin,
      entity_key: "matching.auto_accept_threshold",
      detail: { from: 0.8, to: 0.85 },
    },
  ]);
  // Invalid values change nothing and write no audit row.
  for (const [key, raw, msg] of [
    ["matching.auto_accept_threshold", "0,2", /bilinu/u],
    ["listings.removal_grace_hours", "1,5", /heil tala/u],
    ["listings.removal_grace_runs", "'; DROP TABLE x; --", /tala/u],
    ["notifications.email_enabled", "kannski", /já eða nei/u],
    ["no.such.key", "1", /fannst ekki/u],
  ] as const)
    await assert.rejects(updateSetting(web, admin, key, raw), msg);
  assert.equal(
    (
      await db.query(
        "SELECT count(*)::int AS n FROM app.audit_log WHERE action = 'setting_changed'",
      )
    ).rows[0].n,
    1,
  );
  // Saving the same value is not a change.
  assert.equal(
    (await updateSetting(web, admin, "matching.auto_accept_threshold", "0.85"))
      .changed,
    false,
  );
  assert.equal(
    (await updateSetting(web, admin, "notifications.email_enabled", "true"))
      .value,
    true,
  );
  assert.equal(
    (
      await db.query<{ v: boolean }>(
        "SELECT (value::text = 'true') AS v FROM ops.system_settings WHERE key = 'notifications.email_enabled'",
      )
    ).rows[0].v,
    true,
  );
});

test("schedule edits survive syncJobDefinitions and the worker honours them", async (t) => {
  if (!db || !web) return t.skip("no database");
  await updateJobDefinition(web, admin, "test_b", {
    enabled: "1",
    frequency: "weekly",
    timeoutMinutes: "90",
    maxAttempts: "5",
  });
  await updateJobDefinition(web, admin, "test_a", {
    enabled: null,
    frequency: "daily",
    timeoutMinutes: "60",
    maxAttempts: "3",
  });
  await updateJobDefinition(web, admin, "test_slow", {
    enabled: "1",
    frequency: "daily",
    timeoutMinutes: "1",
    maxAttempts: "3",
  });
  await assert.rejects(
    updateJobDefinition(web, admin, "test_b", {
      enabled: "1",
      frequency: "hourly",
      timeoutMinutes: "60",
      maxAttempts: "3",
    }),
    /tíðni/u,
  );
  await assert.rejects(
    updateJobDefinition(web, admin, "missing_job", {
      enabled: "1",
      frequency: "daily",
      timeoutMinutes: "60",
      maxAttempts: "3",
    }),
    /fannst ekki/u,
  );
  // A deploy re-registers the code's definitions (daily, enabled, 3600 s).
  await syncJobDefinitions(JOBS, db);
  const defs = await db.query(
    "SELECT job_name, enabled, frequency, timeout_seconds, max_attempts FROM ops.job_definitions ORDER BY job_name",
  );
  assert.deepEqual(defs.rows, [
    {
      job_name: "test_a",
      enabled: false,
      frequency: "daily",
      timeout_seconds: 3600,
      max_attempts: 3,
    },
    {
      job_name: "test_b",
      enabled: true,
      frequency: "weekly",
      timeout_seconds: 5400,
      max_attempts: 5,
    },
    {
      job_name: "test_slow",
      enabled: true,
      frequency: "daily",
      timeout_seconds: 60,
      max_attempts: 3,
    },
  ]);
  const audit = await db.query(
    "SELECT entity_key, detail FROM app.audit_log WHERE action = 'job_schedule_changed' AND entity_key = 'test_b'",
  );
  assert.deepEqual(audit.rows[0].detail, {
    frequency: { from: "daily", to: "weekly" },
    max_attempts: { from: 3, to: 5 },
    timeout_seconds: { from: 3600, to: 5400 },
  });

  // The daily pass skips the disabled job and the one moved to weekly; the
  // weekly pass runs it. A 1-second timeout (set directly: the form's
  // minimum is a minute) stops the slow job.
  await db.query(
    "UPDATE ops.job_definitions SET timeout_seconds = 1 WHERE job_name = 'test_slow'",
  );
  ran.length = 0;
  const daily = await runScheduled(JOBS, "daily", {}, db);
  assert.deepEqual(ran, ["test_slow"]);
  assert.equal(daily[0].status, "failed");
  assert.match(daily[0].error ?? "", /Tímamörk \(1 s\)/u);
  ran.length = 0;
  await runScheduled(JOBS, "weekly", {}, db);
  assert.deepEqual(ran, ["test_b"]);
  // A disabled job still runs when an administrator asks for it.
  ran.length = 0;
  const manual = await runJob(JOBS[0], { trigger: "admin" }, db);
  assert.equal(manual.status, "succeeded");
  assert.deepEqual(ran, ["test_a"]);
});

test("data sources: toggled with audit; restricted sources cannot be enabled; disabled sources are not scheduled", async (t) => {
  if (!db || !web) return t.skip("no database");
  await db.query(
    `INSERT INTO ops.data_sources (source_code, name, access_method, classification, enabled)
     VALUES ('test_restricted', 'Bönnuð lind', 'ekkert', 'restricted', false)`,
  );
  await assert.rejects(
    setSourceEnabled(web, admin, "test_restricted", true),
    /Ekki má virkja/u,
  );
  // Turning a restricted source off is always allowed.
  assert.equal(
    (await setSourceEnabled(web, admin, "test_restricted", false)).changed,
    false,
  );
  assert.equal(
    (await setSourceEnabled(web, admin, "hms_kaupskra", false)).changed,
    true,
  );
  ran.length = 0;
  const weekly = await runScheduled(JOBS, "weekly", {}, db);
  assert.deepEqual(ran, []);
  assert.equal(weekly[0].summary.reason, "source disabled");
  await setSourceEnabled(web, admin, "hms_kaupskra", true);
  const log = await db.query<{ action: string }>(
    "SELECT action FROM app.audit_log WHERE entity_type = 'source' ORDER BY audit_id",
  );
  assert.deepEqual(
    log.rows.map((r) => r.action),
    ["source_disabled", "source_enabled"],
  );
});

test("password reset links: hashed, single use, 24 h, replace older links, end every session", async (t) => {
  if (!db || !web) return t.skip("no database");
  const { token: s1 } = await startSession(db, user, "sími");
  const { token: s2 } = await startSession(db, user, "tölva");
  const old = await createPasswordReset(web, user, admin);
  const token = await createPasswordReset(web, user, admin);
  // Only the hash is stored, and the newer link replaced the older one.
  const rows = await db.query<{ token_hash: string; hours: number }>(
    "SELECT token_hash, round(extract(epoch FROM expires_at - created_at) / 3600)::int AS hours FROM app.password_resets WHERE user_id = $1",
    [user],
  );
  assert.equal(rows.rowCount, 1);
  assert.notEqual(rows.rows[0].token_hash, token);
  assert.equal(rows.rows[0].hours, 24);
  assert.equal(await passwordResetFor(web, old), null);
  assert.deepEqual(await passwordResetFor(web, token), {
    email: "notandi@example.test",
  });
  await assert.rejects(
    completePasswordReset(web, old, "nytt-og-gott-lykilord"),
    /ógildur/u,
  );
  await assert.rejects(
    completePasswordReset(web, token, "stutt"),
    /minnst 10/u,
  );
  // A failed attempt does not use the link up.
  const u = await completePasswordReset(web, token, "nytt-og-gott-lykilord");
  assert.equal(u.userId, user);
  assert.equal(await userForSession(db, s1), null);
  assert.equal(await userForSession(db, s2), null);
  await assert.rejects(
    completePasswordReset(web, token, "annad-nytt-lykilord"),
    /þegar notaður/u,
  );
  assert.equal(await authenticate(db, "notandi@example.test", PASSWORD), null);
  const ok = await authenticate(
    db,
    "notandi@example.test",
    "nytt-og-gott-lykilord",
  );
  assert.ok(ok && ok !== "locked" && ok.userId === user);

  // Expired links are refused.
  const expired = await createPasswordResetForEmail(
    web,
    "NOTANDI@example.test",
    null,
  );
  await db.query(
    "UPDATE app.password_resets SET expires_at = now() - interval '1 minute' WHERE user_id = $1 AND used_at IS NULL",
    [user],
  );
  assert.equal(await passwordResetFor(web, expired), null);
  await assert.rejects(
    completePasswordReset(web, expired, "thridja-lykilordid"),
    /útrunninn/u,
  );
  await assert.rejects(
    createPasswordResetForEmail(web, "enginn@example.test", null),
    /Enginn notandi/u,
  );
  // Disabled users get no link, and an open link stops working.
  const pending = await createPasswordReset(web, user, admin);
  await db.query(
    "UPDATE app.users SET status = 'disabled' WHERE user_id = $1",
    [user],
  );
  assert.equal(await passwordResetFor(web, pending), null);
  await assert.rejects(createPasswordReset(web, user, admin), /óvirkur/u);
  await db.query("UPDATE app.users SET status = 'active' WHERE user_id = $1", [
    user,
  ]);
  const actions = await db.query<{ action: string; user_id: number | null }>(
    "SELECT action, user_id FROM app.audit_log WHERE action LIKE 'password_reset%' ORDER BY audit_id",
  );
  assert.deepEqual(
    actions.rows.slice(0, 3).map((r) => [r.action, r.user_id]),
    [
      ["password_reset_created", admin],
      ["password_reset_created", admin],
      ["password_reset_used", user],
    ],
  );
});

test("changing one's own password needs the current one and ends the other sessions", async (t) => {
  if (!db || !web) return t.skip("no database");
  const { token: mine } = await startSession(db, admin, "þessi");
  const { token: other } = await startSession(db, admin, "annar");
  const open = await createPasswordReset(web, admin, admin);
  await assert.rejects(
    changePassword(web, admin, "rangt-lykilord", "nytt-lykilord-1", mine),
    /Núverandi lykilorð er rangt/u,
  );
  await assert.rejects(
    changePassword(web, admin, PASSWORD, "stutt", mine),
    /minnst 10/u,
  );
  await assert.rejects(
    changePassword(web, admin, PASSWORD, PASSWORD, mine),
    /annað en það gamla/u,
  );
  await changePassword(web, admin, PASSWORD, "nytt-lykilord-1", mine);
  assert.equal((await userForSession(db, mine))?.userId, admin);
  assert.equal(await userForSession(db, other), null);
  // An open reset link is void once the password changed.
  assert.equal(await passwordResetFor(web, open), null);
  const ok = await authenticate(db, "stjori@example.test", "nytt-lykilord-1");
  assert.ok(ok && ok !== "locked");
  // Wrong current passwords count towards the sign-in lockout.
  await db.query("DELETE FROM app.login_attempts");
  for (let i = 0; i < 9; i++)
    await assert.rejects(
      changePassword(web, admin, "vitlaust", "nytt-lykilord-2", mine),
      /rangt/u,
    );
  await assert.rejects(
    changePassword(web, admin, "vitlaust", "nytt-lykilord-2", mine),
    /rangt/u,
  );
  await assert.rejects(
    changePassword(web, admin, "nytt-lykilord-1", "nytt-lykilord-2", mine),
    /Of margar/u,
  );
  assert.equal(
    await authenticate(db, "stjori@example.test", "nytt-lykilord-1"),
    "locked",
  );
});
