// Administration in a real browser: Keyra núna, data-quality status, match
// review, Kerfisstillingar, Gagnalindir schedules, password reset links and
// changing one's own password. Needs a server with DATABASE_URL and the same
// DATABASE_URL here. Creates synthetic e2e-*@example.test users and deletes
// them afterwards; every shared row it changes (setting, schedule, issue,
// listing match) is restored to its exact previous state.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { hashPassword } from "../../lib/auth/crypto";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const stamp = Date.now();
const adminEmail = `e2e-admin-${stamp}@example.test`;
const userEmail = `e2e-reset-${stamp}@example.test`;
const password = "prófunar-lykilorð-1";
let db: pg.Pool;
let adminId = 0;

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  const hash = await hashPassword(password);
  const insert = (email: string, role: string) =>
    db.query<{ user_id: number }>(
      "INSERT INTO app.users (email, role, password_hash, password_changed_at) VALUES ($1, $2, $3, now()) RETURNING user_id",
      [email, role, hash],
    );
  adminId = (await insert(adminEmail, "admin")).rows[0].user_id;
  await insert(userEmail, "user");
});
test.afterAll(async () => {
  const ids = (
    await db.query<{ user_id: number }>(
      "SELECT user_id FROM app.users WHERE email IN ($1, $2)",
      [adminEmail, userEmail],
    )
  ).rows.map((r) => r.user_id);
  // Runs this test requested but no worker picked up.
  await db.query(
    "DELETE FROM ops.job_requests WHERE requested_by = ANY($1::text[]) AND status = 'pending'",
    [ids.map((id) => `user:${id}`)],
  );
  await db.query(
    "DELETE FROM app.audit_log WHERE user_id = ANY($1::bigint[])",
    [ids],
  );
  await db.query("DELETE FROM app.users WHERE user_id = ANY($1::bigint[])", [
    ids,
  ]);
  await db.end();
});

async function signIn(page: Page, email: string, pw: string, next: string) {
  await page.goto(`/innskraning?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Netfang").fill(email);
  await page.getByLabel("Lykilorð", { exact: true }).fill(pw);
  await page.getByRole("button", { name: "Skrá inn" }).click();
  await expect(page).toHaveURL(new RegExp(`${next}$`, "u"));
}

test("Keyra núna, data quality, match review, settings and schedules", async ({
  page,
}) => {
  test.setTimeout(90_000);
  await signIn(page, adminEmail, password, "/kerfisstjorn");

  // Keyra núna: queues a request for the worker (removed again afterwards).
  const jobRow = page.getByRole("row").filter({
    has: page.getByRole("link", { name: "data_quality_checks", exact: true }),
  });
  const runNow = jobRow.getByRole("button", { name: "Keyra núna" });
  // Sections that find nothing to act on are recorded, not failed.
  const skipped = (what: string) =>
    test.info().annotations.push({ type: "skipped part", description: what });
  if (!(await runNow.count()))
    skipped("Keyra núna: a request is already queued");
  else {
    await runNow.click();
    await expect(jobRow.getByText("Í biðröð")).toBeVisible();
    const req = await db.query(
      "SELECT 1 FROM ops.job_requests WHERE job_name = 'data_quality_checks' AND requested_by = $1 AND status = 'pending'",
      [`user:${adminId}`],
    );
    expect(req.rowCount).toBe(1);
  }

  // Data quality: accept an open issue as a known deviation, then reopen it.
  const check = (
    await db.query<{ check_code: string }>(
      "SELECT check_code FROM ops.data_quality_issues WHERE status = 'open' ORDER BY check_code LIMIT 1",
    )
  ).rows[0]?.check_code;
  if (!check) skipped("no open data-quality issue");
  else {
    await page.getByRole("link", { name: "Gagnagæði" }).click();
    await page.getByRole("link", { name: check, exact: true }).click();
    const id = await page
      .locator("tr", {
        has: page.getByRole("button", { name: "Samþykkja frávik" }),
      })
      .first()
      .locator('input[name="issue"]')
      .inputValue();
    const before = (
      await db.query<{ status: string; resolved_at: string | null }>(
        "SELECT status, resolved_at FROM ops.data_quality_issues WHERE issue_id = $1",
        [id],
      )
    ).rows[0];
    try {
      const row = page.locator("tr", {
        has: page.locator(`input[name="issue"][value="${id}"]`),
      });
      await row.getByRole("button", { name: "Samþykkja frávik" }).click();
      await expect(
        row.getByRole("cell", { name: "Samþykkt", exact: true }),
      ).toBeVisible();
      expect(
        (
          await db.query(
            "SELECT status FROM ops.data_quality_issues WHERE issue_id = $1",
            [id],
          )
        ).rows[0].status,
      ).toBe("accepted");
      await row.getByRole("button", { name: "Opna aftur" }).click();
      await expect(
        row.getByRole("cell", { name: "Opið", exact: true }),
      ).toBeVisible();
    } finally {
      await db.query(
        "UPDATE ops.data_quality_issues SET status = $2, resolved_at = $3 WHERE issue_id = $1",
        [id, before.status, before.resolved_at],
      );
    }
  }

  // Match review: decide the first listing in the queue, then restore it.
  const first = (
    await db.query<Record<string, unknown> & { listing_id: number }>(
      `SELECT listing_id, fastnum, heinum, match_status, match_method, match_confidence, matched_at, property_key, updated_at
       FROM core.listings WHERE match_status = 'pending_review' AND NOT fixture
       ORDER BY status = 'active' DESC, match_confidence DESC NULLS LAST, listing_id LIMIT 1`,
    )
  ).rows[0];
  if (!first) skipped("no listing waiting for review");
  else {
    const candidates = await db.query<{
      candidate_id: number;
      status: string;
      reviewed_at: string | null;
      reviewed_by: string | null;
    }>(
      "SELECT candidate_id, status, reviewed_at, reviewed_by FROM staging.match_candidates WHERE source_type = 'listing' AND source_key = $1",
      [String(first.listing_id)],
    );
    try {
      await page.getByRole("link", { name: "Ótengdar færslur" }).click();
      const card = page.locator("article", {
        has: page.locator(`input[name="listing"][value="${first.listing_id}"]`),
      });
      const link = card.getByRole("button", { name: "Tengja" }).first();
      const accept = (await link.count()) > 0;
      await (
        accept
          ? link
          : card.getByRole("button", { name: "Hafna öllum tillögum" })
      ).click();
      await expect(card).toHaveCount(0);
      expect(
        (
          await db.query(
            "SELECT match_status FROM core.listings WHERE listing_id = $1",
            [first.listing_id],
          )
        ).rows[0].match_status,
      ).toBe(accept ? "accepted" : "rejected");
    } finally {
      await db.query(
        `UPDATE core.listings SET fastnum = $2, heinum = $3, match_status = $4, match_method = $5, match_confidence = $6,
           matched_at = $7, property_key = $8, updated_at = $9 WHERE listing_id = $1`,
        [
          first.listing_id,
          first.fastnum,
          first.heinum,
          first.match_status,
          first.match_method,
          first.match_confidence,
          first.matched_at,
          first.property_key,
          first.updated_at,
        ],
      );
      for (const c of candidates.rows)
        await db.query(
          "UPDATE staging.match_candidates SET status = $2, reviewed_at = $3, reviewed_by = $4 WHERE candidate_id = $1",
          [c.candidate_id, c.status, c.reviewed_at, c.reviewed_by],
        );
    }
  }

  // Kerfisstillingar: an invalid value is refused, a valid one is saved and
  // recorded with the administrator's name.
  const key = "notifications.max_per_watch_per_run";
  const before = (
    await db.query<{
      value: number;
      updated_at: string;
      updated_by: string | null;
    }>(
      "SELECT value, updated_at, updated_by FROM ops.system_settings WHERE key = $1",
      [key],
    )
  ).rows[0];
  try {
    await page.getByRole("link", { name: "Kerfisstillingar" }).click();
    await expect(
      page.getByRole("heading", { name: "Kerfisstillingar" }),
    ).toBeVisible();
    // The settings table comes before the change history.
    const row = page.getByRole("row").filter({ hasText: key }).first();
    const input = row.getByLabel(
      "Hámark tilkynninga á vöktun í hverri keyrslu",
    );
    await input.fill("0");
    await row.getByRole("button", { name: "Vista" }).click();
    await expect(row.getByRole("alert")).toHaveText(
      "Gildið þarf að vera á bilinu 1–500.",
    );
    const next = Number(before.value) + 1;
    await input.fill(String(next));
    await row.getByRole("button", { name: "Vista" }).click();
    await expect(row.getByRole("status")).toHaveText("Vistað.");
    await expect(
      row.getByRole("cell", { name: String(next), exact: true }),
    ).toBeVisible();
    await expect(row.getByText(adminEmail)).toBeVisible();
    const saved = await db.query(
      "SELECT value, updated_by FROM ops.system_settings WHERE key = $1",
      [key],
    );
    expect(saved.rows[0]).toEqual({
      value: next,
      updated_by: `user:${adminId}`,
    });
    // The change history lists it.
    await expect(
      page
        .getByRole("row")
        .filter({ hasText: adminEmail })
        .filter({ hasText: key })
        .first(),
    ).toBeVisible();
  } finally {
    await db.query(
      "UPDATE ops.system_settings SET value = $2, updated_at = $3, updated_by = $4 WHERE key = $1",
      [key, JSON.stringify(before.value), before.updated_at, before.updated_by],
    );
  }

  // Gagnalindir: sources with freshness, and a schedule edit.
  const job = "hagstofa_indices";
  const def = (
    await db.query<{
      enabled: boolean;
      frequency: string;
      timeout_seconds: number;
      max_attempts: number;
      updated_at: string;
    }>(
      "SELECT enabled, frequency, timeout_seconds, max_attempts, updated_at FROM ops.job_definitions WHERE job_name = $1",
      [job],
    )
  ).rows[0];
  test.skip(!def, `${job} not registered`);
  try {
    await page.getByRole("link", { name: "Gagnalindir" }).click();
    await expect(
      page.getByRole("heading", { name: "Gagnalindir" }),
    ).toBeVisible();
    await expect(
      page.getByRole("row").filter({ hasText: "hms_kaupskra" }).first(),
    ).toBeVisible();
    const form = page.getByRole("form", { name: `Áætlun ${job}` });
    await form.getByLabel("Tímamörk (mín.)").fill("61");
    await form.getByLabel("Tilraunir").fill("4");
    await form.getByRole("button", { name: "Vista" }).click();
    await expect(form.getByRole("status")).toHaveText("Vistað.");
    const saved = await db.query(
      "SELECT timeout_seconds, max_attempts FROM ops.job_definitions WHERE job_name = $1",
      [job],
    );
    expect(saved.rows[0]).toEqual({ timeout_seconds: 3660, max_attempts: 4 });
  } finally {
    await db.query(
      "UPDATE ops.job_definitions SET enabled = $2, frequency = $3, timeout_seconds = $4, max_attempts = $5, updated_at = $6 WHERE job_name = $1",
      [
        job,
        def.enabled,
        def.frequency,
        def.timeout_seconds,
        def.max_attempts,
        def.updated_at,
      ],
    );
  }
});

test("reset link from the dashboard, then the user changes the password", async ({
  page,
  browser,
}) => {
  await signIn(page, adminEmail, password, "/kerfisstjorn");
  await page.goto("/kerfisstjorn/notendur");
  await page
    .getByRole("button", {
      name: `Búa til endurstillingarhlekk fyrir ${userEmail}`,
    })
    .click();
  const link = (
    await page
      .locator("p", { hasText: "/innskraning/endurstilla/" })
      .last()
      .innerText()
  ).trim();
  expect(link).toMatch(/\/innskraning\/endurstilla\/[A-Za-z0-9_-]{30,}$/u);
  const path = new URL(link).pathname;

  // The user, in their own browser.
  const context = await browser.newContext();
  const user = await context.newPage();
  try {
    await user.goto(path);
    await expect(
      user.getByRole("heading", { name: "Nýtt lykilorð" }),
    ).toBeVisible();
    await expect(user.getByText(userEmail)).toBeVisible();
    const reset = "endurstillt-lykilorð-2";
    await user.getByLabel("Nýtt lykilorð (minnst 10 stafir)").fill(reset);
    await user.getByLabel("Nýtt lykilorð aftur").fill(reset);
    await user.getByRole("button", { name: "Vista nýtt lykilorð" }).click();
    await expect(user).toHaveURL(/\/minar-eignir$/u);

    // Single use.
    await user.goto(path);
    await expect(user.getByText("Hlekkurinn er ógildur")).toBeVisible();

    // Change it again from the account page; the current one is required.
    await user.goto("/minar-eignir");
    await user.getByRole("link", { name: "Breyta lykilorði" }).click();
    await expect(user).toHaveURL(/\/adgangur$/u);
    const changed = "breytt-lykilorð-3";
    await user.getByLabel("Núverandi lykilorð").fill("ekki-rétta-lykilorðið");
    await user.getByLabel("Nýtt lykilorð (minnst 10 stafir)").fill(changed);
    await user.getByLabel("Nýtt lykilorð aftur").fill(changed);
    await user.getByRole("button", { name: "Breyta lykilorði" }).click();
    await expect(user.locator("main").getByRole("alert")).toHaveText(
      "Núverandi lykilorð er rangt.",
    );
    await user.getByLabel("Núverandi lykilorð").fill(reset);
    await user.getByLabel("Nýtt lykilorð (minnst 10 stafir)").fill(changed);
    await user.getByLabel("Nýtt lykilorð aftur").fill(changed);
    await user.getByRole("button", { name: "Breyta lykilorði" }).click();
    await expect(user.getByRole("status")).toContainText(
      "Lykilorðinu var breytt",
    );
    // This session stays signed in; the new password works.
    await user.goto("/minar-eignir");
    await expect(
      user.getByRole("heading", { name: "Mínar eignir" }),
    ).toBeVisible();
    await user.getByRole("button", { name: "Skrá út" }).click();
    await signIn(user, userEmail, changed, "/minar-eignir");
  } finally {
    await context.close();
  }
});

test("new admin and account pages refuse visitors without a session", async ({
  page,
  request,
}) => {
  const tree = encodeURIComponent(
    JSON.stringify([
      "",
      { children: ["kerfisstjorn", { children: ["__PAGE__", {}] }] },
    ]),
  );
  for (const [path, marker] of [
    ["/kerfisstjorn/stillingar", "matching.auto_accept_threshold"],
    ["/kerfisstjorn/gagnalindir", "Áætlun verka"],
    ["/kerfisstjorn/innlestrar", "Hver lota er ein sótt skrá"],
  ]) {
    const r = await request.get(path, {
      headers: { RSC: "1", "Next-Router-State-Tree": tree },
    });
    const body = await r.text();
    expect(body, path).not.toContain(marker);
    expect(body, path).not.toContain("hms_kaupskra_import");
  }
  await page.goto("/adgangur");
  await expect(page).toHaveURL(/\/innskraning\?next=%2Fadgangur/u);
  await page.goto("/innskraning/endurstilla/ekki-til");
  await expect(page.getByText("Hlekkurinn er ógildur")).toBeVisible();
});
