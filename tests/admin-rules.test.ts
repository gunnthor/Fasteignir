// Validation of settings, job schedules, freshness and source toggles
// (lib/admin/rules.ts) — the server-side checks behind /kerfisstjorn.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  age,
  enableProblem,
  formatSetting,
  freshness,
  inputValue,
  parseJobEdit,
  parseNumberIS,
  parseSetting,
  SETTINGS,
} from "../lib/admin/rules";

test("Icelandic numbers: decimal comma, grouped thousands", () => {
  assert.equal(parseNumberIS("0,85"), 0.85);
  assert.equal(parseNumberIS("0.85"), 0.85);
  assert.equal(parseNumberIS("1.000"), 1000);
  assert.equal(parseNumberIS("1.234,5"), 1234.5);
  assert.equal(parseNumberIS(" 48 "), 48);
  assert.equal(parseNumberIS(""), null);
  assert.equal(parseNumberIS("abc"), null);
  assert.equal(parseNumberIS("1e3"), null);
  assert.equal(parseNumberIS("12,3,4"), null);
});

test("every seeded setting has a rule", () => {
  for (const key of [
    "matching.auto_accept_threshold",
    "listings.removal_grace_hours",
    "listings.removal_grace_runs",
    "notifications.max_per_watch_per_run",
    "notifications.email_enabled",
  ])
    assert.ok(SETTINGS[key], key);
});

test("settings are validated by type and range", () => {
  const ok = (key: string, raw: string, current: unknown = null) => {
    const r = parseSetting(key, raw, current);
    assert.ok(r.ok, `${key}=${raw}: ${!r.ok && r.error}`);
    return r.value;
  };
  const err = (key: string, raw: string, current: unknown = null) => {
    const r = parseSetting(key, raw, current);
    assert.ok(!r.ok, `${key}=${raw} should fail`);
    return r.error;
  };
  assert.equal(ok("matching.auto_accept_threshold", "0,85"), 0.85);
  assert.equal(ok("matching.auto_accept_threshold", "1"), 1);
  assert.match(err("matching.auto_accept_threshold", "0,3"), /bilinu 0,5–1/u);
  assert.match(err("matching.auto_accept_threshold", "1,5"), /bilinu/u);
  assert.match(err("matching.auto_accept_threshold", "0,855"), /aukastafir/u);
  assert.equal(ok("listings.removal_grace_hours", "72"), 72);
  assert.match(err("listings.removal_grace_hours", "2,5"), /heil tala/u);
  assert.match(err("listings.removal_grace_hours", "0"), /bilinu 1–720/u);
  assert.match(err("listings.removal_grace_runs", "tíu"), /tala/u);
  assert.equal(ok("notifications.max_per_watch_per_run", "500"), 500);
  assert.match(
    err("notifications.max_per_watch_per_run", "1.000"),
    /bilinu 1–500/u,
  );
  assert.equal(ok("notifications.email_enabled", "true"), true);
  assert.equal(ok("notifications.email_enabled", "nei"), false);
  assert.match(err("notifications.email_enabled", "kannski"), /já eða nei/u);
});

test("unknown settings keep the JSON type they have", () => {
  assert.deepEqual(parseSetting("x.ratio", "2,5", 1), { ok: true, value: 2.5 });
  assert.deepEqual(parseSetting("x.flag", "já", false), {
    ok: true,
    value: true,
  });
  assert.deepEqual(parseSetting("x.name", " a ", "b"), {
    ok: true,
    value: "a",
  });
  assert.equal(parseSetting("x.obj", "{}", { a: 1 }).ok, false);
});

test("settings display with Icelandic formatting", () => {
  assert.equal(formatSetting("matching.auto_accept_threshold", 0.8), "0,8");
  assert.equal(formatSetting("listings.removal_grace_hours", 48), "48 klst.");
  assert.equal(formatSetting("notifications.email_enabled", false), "Nei");
  assert.equal(inputValue(0.85), "0,85");
  assert.equal(inputValue(true), "true");
});

test("job schedule edits: known frequencies, whole minutes, 1–10 attempts", () => {
  assert.deepEqual(
    parseJobEdit({
      enabled: "1",
      frequency: "weekly",
      timeoutMinutes: "90",
      maxAttempts: "4",
    }),
    {
      ok: true,
      value: {
        enabled: true,
        frequency: "weekly",
        timeoutSeconds: 5400,
        maxAttempts: 4,
      },
    },
  );
  const off = parseJobEdit({
    enabled: null,
    frequency: "on_demand",
    timeoutMinutes: "1",
    maxAttempts: "1",
  });
  assert.ok(off.ok && !off.value.enabled);
  for (const [frequency, timeoutMinutes, maxAttempts, msg] of [
    ["hourly", "60", "3", /tíðni/u],
    ["daily", "0", "3", /Tímamörk/u],
    ["daily", "1441", "3", /Tímamörk/u],
    ["daily", "1,5", "3", /Tímamörk/u],
    ["daily", "60", "11", /Tilraunir/u],
    ["daily", "60", "0", /Tilraunir/u],
  ] as const) {
    const r = parseJobEdit({
      enabled: "1",
      frequency,
      timeoutMinutes,
      maxAttempts,
    });
    assert.ok(!r.ok && msg.test(r.error), `${frequency} ${timeoutMinutes}`);
  }
});

test("freshness tolerates one missed run, not two", () => {
  const now = new Date("2026-12-20T12:00:00Z");
  const at = (h: number) =>
    new Date(now.getTime() - h * 3_600_000).toISOString();
  assert.equal(freshness(at(30), ["daily"], now).state, "fresh");
  assert.equal(freshness(at(49), ["daily"], now).state, "stale");
  // The shortest schedule decides.
  assert.equal(freshness(at(7), ["weekly", "every_3h"], now).state, "stale");
  assert.equal(freshness(null, ["weekly"], now).state, "never");
  assert.equal(freshness(at(1), [], now).state, "unscheduled");
  assert.equal(freshness(at(1), ["on_demand"], now).state, "unscheduled");
  assert.equal(age(0.5), "innan klukkustundar");
  assert.equal(age(5), "fyrir 5 klst.");
  assert.equal(age(24 * 9 + 3), "fyrir 9 dögum");
});

test("restricted and unavailable sources cannot be enabled", () => {
  assert.ok(enableProblem("restricted", true));
  assert.ok(enableProblem("unavailable", true));
  assert.equal(enableProblem("restricted", false), null);
  assert.equal(enableProblem("verified_working", true), null);
});
