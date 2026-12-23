// Accounts, Mínar eignir and the admin dashboard in a real browser.
// Needs a server with DATABASE_URL and the same DATABASE_URL here; creates
// synthetic e2e-*@example.test users and removes them afterwards.
import { expect, test } from "@playwright/test";
import pg from "pg";
import { createInvitation } from "../../lib/auth/accounts";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const stamp = Date.now();
const adminEmail = `e2e-admin-${stamp}@example.test`;
const userEmail = `e2e-user-${stamp}@example.test`;
const password = "prófunar-lykilorð-1";
let db: pg.Pool;
let fastnum = "";

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  const r = await db.query<{ fastnum: string }>(
    `SELECT u.fastnum FROM core.property_units u JOIN core.transaction_properties tp USING (fastnum)
     WHERE u.heinum IS NOT NULL ORDER BY u.fastnum LIMIT 1`,
  );
  fastnum = r.rows[0]?.fastnum ?? "";
});
test.afterAll(async () => {
  // Only this run's users: other spec files (admin.spec.ts) may be running
  // in a parallel worker with their own e2e users.
  const own = `e2e-%-${stamp}@example.test`;
  await db.query("DELETE FROM app.invitations WHERE email LIKE $1", [own]);
  await db.query("DELETE FROM app.users WHERE email LIKE $1", [own]);
  await db.end();
});

test("invitation → own properties → admin dashboard → sign out", async ({
  page,
}) => {
  test.skip(!fastnum, "no property units loaded");
  const token = await createInvitation(db, adminEmail, "admin", null);
  await page.goto(`/innskraning/bod/${token}`);
  await expect(
    page.getByRole("heading", { name: "Stofna aðgang" }),
  ).toBeVisible();
  await expect(page.getByText(adminEmail)).toBeVisible();
  await page.getByLabel("Lykilorð (minnst 10 stafir)").fill(password);
  await page.getByLabel("Lykilorð aftur").fill(password);
  await page.getByRole("button", { name: "Stofna aðgang" }).click();
  await expect(page).toHaveURL(/\/minar-eignir$/u);
  await expect(
    page.getByRole("heading", { name: "Mínar eignir" }),
  ).toBeVisible();

  // Add a property by fastanúmer; it appears with register data.
  await page.getByLabel("Fastanúmer").fill(fastnum);
  await page.getByLabel("Tengsl").selectOption("owner");
  await page.getByRole("button", { name: "Bæta við", exact: true }).click();
  await expect(
    page.getByRole("status").filter({ hasText: "Eign bætt við." }),
  ).toBeVisible();
  await expect(page.getByRole("cell", { name: "Mín eign" })).toBeVisible();
  await expect(
    page.locator(`a[href="/eign/${fastnum}"]`).first(),
  ).toBeVisible();

  // Watch a postcode.
  await page.getByRole("textbox", { name: "Póstnúmer" }).fill("108");
  await page.getByRole("button", { name: "Vakta", exact: true }).click();
  await expect(page.getByRole("cell", { name: "Póstnúmer" })).toBeVisible();

  // Follow a property from its page (one with a sale in the file snapshot).
  const candidates = await db.query<{ fastnum: string }>(
    `SELECT DISTINCT l.fastnum FROM core.listings l JOIN core.transaction_properties tp ON tp.fastnum = l.fastnum
     JOIN core.transactions t USING (faerslunumer)
     WHERE l.match_status = 'auto_accepted' AND t.contract_date < '2026-06-01' AND t.property_count = 1 LIMIT 5`,
  );
  for (const { fastnum: f } of candidates.rows) {
    if ((await page.goto(`/eign/${f}`))?.status() !== 200) continue;
    await expect(
      page.getByRole("heading", { name: /Auglýsingasaga/u }),
    ).toBeVisible();
    await page.getByRole("button", { name: "Fylgjast með eigninni" }).click();
    await expect(
      page.getByRole("link", { name: "Þú fylgist með þessari eign" }),
    ).toBeVisible();
    break;
  }

  // Admin pages.
  await page.goto("/kerfisstjorn");
  await expect(page.getByRole("heading", { name: "Yfirlit" })).toBeVisible();
  await expect(
    page.getByRole("heading", { name: "Verkkeyrslur" }),
  ).toBeVisible();
  await expect(page.getByText("hms_kaupskra_import").first()).toBeVisible();
  // Database growth (D41): measured by ops_statistics, or an empty note.
  await expect(
    page.getByRole("heading", { name: "Vöxtur gagnagrunns" }),
  ).toBeVisible();
  await expect(
    page
      .getByTestId("growth-table")
      .or(page.getByText("Engar mælingar enn.", { exact: false })),
  ).toBeVisible();
  await page.getByRole("link", { name: "Gagnagæði" }).click();
  await expect(page.getByRole("heading", { name: "Gagnagæði" })).toBeVisible();
  await page.getByRole("link", { name: "Ótengdar færslur" }).click();
  await expect(
    page.getByRole("heading", { name: "Ótengdar færslur" }),
  ).toBeVisible();
  await page.getByRole("link", { name: "Notendur" }).click();
  // Listed as a user and as an accepted invitation.
  // (exact: the reset-link button in the row is named after the address too)
  await expect(
    page.getByRole("cell", { name: adminEmail, exact: true }),
  ).toHaveCount(2);

  // Invite a normal user from the dashboard; the link is shown once.
  await page.getByLabel("Netfang").fill(userEmail);
  await page.getByRole("button", { name: "Búa til boð" }).click();
  const link = await page
    .locator("p", { hasText: "/innskraning/bod/" })
    .last()
    .innerText();
  expect(link).toMatch(/\/innskraning\/bod\/[A-Za-z0-9_-]{30,}/u);

  // Sign out: private pages redirect to sign-in.
  await page.goto("/minar-eignir");
  await page.getByRole("button", { name: "Skrá út" }).click();
  await expect(page).toHaveURL(/\/$/u);
  await page.goto("/minar-eignir");
  await expect(page).toHaveURL(/\/innskraning\?next=%2Fminar-eignir/u);

  // The invited normal user cannot see the admin dashboard (404).
  const userPath = new URL(link.trim()).pathname;
  await page.goto(userPath);
  await page.getByLabel("Lykilorð (minnst 10 stafir)").fill(password);
  await page.getByLabel("Lykilorð aftur").fill(password);
  await page.getByRole("button", { name: "Stofna aðgang" }).click();
  await expect(page).toHaveURL(/\/minar-eignir$/u);
  // Someone else's property is not listed.
  await expect(page.getByText("Engar eignir enn.")).toBeVisible();
  const admin = await page.goto("/kerfisstjorn");
  expect(admin?.status()).toBe(404);
});

// A check in the admin layout is not enough: on client navigation between
// admin pages Next.js renders only the page under the shared layout. Each
// page must refuse by itself, so these requests carry no session.
test("admin pages refuse client navigation without a session", async ({
  request,
}) => {
  // The router state of the page the visitor navigates from.
  const tree = (...segments: string[]) =>
    encodeURIComponent(
      JSON.stringify(
        segments.reduceRight<unknown>(
          (child, segment) => [segment, { children: child }],
          ["__PAGE__", {}],
        ),
      ),
    );
  const pages: [string, string, string[]][] = [
    ["/kerfisstjorn/keyrslur", "Keyrslusaga", ["", "kerfisstjorn"]],
    ["/kerfisstjorn/gagnagaedi", "Gagnagæði", ["", "kerfisstjorn"]],
    ["/kerfisstjorn/yfirferd", "Ótengdar færslur", ["", "kerfisstjorn"]],
    ["/kerfisstjorn/notendur", "Notendur", ["", "kerfisstjorn"]],
    ["/kerfisstjorn", "Verkkeyrslur", ["", "kerfisstjorn", "keyrslur"]],
  ];
  for (const [path, marker, from] of pages) {
    const r = await request.get(path, {
      headers: { RSC: "1", "Next-Router-State-Tree": tree(...from) },
    });
    const body = await r.text();
    expect(body, path).not.toContain(marker);
    expect(body, path).not.toContain("hms_kaupskra_import");
  }
});

test("wrong password is refused with an Icelandic message", async ({
  page,
}) => {
  await page.goto("/innskraning");
  await page.getByLabel("Netfang").fill(`e2e-nobody-${stamp}@example.test`);
  await page.getByLabel("Lykilorð").fill("rangt-lykilord-123");
  await page.getByRole("button", { name: "Skrá inn" }).click();
  await expect(page.getByRole("alert").filter({ hasText: "rangt" })).toHaveText(
    "Netfang eða lykilorð er rangt.",
  );
});
