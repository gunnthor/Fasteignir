// Session 6: renovation history entered on the property page, reviewed by an
// administrator (/kerfisstjorn/framkvaemdir) and used by the renovation
// filters on /auglysingar (§11, §12; D29, migration 0017), and the admin
// sections Verðmatslíkön and Tilkynningar (§21). Needs a server with
// DATABASE_URL whose database has advertisements matched to units. Creates
// only e2e-s6-*@example.test users and deletes them and their claims after.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { hashPassword } from "../../lib/auth/crypto";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const stamp = Date.now();
const userEmail = `e2e-s6-user-${stamp}@example.test`;
const adminEmail = `e2e-s6-admin-${stamp}@example.test`;
const password = "prófunar-lykilorð-1";
const YEAR = new Date().getUTCFullYear();
let db: pg.Pool;
let target: { fastnum: string; postcode: string; address: string } | null =
  null;

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  const hash = await hashPassword(password);
  for (const [email, role] of [
    [userEmail, "user"],
    [adminEmail, "admin"],
  ])
    await db.query(
      "INSERT INTO app.users (email, role, password_hash, password_changed_at) VALUES ($1, $2, $3, now())",
      [email, role, hash],
    );
  // An advertised flat matched to a registered unit in a known building,
  // with no renovation evidence yet, so the filter result is ours.
  const r = await db.query<{
    fastnum: string;
    postcode: string;
    address: string;
  }>(
    `SELECT l.fastnum, l.postcode, l.address_text AS address FROM core.listings l
     JOIN core.property_units u ON u.fastnum = l.fastnum AND u.building_id IS NOT NULL
     WHERE NOT l.fixture AND l.status = 'active' AND l.match_status IN ('auto_accepted', 'accepted')
       AND l.postcode BETWEEN '101' AND '112' AND l.property_type = 'apartment'
       AND NOT EXISTS (SELECT 1 FROM core.renovation_events r WHERE r.building_id = u.building_id OR r.fastnum = l.fastnum)
       -- Advertisement descriptions add claims too since D31.
       AND NOT EXISTS (SELECT 1 FROM analytics.renovation_evidence e
                       WHERE e.building_id = u.building_id OR e.fastnum = l.fastnum OR e.heinum = l.heinum)
     ORDER BY l.fastnum LIMIT 1`,
  );
  target = r.rows[0] ?? null;
});
test.afterAll(async () => {
  const ids = (
    await db.query<{ user_id: number }>(
      "SELECT user_id FROM app.users WHERE email IN ($1, $2)",
      [userEmail, adminEmail],
    )
  ).rows.map((r) => r.user_id);
  await db.query(
    "DELETE FROM core.renovation_events WHERE submitted_by = ANY($1::bigint[])",
    [ids],
  );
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

async function signIn(page: Page, email: string, next: string) {
  await page.goto(`/innskraning?next=${encodeURIComponent(next)}`);
  await page.getByLabel("Netfang").fill(email);
  await page.getByLabel("Lykilorð", { exact: true }).fill(password);
  await page.getByRole("button", { name: "Skrá inn" }).click();
  await expect(page).toHaveURL(new RegExp(`${next}$`, "u"));
}

test("signed out, the property page offers sign-in instead of the entry form", async ({
  page,
}) => {
  test.skip(!target, "no matched advertisement");
  await page.goto(`/eign/${target!.fastnum}`);
  await expect(page.getByText("til að skrá framkvæmdir")).toBeVisible();
  await expect(page.getByTestId("renovation-entry")).toHaveCount(0);
  // §19: the in-page navigation lists only sections that are there.
  const links = page.getByTestId("section-nav").getByRole("link");
  expect(await links.count()).toBeGreaterThanOrEqual(4);
  for (const href of await links.evaluateAll((a) =>
    a.map((x) => x.getAttribute("href")!),
  ))
    await expect(page.locator(href)).toHaveCount(1);
  await page
    .getByTestId("section-nav")
    .getByRole("link", { name: "Framkvæmdir" })
    .click();
  await expect(page).toHaveURL(/#framkvaemdir$/u);
});

test("a user adds renovations from a text, an administrator verifies, the search finds it", async ({
  browser,
}) => {
  test.skip(!target, "no matched advertisement");
  test.setTimeout(90_000);
  const user = await browser.newPage();
  await signIn(user, userEmail, `/eign/${target!.fastnum}`);
  const entry = user.getByTestId("renovation-entry");
  await entry.getByText("Skrá framkvæmdir").click();
  await entry
    .getByLabel("Texti")
    .fill(
      `Þak endurnýjað árið ${YEAR - 2}. Ekki hefur verið skipt um glugga. Líklega var rafmagn yfirfarið.`,
    );
  await entry.getByLabel("Dagsetning texta").fill(`${YEAR}`);
  await entry.getByRole("button", { name: "Greina texta" }).click();
  const preview = entry.getByTestId("renovation-preview");
  await expect(preview).toContainText(`Þak: endurnýjun`);
  await expect(preview).toContainText(`${YEAR - 2}`);
  await expect(preview).toContainText("Gluggar");
  // Keep only the roof.
  await preview.getByRole("checkbox", { name: /Gluggar/u }).uncheck();
  await entry.getByRole("button", { name: "Vista valdar færslur" }).click();
  await expect(entry.getByRole("status")).toContainText(
    "1 færsla skráð; hún bíður staðfestingar",
  );
  const list = user.getByTestId("renovations");
  await expect(list).toContainText("Þak");
  await expect(list).toContainText("bíður staðfestingar");
  await expect(
    list.getByRole("button", { name: "Draga til baka" }),
  ).toHaveCount(1);

  // Not public yet, and not in the search yet.
  const anon = await browser.newPage();
  await anon.goto(`/eign/${target!.fastnum}`);
  await expect(anon.getByTestId("renovations")).toHaveCount(0);
  await user.goto(
    `/auglysingar?pnr=${target!.postcode}&framkv=thak%3A5&tegund=apartment`,
  );
  await expect(user.getByTestId("result-summary")).toBeVisible();
  await expect(user.getByRole("main")).not.toContainText(target!.address);

  // The administrator verifies it.
  const admin = await browser.newPage();
  await signIn(admin, adminEmail, "/kerfisstjorn/framkvaemdir");
  const row = admin.getByRole("row").filter({ hasText: userEmail });
  await expect(row).toContainText("Þak: endurnýjun");
  await row.getByRole("button", { name: "Staðfesta" }).click();
  await expect(row).toHaveCount(0); // left the "Óstaðfest" list
  await admin.goto("/kerfisstjorn/framkvaemdir?stada=verified");
  await expect(
    admin.getByRole("row").filter({ hasText: userEmail }),
  ).toContainText("Staðfest");

  // Now public, and a certain match for "roof renewed within 5 years".
  await anon.reload();
  await expect(anon.getByTestId("renovations")).toContainText("staðfest");
  await user.goto(
    `/auglysingar?pnr=${target!.postcode}&framkv=thak%3A5&tegund=apartment`,
  );
  const hit = user
    .getByTestId("listing-results")
    .getByRole("row")
    .filter({ hasText: target!.address });
  await expect(hit.first()).toContainText(`Þak ${YEAR - 2} (staðfest)`);
  await expect(user.getByTestId("renovation-filters")).toHaveAttribute(
    "open",
    "",
  );
});

test("hand entry validates and the author can withdraw it", async ({
  page,
}) => {
  test.skip(!target, "no matched advertisement");
  await signIn(page, userEmail, `/eign/${target!.fastnum}`);
  const entry = page.getByTestId("renovation-entry");
  await entry.getByText("Skrá framkvæmdir").click();
  await entry.getByLabel("Byggingarhluti").selectOption("bathroom");
  await entry.getByLabel("Hvar").selectOption("unit");
  await entry.getByLabel("Ár", { exact: true }).fill(String(YEAR + 3));
  await entry.getByRole("button", { name: "Skrá framkvæmd" }).click();
  await expect(entry.getByRole("alert")).toContainText(
    "Lokið verk getur ekki verið dagsett í framtíðinni",
  );
  await entry.getByLabel("Ár", { exact: true }).fill(String(YEAR - 1));
  await entry.getByRole("button", { name: "Skrá framkvæmd" }).click();
  await expect(entry.getByRole("status")).toContainText("bíður staðfestingar");
  const item = page
    .getByTestId("renovations")
    .getByRole("listitem")
    .filter({ hasText: "Baðherbergi" });
  await item.getByRole("button", { name: "Draga til baka" }).click();
  await expect(
    page.getByTestId("renovations").getByRole("listitem").filter({
      hasText: "Baðherbergi",
    }),
  ).toHaveCount(0);
});

test("Verðmatslíkön shows the backtest and queues a recalculation", async ({
  page,
}) => {
  await signIn(page, adminEmail, "/kerfisstjorn/verdmat");
  await expect(
    page.getByRole("heading", { name: "Verðmatslíkön" }),
  ).toBeVisible();
  const variants = page
    .getByRole("table")
    .filter({ hasText: "Með vísitölu (hluti samsetta matsins)" });
  await expect(variants).toContainText("Innan 15 %");
  await expect(variants).toContainText(/5,8\d %/u); // MdAPE, comparables with the index
  await expect(page.getByTestId("valuation-outcomes")).toBeVisible();
  // §8.3 (D35–D37): the trees and the ensembles against the comparables.
  await expect(page.getByTestId("gbm-evaluation")).toContainText("D37");
  // D42: with fasteignamat, against the forest and combination without it.
  await expect(
    page
      .getByRole("table")
      .filter({ hasText: "Slembiskógur án fasteignamats (D37)" })
      .first(),
  ).toContainText("Samsett (í notkun)");
  // D37: random forest, LightGBM and CatBoost on the same backtest.
  await expect(page.getByTestId("ml-comparison")).toContainText("Python");
  await expect(
    page
      .getByRole("table")
      .filter({ hasText: "CatBoost með póstnúmeri" })
      .first(),
  ).toContainText("Slembiskógur");
  await expect(page.getByTestId("ml-quarter-wins")).toContainText("LightGBM");
  // D38: the weekly comparison of the three estimates, when it has run.
  await expect(page.getByTestId("valuation-backtests")).toBeVisible();
  if (await page.getByTestId("backtest-summary").count())
    await expect(page.getByTestId("backtest-summary")).toContainText(
      "slembiskógur einn var nákvæmari en samsetta matið",
    );
  await expect(
    page.getByRole("button", { name: "Reikna samanburð núna" }),
  ).toBeVisible();
  // D36: the trained tree models and a button to retrain.
  await expect(
    page.getByRole("button", { name: "Þjálfa líkan núna" }),
  ).toBeVisible();
  await page.getByRole("button", { name: "Prufukeyrsla" }).click();
  await expect(page.getByText("Í biðröð")).toBeVisible();
});

test("Tilkynningar shows the outbox and retries a failed message", async ({
  page,
}) => {
  const user = await db.query<{ user_id: number }>(
    "SELECT user_id FROM app.users WHERE email = $1",
    [userEmail],
  );
  await db.query(
    `INSERT INTO app.notification_outbox (user_id, to_address, subject, body_text, kind, dedupe_key, status, attempts, last_error)
     VALUES ($1, $2, 'Prófun: mistókst', 'Prófun', 'instant', $3, 'failed', 5, 'Prófunarvilla')`,
    [user.rows[0].user_id, userEmail, `e2e-s6-${stamp}`],
  );
  await signIn(page, adminEmail, "/kerfisstjorn/tilkynningar");
  await expect(page.getByTestId("email-status")).toContainText(
    "notifications.email_enabled",
  );
  const row = page
    .getByTestId("outbox")
    .getByRole("row")
    .filter({ hasText: "Prófun: mistókst" });
  await expect(row).toContainText("Prófunarvilla");
  await row.getByRole("button", { name: "Reyna aftur" }).click();
  await expect(row).toHaveCount(0); // no longer failed
  await page.getByRole("link", { name: /^Í biðröð/u }).click();
  const pending = page
    .getByTestId("outbox")
    .getByRole("row")
    .filter({ hasText: "Prófun: mistókst" });
  await pending.getByRole("button", { name: "Hætta við" }).click();
  await expect(pending).toHaveCount(0);
  const r = await db.query<{ status: string }>(
    "SELECT status FROM app.notification_outbox WHERE dedupe_key = $1",
    [`e2e-s6-${stamp}`],
  );
  expect(r.rows[0].status).toBe("suppressed");
});

test("estimated maintenance need and floor filter the advertisement search", async ({
  page,
}) => {
  await signIn(page, userEmail, "/minar-eignir");
  await page.goto("/auglysingar?vidhald=mikil");
  const filters = page.getByTestId("renovation-filters");
  await expect(filters).toHaveAttribute("open", "");
  await expect(filters.getByLabel("Áætluð viðhaldsþörf")).toHaveValue("mikil");
  // The saved-search name describes it.
  await expect(page.getByTestId("save-search").getByLabel("Heiti")).toHaveValue(
    "mikil áætluð viðhaldsþörf",
  );
  const due = page.getByTestId("maintenance-due");
  if ((await due.count()) > 0)
    await expect(due.first()).toContainText(/[Ss]kv\. aldri/u);
  // The floor range comes from the register and survives the URL.
  await page.goto("/auglysingar?haed_fra=2&haed_til=4");
  await expect(
    page.getByLabel("Hæð (0 = kjallari, 1 = 1. hæð) frá"),
  ).toHaveValue("2");
  await expect(page.getByTestId("save-search").getByLabel("Heiti")).toHaveValue(
    "2. hæð–4. hæð",
  );
  // Discovery: another unit of the building sold, or the ad needs a look.
  await page.goto("/auglysingar?athuga=1");
  await expect(page.getByLabel(/Þarfnast nánari skoðunar/u)).toBeChecked();
  const odd = page.getByTestId("investigate");
  if ((await odd.count()) > 0)
    await expect(odd.first()).toContainText(/Athugið: (stærð|ásett verð)/u);
  await page.goto("/auglysingar?sala_husi=1&athuga=1");
  await expect(page.getByTestId("save-search").getByLabel("Heiti")).toHaveValue(
    "nýleg sala í sama húsi · þarfnast nánari skoðunar",
  );
});
