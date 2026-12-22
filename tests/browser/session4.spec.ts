// Session 4: Mínar eignir property page (records, documents, corrections,
// nearby sales and listings, valuation chart), the valuation chart and
// asking-price gap on /eign, distance and map-area filters on /auglysingar.
// Needs a server with DATABASE_URL whose database has listings, Kaupskrá
// and a valuations_refresh run (migrations up to 0015). Creates and deletes
// only its own e2e-s4-*@example.test users.
import { expect, test, type Page } from "@playwright/test";
import pg from "pg";
import { createInvitation } from "../../lib/auth/accounts";

const url = process.env.DATABASE_URL;
test.skip(!url, "DATABASE_URL not set");
const stamp = Date.now();
let db: pg.Pool;
let n = 0;
let located = ""; // a valued unit whose staðfang has a point
let advertised = ""; // a valued unit with an active advertisement

test.beforeAll(async () => {
  db = new pg.Pool({ connectionString: url, max: 2 });
  const r = await db.query<{ fastnum: string }>(
    `SELECT v.fastnum FROM analytics.property_valuations v
     JOIN core.property_units u USING (fastnum) JOIN core.addresses a ON a.heinum = u.heinum
     WHERE v.available AND a.geom IS NOT NULL AND a.postcode IN ('105', '108', '101')
     ORDER BY v.comparables DESC, v.fastnum LIMIT 1`,
  );
  located = r.rows[0]?.fastnum ?? "";
  const a = await db.query<{ fastnum: string }>(
    `SELECT l.fastnum FROM core.listings l JOIN analytics.property_valuations v USING (fastnum)
     WHERE NOT l.fixture AND l.status = 'active' AND l.current_price > 0 AND v.available
       AND l.match_status IN ('auto_accepted', 'accepted')
     ORDER BY l.fastnum LIMIT 1`,
  );
  advertised = a.rows[0]?.fastnum ?? "";
});
test.afterAll(async () => {
  const own = `e2e-s4-%-${stamp}@example.test`;
  await db.query("DELETE FROM app.invitations WHERE email LIKE $1", [own]);
  await db.query("DELETE FROM app.users WHERE email LIKE $1", [own]);
  await db.end();
});

async function signIn(page: Page) {
  const token = await createInvitation(
    db,
    `e2e-s4-${n++}-${stamp}@example.test`,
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

test("Mínar eignir property page: records, documents, corrections, nearby", async ({
  page,
  browser,
}) => {
  test.skip(!located, "no valued, located unit in the database");
  await signIn(page);
  await page.getByLabel("Fastanúmer").fill(located);
  await page.getByLabel("Tengsl").selectOption("owner");
  await page.getByRole("button", { name: "Bæta við" }).click();
  await expect(page.getByRole("status")).toContainText("Eign bætt við");
  await page.getByTestId("my-property-link").first().click();
  await expect(page).toHaveURL(/\/minar-eignir\/\d+$/u);
  const own = page.url();
  await expect(page.getByTestId("my-property-overview")).toContainText(
    "Fasteignamat",
  );
  await expect(page.getByTestId("valuation-chart")).toBeVisible();
  await expect(page.getByTestId("nearby-sales")).toBeVisible();

  // A record with an amount, shown in the totals.
  const form = page.getByTestId("record-form");
  await form.getByLabel("Lýsing").fill("Nýtt baðherbergi");
  await form.getByLabel("Upphæð (kr.)").fill("3.200.000");
  await form.getByLabel("Dagsetning").fill("2024-05-01");
  await form.getByRole("button", { name: "Skrá færslu" }).click();
  await expect(form.getByRole("status")).toContainText("Færslu bætt við");
  await expect(page.getByTestId("records")).toContainText("Nýtt baðherbergi");
  await expect(page.getByTestId("my-property-overview")).toContainText(
    "3.200.000 kr. í framkvæmdir",
  );

  // A PDF upload, downloadable; an HTML file is refused.
  const upload = page.getByTestId("upload-form");
  await upload.getByLabel("Skrá", { exact: true }).setInputFiles({
    name: "Ástandsskýrsla.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("%PDF-1.7\n% prófun\n"),
  });
  await upload.getByLabel("Tengja færslu").selectOption({
    label: "Nýtt baðherbergi",
  });
  await upload.getByRole("button", { name: "Hlaða upp" }).click();
  await expect(upload.getByRole("status")).toContainText("Skjal vistað");
  const link = page
    .getByTestId("documents")
    .getByRole("link", { name: "Ástandsskýrsla.pdf" });
  await expect(link).toBeVisible();
  const href = (await link.getAttribute("href"))!;
  const res = await page.request.get(href);
  expect(res.status()).toBe(200);
  expect(res.headers()["content-type"]).toBe("application/pdf");
  expect(res.headers()["x-content-type-options"]).toBe("nosniff");
  expect(res.headers()["content-disposition"]).toMatch(/^attachment;/u);
  await upload.getByLabel("Skrá", { exact: true }).setInputFiles({
    name: "skyrsla.pdf",
    mimeType: "application/pdf",
    buffer: Buffer.from("<html><script>alert(1)</script></html>"),
  });
  await upload.getByRole("button", { name: "Hlaða upp" }).click();
  await expect(upload.getByRole("alert")).toContainText("Aðeins PDF");

  // A personal correction changes only this user's view.
  const corr = page.getByTestId("corrections-form");
  await corr.getByLabel("Byggingarár").fill("1955");
  await corr.getByRole("button", { name: "Vista leiðréttingu" }).click();
  await expect(corr.getByRole("status")).toContainText("Leiðrétting vistuð");
  await expect(page.getByTestId("corrections-summary")).toContainText(
    "Byggingarár: 1955",
  );
  await expect(
    page.getByRole("link", { name: /með þínum leiðréttingum/u }),
  ).toHaveAttribute("href", /built=1955/u);

  // Another user sees neither the page nor the document.
  const other = await browser.newContext();
  const p2 = await other.newPage();
  await signIn(p2);
  const r404 = await p2.goto(own);
  expect(r404?.status()).toBe(404);
  const doc = await p2.request.get(href);
  expect(doc.status()).toBe(404);
  await other.close();
  // Signed out: the download asks for sign-in.
  const anon = await browser.newContext();
  const anonRes = await anon.request.get(new URL(href, page.url()).toString());
  expect(anonRes.status()).toBe(401);
  await anon.close();
});

test("/eign shows the valuation chart and the asking price against the estimate", async ({
  page,
}) => {
  test.skip(!advertised, "no valued unit with an active advertisement");
  // Asking prices are advertisement data: signed-in users only (D33).
  await signIn(page);
  await page.goto(`/eign/${advertised}`);
  await expect(page.getByTestId("valuation-chart")).toBeVisible();
  await expect(page.getByTestId("asking-gap")).toContainText(
    /(yfir|undir|jafnt) áætluðu markaðsverði/u,
  );
});

test("/auglysingar: distance from a place and a drawn area filter the search", async ({
  page,
}) => {
  await signIn(page);
  await page.goto("/auglysingar");
  await page.getByLabel("Staður").fill("Búðagerði 7");
  await page.getByLabel("Fjarlægð").selectOption("1000");
  await page.getByRole("button", { name: "Leita", exact: true }).click();
  await expect(page).toHaveURL(/svaedi=c%3A/u);
  await expect(page.getByLabel("Staður")).toHaveValue("Búðagerði 7, 108");
  await expect(page.getByTestId("result-summary")).toContainText("1 sía");
  await expect(page.getByTestId("save-search").getByLabel("Heiti")).toHaveValue(
    /innan 1 km frá Búðagerði 7, 108/u,
  );
  // An ambiguous street asks for a postcode.
  await page.getByLabel("Staður").fill("Laugavegur");
  await page.getByRole("button", { name: "Leita", exact: true }).click();
  await expect(page.getByTestId("search-errors")).toContainText(
    "fleiri en einu póstnúmeri",
  );

  // Draw a polygon on the map: four clicks, then search in it.
  await page.goto("/auglysingar?synd=kort&pnr=108");
  const map = page.getByTestId("listing-map");
  await expect(map.locator(".maplibregl-canvas")).toBeVisible();
  // Points are set once the map has loaded.
  await expect(map.locator(".map-canvas")).not.toHaveAttribute(
    "data-points",
    "0",
    { timeout: 20_000 },
  );
  await page.getByTestId("area-draw").click();
  // The whole map inside the viewport, so every corner click lands on it.
  await page.evaluate(() =>
    window.scrollBy(
      0,
      document
        .querySelector("[data-testid=listing-map]")!
        .getBoundingClientRect().top - 10,
    ),
  );
  const box = (await map.locator(".maplibregl-canvas").boundingBox())!;
  for (const [fx, fy] of [
    [0.3, 0.3],
    [0.7, 0.3],
    [0.7, 0.7],
    [0.3, 0.7],
  ])
    await page.mouse.click(box.x + box.width * fx, box.y + box.height * fy);
  await page.getByTestId("area-finish").click();
  await expect(page).toHaveURL(/svaedi=p%3A/u);
  await expect(page).toHaveURL(/pnr=108/u);
  await expect(page.getByTestId("area-clear")).toBeVisible();
  await expect(page.getByTestId("result-summary")).toContainText("2 síur");
  await page.getByTestId("area-clear").click();
  await expect(page).not.toHaveURL(/svaedi=/u);
});
