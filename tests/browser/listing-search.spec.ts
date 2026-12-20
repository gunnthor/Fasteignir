// /auglysingar (advertisement search) and the listing-market section of
// /markadur in a real browser. Needs a server with DATABASE_URL whose
// database has collected listings and migration 0011; asserts structure,
// not counts, so it runs against the real local data.
import { expect, test } from "@playwright/test";
import pg from "pg";
import { createInvitation } from "../../lib/auth/accounts";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const stamp = Date.now();
let db: pg.Pool;
let n = 0;

test.beforeAll(() => {
  db = new pg.Pool({ connectionString: url, max: 2 });
});
test.afterAll(async () => {
  const own = `e2e-search-%-${stamp}@example.test`;
  await db.query("DELETE FROM app.invitations WHERE email LIKE $1", [own]);
  await db.query("DELETE FROM app.users WHERE email LIKE $1", [own]);
  await db.end();
});

// The archive is for signed-in users only (unlicensed source).
test.beforeEach(async ({ page }, info) => {
  if (info.title.startsWith("signed-out")) return;
  const token = await createInvitation(
    db,
    `e2e-search-${n++}-${stamp}@example.test`,
    "user",
    null,
  );
  await page.goto(`/innskraning/bod/${token}`);
  await page
    .getByLabel("Lykilorð (minnst 10 stafir)")
    .fill("prófunar-lykilorð-1");
  await page.getByLabel("Lykilorð aftur").fill("prófunar-lykilorð-1");
  await page.getByRole("button", { name: "Stofna aðgang" }).click();
  await expect(page).toHaveURL(/\/minar-eignir$/u);
});

test("signed-out visitors are sent to sign in", async ({ page }) => {
  await page.goto("/auglysingar?verd_til=80");
  await expect(page).toHaveURL(/\/innskraning\?next=%2Fauglysingar/u);
});

test("search: filters, unknown data, paging, map and property links", async ({
  page,
}) => {
  await page.goto("/auglysingar");
  await expect(
    page.getByRole("heading", { name: "Auglýsingasafn", level: 1 }),
  ).toBeVisible();
  // The observation window is stated plainly.
  await expect(page.getByTestId("observation-window")).toContainText(
    "Söfnun hófst",
  );
  const summary = page.getByTestId("result-summary");
  await expect(summary).toContainText(/\d+ eign/u);
  const rows = page.getByTestId("listing-results").locator("tbody tr");
  expect(await rows.count()).toBeGreaterThan(0);
  expect(await rows.count()).toBeLessThanOrEqual(50);
  // Icelandic number formatting: dots between thousands, "kr.".
  await expect(rows.first()).toContainText(/\d{1,3}(\.\d{3})+ kr\./u);

  // A filtered search through the form; the URL carries the filters.
  const form = page.getByRole("search", { name: "Leit í auglýsingum" });
  await form.getByLabel("Ásett verð (m.kr.) til").fill("80");
  await form.getByLabel("Fjölbýli").check();
  await form.getByLabel("Röðun").selectOption("verd_upp");
  await form.getByRole("button", { name: "Leita" }).click();
  await expect(page).toHaveURL(/verd_til=80/u);
  await expect(page).toHaveURL(/tegund=apartment/u);
  const prices = await page
    .getByTestId("listing-results")
    .locator("tbody tr td:nth-child(4)")
    .allInnerTexts();
  const values = prices
    .map((t) => /^([\d.]+) kr\./u.exec(t)?.[1])
    .filter(Boolean)
    .map((v) => Number(v!.replaceAll(".", "")));
  expect(values.length).toBeGreaterThan(0);
  expect(values.every((v) => v <= 80_000_000)).toBe(true);
  expect([...values].sort((a, b) => a - b)).toEqual(values);
  for (const t of await page
    .getByTestId("listing-results")
    .locator("tbody tr td:nth-child(2)")
    .allInnerTexts())
    expect(t).toBe("Fjölbýli");

  // Invalid input is reported, not silently used.
  await page.goto("/auglysingar?verd_fra=abc&pnr=1x5");
  await expect(page.getByTestId("search-errors")).toContainText("Verð frá");
  await expect(page.getByTestId("search-errors")).toContainText("1x5");

  // Listed > 90 days: with hours of history nothing is certain; unknown
  // listings are offered, not counted as "no".
  await page.goto("/auglysingar?yfir90=1");
  const unknownLink = page.getByRole("link", { name: "taka þær með" });
  if (await unknownLink.count()) {
    await unknownLink.click();
    await expect(page).toHaveURL(/othekkt=1/u);
    await expect(page.getByTestId("result-summary")).toContainText(
      "gögn vantar",
    );
    await expect(
      page.getByTestId("listing-results").locator("tbody tr").first(),
    ).toContainText("≥");
  }

  // Paging.
  await page.goto("/auglysingar");
  const next = page.getByRole("link", { name: "Næsta →" });
  if (await next.count()) {
    await next.click();
    await expect(page).toHaveURL(/sida=2/u);
    await expect(page.getByText(/Síða 2 af \d+/u)).toBeVisible();
  }

  // Links to the property page where the advertisement is matched.
  const propertyLink = page
    .getByTestId("listing-results")
    .locator('a[href^="/eign/"]')
    .first();
  await page.goto("/auglysingar?stada=allar");
  if (await propertyLink.count())
    expect(await propertyLink.getAttribute("href")).toMatch(/^\/eign\/\d{7}$/u);

  // Map view.
  await page.goto("/auglysingar");
  await page
    .getByRole("navigation", { name: "Birting" })
    .getByRole("link", { name: "Kort", exact: true })
    .click();
  await expect(page).toHaveURL(/synd=kort/u);
  const map = page.getByTestId("listing-map");
  await expect(map).toBeVisible();
  await expect(map.locator(".map-canvas")).not.toHaveAttribute(
    "data-points",
    "0",
    { timeout: 15000 },
  );
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true);
});

test("market: listing section with sample sizes and selectors", async ({
  page,
}) => {
  await page.goto("/markadur");
  const section = page.locator("#auglysingamarkadur");
  await expect(
    section.getByRole("heading", { name: "Auglýsingamarkaðurinn" }),
  ).toBeVisible({ timeout: 20000 });
  await expect(section.getByTestId("observation-window")).toContainText(
    "fyrst að safna",
  );
  await expect(section).toContainText("eignir í auglýsingu nú");
  await expect(section.locator("table").first()).toContainText("n = ");
  // Switch to postcodes: a per-postcode table appears.
  await section.getByRole("link", { name: "Póstnúmer", exact: true }).click();
  await expect(page).toHaveURL(/ag=postcode/u);
  await expect(
    section.getByRole("heading", { name: /^Eftir póstnúmer/u }),
  ).toBeVisible();
  await expect(
    section.getByRole("link", { name: "Póstnúmer", exact: true }),
  ).toHaveAttribute("aria-current", "true");
  await expect(
    section.locator("table").first().locator("tbody th").first(),
  ).toHaveText(/^\d{3} /u);
  await section.getByRole("link", { name: "3 mánuðir" }).click();
  await expect(page).toHaveURL(/at=3/u);
  await expect(
    section.getByRole("link", { name: "Leita í öllum auglýsingum →" }),
  ).toHaveAttribute("href", "/auglysingar");
});
