// Saved maintenance plans and register prefill in a real browser. Needs a
// server with DATABASE_URL (migration 0009) and the same DATABASE_URL here;
// creates synthetic e2e-*@example.test users and removes them afterwards.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { createInvitation } from "../../lib/auth/accounts";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const stamp = Date.now();
const password = "prófunar-lykilorð-1";
let db: pg.Pool;
let fastnum = "";

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  // A unit in a building with several registered units of known size.
  const r = await db.query<{ fastnum: string }>(
    `SELECT min(u.fastnum) AS fastnum FROM core.property_units u
     WHERE u.building_id IS NOT NULL AND u.area_m2 > 0
     GROUP BY u.building_id HAVING count(*) BETWEEN 3 AND 12 AND bool_and(u.area_m2 > 0)
     ORDER BY 1 LIMIT 1`,
  );
  fastnum = r.rows[0]?.fastnum ?? "";
});
test.afterAll(async () => {
  // Only this run's users: other specs may be running in parallel.
  const own = `e2e-plan-%${stamp}@example.test`;
  await db.query("DELETE FROM app.invitations WHERE email LIKE $1", [own]);
  await db.query("DELETE FROM app.users WHERE email LIKE $1", [own]);
  await db.end();
});

async function signUp(
  page: Page,
  email: string,
  role: "user" | "admin" = "user",
) {
  const token = await createInvitation(db, email, role, null);
  await page.goto(`/innskraning/bod/${token}`);
  await page.getByLabel("Lykilorð (minnst 10 stafir)").fill(password);
  await page.getByLabel("Lykilorð aftur").fill(password);
  await page.getByRole("button", { name: "Stofna aðgang" }).click();
  await expect(page).toHaveURL(/\/minar-eignir$/u);
}

test("signed-out users are invited to sign in to save", async ({ page }) => {
  await page.goto("/vidhald");
  await expect(
    page.getByRole("link", { name: "Skráðu þig inn" }),
  ).toHaveAttribute("href", "/innskraning?next=%2Fvidhald");
  await expect(page.getByRole("button", { name: "Vista áætlun" })).toHaveCount(
    0,
  );
});

test("register prefill, assumptions, save, reopen and delete a private plan", async ({
  page,
  browser,
}) => {
  test.skip(!fastnum, "no building with several units loaded");
  const errors: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await signUp(page, `e2e-plan-${stamp}@example.test`);
  await page.goto(`/vidhald?fastnum=${fastnum}`);

  // Units of the same building with area-based shares, applied on request.
  const register = page.getByText(/eignir skráðar í sama matshluta/u);
  await register.click();
  await page.getByRole("button", { name: /^Nota \d+ íbúðir/u }).click();
  const units = Number(await page.getByLabel("Fjöldi íbúða").inputValue());
  expect(units).toBeGreaterThanOrEqual(3);

  // A component with a labelled service-life assumption.
  await page.getByLabel("Byggingarhluti").selectOption("Gler");
  await page
    .getByLabel("Einingarverð (kr.)", { exact: true })
    .fill("1.400.000");
  await page.getByLabel("Skipting kostnaðar").selectOption("owned");
  await page.getByText("Ástand, ending og skoðun").click();
  await expect(page.getByText(/ekki staðfest íslensk heimild/u)).toBeVisible();
  await page.getByRole("button", { name: "Nota viðmið" }).click();
  await expect(page.getByLabel("Dæmigerð ending (ár)")).toHaveValue("25");
  const payments = page.getByRole("table", { name: "Kostnaður eftir íbúð" });
  await expect(payments.locator("tbody tr")).toHaveCount(units + 1);
  await expect(payments.locator("tbody tr").last()).toContainText(
    "1.400.000 kr.",
  );

  // Save, then the address bar points at the saved plan.
  await page.getByLabel("Heiti áætlunar").fill("Prófun glugga");
  await page.getByRole("button", { name: "Vista áætlun" }).click();
  await expect(page).toHaveURL(/\/vidhald\?plan=\d+$/u);
  const planUrl = page.url();
  await page.reload();
  await expect(
    page.getByLabel("Einingarverð (kr.)", { exact: true }),
  ).toHaveValue("1.400.000");
  await expect(page.getByLabel("Fjöldi íbúða")).toHaveValue(String(units));
  await expect(page.getByLabel("Heiti áætlunar")).toHaveValue("Prófun glugga");

  // Edit and save changes under the same id.
  await page
    .getByLabel("Einingarverð (kr.)", { exact: true })
    .fill("1.500.000");
  await page.getByRole("button", { name: "Vista breytingar" }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Áætlun vistuð." }),
  ).toBeVisible();
  await page.reload();
  expect(page.url()).toBe(planUrl);
  await expect(
    page.getByLabel("Einingarverð (kr.)", { exact: true }),
  ).toHaveValue("1.500.000");

  // Another user cannot open it by its id.
  const other = await browser.newPage();
  await signUp(other, `e2e-plan-other-${stamp}@example.test`);
  await other.goto(planUrl);
  await expect(
    other.getByText("Áætlunin fannst ekki á þínum aðgangi."),
  ).toBeVisible();
  await expect(
    other.getByLabel("Einingarverð (kr.)", { exact: true }),
  ).toHaveValue("");
  await other.close();

  // Delete from the saved list.
  await page.getByText(/Vistaðar áætlanir \(1\)/u).click();
  await page.getByRole("button", { name: "Eyða" }).click();
  await expect(page.getByText(/Vistaðar áætlanir/u)).toHaveCount(0);
  expect(errors).toEqual([]);
});

test("administrators override a service-life assumption and planners see it", async ({
  page,
}) => {
  await signUp(page, `e2e-plan-admin-${stamp}@example.test`, "admin");
  await page.goto("/kerfisstjorn/vidhald");
  await expect(
    page.getByRole("heading", { name: "Viðhaldsforsendur" }),
  ).toBeVisible();
  await page.getByLabel("Dæmigerð ending, Gler").fill("40");
  const row = page.getByRole("row", { name: /Gler/u });
  await row.getByRole("button", { name: "Vista" }).click();
  await expect(row.getByRole("alert")).toContainText("Minnsta ≤ dæmigerð");
  await page.getByLabel("Dæmigerð ending, Gler").fill("30");
  await page.getByLabel("Heimild, Gler").fill("Prófunarheimild");
  await page.getByLabel("Grundvöllur, Gler").selectOption("verified");
  await row.getByRole("button", { name: "Vista" }).click();
  await expect(page.getByRole("row", { name: /Gler/u })).toContainText(
    "Staðfest heimild",
  );
  try {
    await page.goto("/vidhald");
    await page.getByLabel("Byggingarhluti").selectOption("Gler");
    await page.getByText("Ástand, ending og skoðun").click();
    await expect(page.getByText(/Heimild: Prófunarheimild/u)).toBeVisible();
  } finally {
    await page.goto("/kerfisstjorn/vidhald");
    await page
      .getByRole("row", { name: /Gler/u })
      .getByRole("button", { name: "Nota sjálfgefið" })
      .click();
    await expect(page.getByRole("row", { name: /Gler/u })).toContainText(
      "Sjálfgefin forsenda",
    );
  }
});
