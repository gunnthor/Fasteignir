// Session 10: notification preferences and unsubscribe handling (§9, §25;
// D39, migration 0022) — website-only watches, per-watch frequency and
// events, the account-wide email switch, the unsubscribe page behind the
// link in every email and the one-click endpoint. Needs a server with
// DATABASE_URL (migrations up to 0022). Creates and deletes only its own
// e2e-s10-*@example.test users.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { createInvitation } from "../../lib/auth/accounts";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const stamp = Date.now();
let db: pg.Pool;
let n = 0;

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: url, max: 2 });
});
test.afterAll(async () => {
  const own = `e2e-s10-%-${stamp}@example.test`;
  await db.query("DELETE FROM app.invitations WHERE email LIKE $1", [own]);
  await db.query("DELETE FROM app.users WHERE email LIKE $1", [own]);
  await db.end();
});

async function signIn(page: Page) {
  const email = `e2e-s10-${n++}-${stamp}@example.test`;
  const token = await createInvitation(db, email, "user", null);
  await page.goto(`/innskraning/bod/${token}`);
  await page
    .getByLabel("Lykilorð (minnst 10 stafir)")
    .fill("prófunar-lykilorð-1");
  await page.getByLabel("Lykilorð aftur").fill("prófunar-lykilorð-1");
  await page.getByRole("button", { name: "Stofna aðgang" }).click();
  await expect(page).toHaveURL(/\/minar-eignir$/u);
  return email;
}

const account = async (email: string) =>
  (
    await db.query<{
      user_id: number;
      unsubscribe_token: string;
      email_notifications: boolean;
    }>(
      "SELECT user_id, unsubscribe_token, email_notifications FROM app.users WHERE email = $1",
      [email],
    )
  ).rows[0];

test("watch settings and the email switch on Mínar eignir", async ({
  page,
}) => {
  const email = await signIn(page);
  // A website-only postcode watch.
  const add = page.locator("form", {
    has: page.getByRole("heading", { name: "Vakta götu eða póstnúmer" }),
  });
  await add.getByRole("textbox", { name: "Póstnúmer" }).fill("108");
  await add.getByLabel("Tíðni").selectOption("web");
  await add.getByRole("button", { name: "Vakta", exact: true }).click();
  const row = page.locator("tbody tr", {
    has: page.getByRole("cell", { name: "Póstnúmer", exact: true }),
  });
  await expect(row.getByLabel("Tíðni")).toHaveValue("web");

  // Change it to a weekly digest about new advertisements only.
  await row.getByLabel("Tíðni").selectOption("weekly");
  await row.locator("summary", { hasText: "Láta vita um" }).click();
  for (const box of await row.getByRole("checkbox").all())
    if (await box.isChecked()) await box.uncheck();
  // An empty choice is refused with a message.
  await row.getByRole("button", { name: "Vista" }).click();
  await expect(row.getByRole("alert")).toContainText("minnst eina");
  await row.getByRole("checkbox", { name: "Ný auglýsing" }).check();
  await row.getByRole("button", { name: "Vista" }).click();
  await expect(row.getByRole("status")).toContainText("Vistað");
  await page.reload();
  const again = page.locator("tbody tr", {
    has: page.getByRole("cell", { name: "Póstnúmer", exact: true }),
  });
  await expect(again.getByLabel("Tíðni")).toHaveValue("weekly");
  await expect(again.locator("summary")).toContainText("(1)");

  // The account-wide switch.
  const settings = page.getByTestId("email-settings");
  await expect(settings).toContainText(email);
  await settings.getByRole("button", { name: "Hætta að fá tölvupóst" }).click();
  await expect(settings).toContainText("Enginn tölvupóstur er sendur");
  expect((await account(email)).email_notifications).toBe(false);
  await settings
    .getByRole("button", { name: "Fá tilkynningar í tölvupósti" })
    .click();
  await expect(settings).toContainText("Tilkynningar eru sendar á");
  expect((await account(email)).email_notifications).toBe(true);
});

test("the unsubscribe link works without signing in, and only by button", async ({
  page,
  browser,
}) => {
  const email = await signIn(page);
  await page.getByRole("textbox", { name: "Póstnúmer" }).fill("105");
  await page.getByRole("button", { name: "Vakta", exact: true }).click();
  await expect(
    page.getByRole("cell", { name: "Póstnúmer", exact: true }),
  ).toBeVisible();
  const { unsubscribe_token: token, user_id } = await account(email);
  const watch = (
    await db.query<{ watch_id: number }>(
      "SELECT watch_id FROM app.watchlist_items WHERE user_id = $1",
      [user_id],
    )
  ).rows[0].watch_id;

  // A fresh browser without the session, like a mail client's.
  const ctx = await browser.newContext();
  const anon = await ctx.newPage();
  await anon.goto(`/tilkynningar/afskra/${token}?vakt=${watch}`);
  await expect(anon.getByRole("heading", { level: 1 })).toHaveText(
    "Afþakka tölvupóst",
  );
  // The address is masked; opening the page changed nothing.
  await expect(anon.locator("main")).toContainText("e••••••@example.test");
  await expect(anon.locator("main")).not.toContainText(email);
  expect((await account(email)).email_notifications).toBe(true);

  await anon
    .getByRole("button", { name: "Hætta tölvupósti um þessa vöktun" })
    .click();
  await expect(anon.getByRole("status")).toContainText(
    "sendir ekki lengur tölvupóst",
  );
  const w = await db.query<{ frequency: string }>(
    "SELECT frequency FROM app.watchlist_items WHERE watch_id = $1",
    [watch],
  );
  expect(w.rows[0].frequency).toBe("web");
  expect((await account(email)).email_notifications).toBe(true);

  await anon.goto(`/tilkynningar/afskra/${token}`);
  await anon
    .getByRole("button", { name: "Hætta öllum tölvupósti frá Fasteign" })
    .click();
  await expect(anon.getByRole("status")).toContainText(
    "Enginn tölvupóstur verður sendur",
  );
  expect((await account(email)).email_notifications).toBe(false);

  // Signed in, the page says how email was turned off.
  await page.reload();
  await expect(page.getByTestId("email-settings")).toContainText(
    "afþakkað með hlekk",
  );

  // Another account's watch id is not offered.
  const other = await db.query<{ watch_id: number }>(
    "SELECT watch_id FROM app.watchlist_items WHERE user_id <> $1 LIMIT 1",
    [user_id],
  );
  if (other.rowCount) {
    await anon.goto(
      `/tilkynningar/afskra/${token}?vakt=${other.rows[0].watch_id}`,
    );
    await expect(
      anon.getByRole("button", { name: "Hætta tölvupósti um þessa vöktun" }),
    ).toHaveCount(0);
  }
  // A wrong token.
  await anon.goto(`/tilkynningar/afskra/${"0".repeat(64)}`);
  await expect(anon.locator("main")).toContainText("Hlekkurinn er ógildur");
  await ctx.close();
});

test("one-click unsubscribe endpoint (RFC 8058)", async ({ request, page }) => {
  const email = await signIn(page);
  const { unsubscribe_token: token } = await account(email);
  const bad = await request.post(
    `/api/tilkynningar/afskra?t=${"f".repeat(64)}`,
    {
      form: { "List-Unsubscribe": "One-Click" },
    },
  );
  expect(bad.status()).toBe(404);
  expect((await account(email)).email_notifications).toBe(true);
  const ok = await request.post(`/api/tilkynningar/afskra?t=${token}`, {
    form: { "List-Unsubscribe": "One-Click" },
  });
  expect(ok.status()).toBe(200);
  expect((await account(email)).email_notifications).toBe(false);
  // A GET goes to the confirmation page and changes nothing.
  const get = await request.get(`/api/tilkynningar/afskra?t=${token}`, {
    maxRedirects: 0,
  });
  expect(get.status()).toBe(303);
  expect(get.headers().location).toBe(`/tilkynningar/afskra/${token}`);
});

// D40: the user's own estimate on Mínar eignir — saved assumptions and
// exclusions, shown apart from the shared estimate and carried to /verdmat.
test("own assumptions and exclusions on a Mínar eignir property", async ({
  page,
  request,
}) => {
  const r = await db.query<{ fastnum: string }>(
    `SELECT DISTINCT ON (fastnum) fastnum FROM analytics.property_valuations
     WHERE available AND model LIKE 'ensemble%' ORDER BY fastnum, valued_on DESC LIMIT 40`,
  );
  let fastnum: string | null = null;
  for (const x of r.rows) {
    const res = await request.get(`/api/properties?id=${x.fastnum}`);
    const p = res.ok() ? (await res.json()).property : null;
    if (p?.rooms && p?.built && p?.area && !p.bundle) {
      fastnum = x.fastnum;
      break;
    }
  }
  test.skip(!fastnum, "no valued unit the property index knows");
  await signIn(page);
  await page.getByLabel("Fastanúmer").fill(fastnum!);
  await page.getByLabel("Tengsl").selectOption("owner");
  await page.getByRole("button", { name: "Bæta við", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Eign bætt við." }),
  ).toBeVisible();
  await page.getByTestId("my-property-link").first().click();
  await expect(
    page.getByRole("heading", { name: "Þínar forsendur í verðmati" }),
  ).toBeVisible();

  // Assumptions: a bad value is refused and kept in the field.
  const form = page.getByTestId("assumptions-form");
  await form.getByLabel("Endurnýjað eldhús (m.kr.)").fill("abc");
  await form.getByRole("button", { name: "Vista forsendur" }).click();
  await expect(form.getByRole("alert")).toContainText("Ógilt gildi");
  await expect(form.getByLabel("Endurnýjað eldhús (m.kr.)")).toHaveValue("abc");
  await form.getByLabel("Endurnýjað eldhús (m.kr.)").fill("2,5");
  await form.getByRole("button", { name: "Vista forsendur" }).click();
  await expect(form.getByRole("status")).toContainText("Forsendur vistaðar");
  await expect(page.getByTestId("assumptions-estimate")).toContainText(
    "+2.500.000 kr.",
  );
  // No exclusions yet: no own estimate beside the shared one.
  await expect(page.getByTestId("personal-estimate")).toHaveCount(0);

  // Exclude the heaviest comparable.
  const ex = page.getByTestId("exclusions-form");
  await ex.getByRole("checkbox").first().check();
  await ex.getByRole("button", { name: "Vista útilokanir" }).click();
  await expect(ex.getByRole("status")).toContainText("Vistað");
  await expect(page.getByTestId("personal-estimate")).toContainText(
    "án 1 útilokaðra eigna",
  );
  await expect(page.getByTestId("personal-estimate")).toContainText(
    /\d{1,3}(\.\d{3})+ kr\./u,
  );
  await expect(ex).toContainText("(útilokuð)");

  // /verdmat opens with them.
  const link = page.getByRole("link", {
    name: /Skoða verðmatið með þínum forsendum/u,
  });
  await expect(link).toHaveAttribute("href", /exclude=/u);
  await expect(link).toHaveAttribute("href", /forsendur=kitchen%3A2\.5/u);
  await link.click();
  await expect(page.getByTestId("comparable-rerun")).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByText("Án útilokaðra")).toBeVisible();
  await expect(
    page.getByTestId("own-assumptions").getByLabel("Endurnýjað eldhús (m.kr.)"),
  ).toHaveValue("2,5");
  await expect(page.getByTestId("own-assumptions")).toContainText(
    "Með þínum forsendum",
  );

  // The list shows the own estimate too.
  await page.goto("/minar-eignir");
  await expect(page.getByTestId("personal-estimate-cell")).toContainText(
    "þitt mat",
  );
});
