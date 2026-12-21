// Session 5: property comparison (/samanburdur/eignir, §16) with the
// ownership cost comparison and saved comparisons, and contractor quote
// comparison on a Mínar eignir property page. Needs a server with
// DATABASE_URL whose database has Kaupskrá and a valuations_refresh run
// (migrations up to 0016). Creates and deletes only its own
// e2e-s5-*@example.test users.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { createInvitation } from "../../lib/auth/accounts";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const stamp = Date.now();
let db: pg.Pool;
let n = 0;
let units: string[] = []; // valued units in the scope

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  const r = await db.query<{ fastnum: string }>(
    `SELECT DISTINCT ON (u.property_type) v.fastnum FROM analytics.property_valuations v
     JOIN core.property_units u USING (fastnum)
     WHERE v.available AND u.property_type IN ('apartment', 'house')
     ORDER BY u.property_type, v.comparables DESC, v.fastnum`,
  );
  const more = await db.query<{ fastnum: string }>(
    `SELECT v.fastnum FROM analytics.property_valuations v WHERE v.available
       AND NOT v.fastnum = ANY($1::text[]) ORDER BY v.fastnum LIMIT 2`,
    [r.rows.map((x) => x.fastnum)],
  );
  units = [...r.rows, ...more.rows].map((x) => x.fastnum).slice(0, 3);
});
test.afterAll(async () => {
  const own = `e2e-s5-%-${stamp}@example.test`;
  await db.query("DELETE FROM app.invitations WHERE email LIKE $1", [own]);
  await db.query("DELETE FROM app.users WHERE email LIKE $1", [own]);
  await db.end();
});

async function signIn(page: Page) {
  const token = await createInvitation(
    db,
    `e2e-s5-${n++}-${stamp}@example.test`,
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
}

test("comparison requires sign-in", async ({ page }) => {
  await page.goto("/samanburdur/eignir?f=2000001");
  await expect(page).toHaveURL(/\/innskraning\?next=/u);
});

test("compare properties, fill in costs, save, reopen; private to the user", async ({
  page,
  browser,
}) => {
  test.skip(units.length < 2, "fewer than two valued units");
  await signIn(page);
  // Add the first unit to Mínar eignir; the picker offers it.
  await page.getByLabel("Fastanúmer").fill(units[0]);
  await page.getByLabel("Tengsl").selectOption("comparing");
  await page.getByRole("button", { name: "Bæta við" }).click();
  await expect(page.getByRole("status")).toContainText("Eign bætt við");
  await page.getByRole("link", { name: "Bera saman eignir" }).click();
  await expect(page).toHaveURL(/\/samanburdur\/eignir$/u);
  const picker = page.getByTestId("compare-picker");
  await picker.getByRole("checkbox").first().check();
  await picker
    .getByLabel("Fastanúmer annarra eigna")
    .fill(units.slice(1).join(", "));
  await picker.getByRole("button", { name: "Bera saman" }).click();
  await expect(page).toHaveURL(/f=/u);

  const table = page.getByTestId("compare-table");
  await expect(table.locator("thead th")).toHaveCount(units.length + 1);
  for (const f of units) {
    await expect(table).toContainText(f);
    await expect(page.getByTestId(`estimate-${f}`)).toContainText("kr.");
  }
  await expect(table).toContainText("Fasteignamat");
  await expect(table).toContainText("Framkvæmdasaga");

  // Costs: a lower offer and maintenance give a lower total and a saving.
  const [a, b] = units;
  await page.getByTestId(`cost-offer-${a}`).fill("60.000.000");
  await page.getByTestId(`cost-ten-${a}`).fill("1.200.000");
  await page.getByTestId(`cost-immediate-${a}`).fill("2.000.000");
  await page.getByTestId(`cost-offer-${b}`).fill("70.000.000");
  await page.getByTestId(`cost-ten-${b}`).fill("3.600.000");
  await expect(page.getByTestId(`cost-total-${a}`)).toContainText(
    "63.200.000 kr.",
  );
  await expect(page.getByTestId(`cost-total-${a}`)).toContainText("lægst");
  await expect(page.getByTestId(`cost-total-${b}`)).toContainText(
    "73.600.000 kr.",
  );
  // (2 000 000 + 1 200 000) / 120 = 26 667; 3 600 000 / 120 = 30 000.
  await expect(page.getByTestId(`cost-saving-${a}`)).toContainText("3.333 kr.");
  // The renovation already reflected in the offer is not added again.
  await page
    .getByRole("checkbox", {
      name: new RegExp(`Tilboðið tekur mið af endurbótum`, "u"),
    })
    .first()
    .check();
  await expect(page.getByTestId(`cost-total-${a}`)).toContainText(
    "61.200.000 kr.",
  );
  // Ten years below five years is refused.
  await page.getByTestId(`cost-five-${b}`).fill("9.000.000");
  await expect(page.getByTestId("cost-results")).toContainText(
    "getur ekki verið lægra",
  );
  await page.getByTestId(`cost-five-${b}`).fill("");

  await page.getByLabel("Heiti").fill("Prófunarsamanburður");
  await page.getByRole("button", { name: "Vista", exact: true }).click();
  await expect(page).toHaveURL(/\?c=\d+$/u);
  const saved = page.url();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    "Prófunarsamanburður",
  );
  await expect(page.getByTestId(`cost-offer-${a}`)).toHaveValue("60000000");
  await expect(page.getByTestId(`cost-total-${a}`)).toContainText(
    "61.200.000 kr.",
  );
  await expect(page.getByTestId("saved-comparisons")).toContainText(
    "Prófunarsamanburður",
  );

  // Another user gets 404 for the saved comparison, but may open the
  // shared link of fastanúmer.
  const other = await browser.newContext();
  const p2 = await other.newPage();
  await signIn(p2);
  const r = await p2.goto(saved);
  expect(r?.status()).toBe(404);
  await p2.goto(`/samanburdur/eignir?f=${units.join(",")}`);
  await expect(p2.getByTestId("compare-table")).toContainText(units[0]);
  await expect(p2.getByTestId(`cost-offer-${a}`)).not.toHaveValue("60000000");
  await other.close();

  // Bad input is explained, not crashed on.
  await page.goto("/samanburdur/eignir?f=123");
  await expect(page.getByTestId("compare-picker")).toContainText(
    "ekki fastanúmer",
  );
});

test("contractor quotes for the same work are compared", async ({ page }) => {
  test.skip(!units.length, "no valued unit");
  await signIn(page);
  await page.getByLabel("Fastanúmer").fill(units[0]);
  await page.getByRole("button", { name: "Bæta við" }).click();
  await expect(page.getByRole("status")).toContainText("Eign bætt við");
  await page.getByTestId("my-property-link").first().click();
  const form = page.getByTestId("record-form");
  for (const [who, amount] of [
    ["Gluggasmiðjan", "4.100.000"],
    ["Glerverk", "3.500.000"],
  ]) {
    await form.getByLabel("Tegund").selectOption("quote");
    await form.getByLabel("Lýsing").fill(`Tilboð í glugga frá ${who}`);
    await form.getByLabel("Byggingarhluti").fill("Gluggar");
    await form.getByLabel("Upphæð (kr.)").fill(amount);
    await form.getByLabel("Verktaki / skoðunaraðili").fill(who);
    await form.getByRole("button", { name: "Skrá færslu" }).click();
    await expect(form.getByRole("status")).toContainText("Færslu bætt við");
  }
  const cmp = page.getByTestId("quote-comparison");
  await expect(cmp).toContainText("Gluggar · 2 tilboð");
  const rows = cmp.locator("tbody tr");
  await expect(rows.first()).toContainText("Glerverk");
  await expect(rows.first()).toContainText("lægst");
  await expect(rows.nth(1)).toContainText("+600.000 kr. (+17,1%)");
});
