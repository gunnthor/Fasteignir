// Contract tests for the production adapters (Upstash REST store, Resend mailer,
// listing providers) against fake HTTP endpoints. No credentials are needed and
// nothing leaves the process: globalThis.fetch is replaced for each test.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { upstashStore } from "../lib/eignavakt-store";
import { memoryMailer, resendMailer } from "../lib/mailer";
import {
  requestSubscription,
  verifySubscription,
  type Ctx,
} from "../lib/eignavakt";
import { runCycle } from "../lib/listing-cycle";
import { readFileSync } from "node:fs";
import {
  VISIR_PAGE_SIZE,
  VISIR_SEARCH,
  fasteignirProvider,
  isProductionDeployment,
  jsonFeedProvider,
  mapVisirListing,
  visirProvider,
} from "../lib/listing-providers";
import { validateListing } from "../lib/listing-validate";
import type { FetchResult, ListingProvider } from "../lib/listing-types";
import { INFO, listing } from "./fixtures/listings";

const realFetch = globalThis.fetch;
afterEach(() => {
  globalThis.fetch = realFetch;
});
type Handler = (url: string, init: RequestInit) => Response | Promise<Response>;
const stub = (handler: Handler) => {
  globalThis.fetch = (async (
    input: RequestInfo | URL,
    init: RequestInit = {},
  ) => handler(String(input), init)) as typeof fetch;
};
const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });

// A small Redis that speaks the Upstash REST protocol (POST a command array,
// get { result }), with the semantics the store relies on.
function fakeUpstash(token: string) {
  const data = new Map<string, { v: string | string[]; exp: number | null }>();
  const commands: string[] = [];
  const live = (k: string) => {
    const e = data.get(k);
    if (e && e.exp !== null && e.exp <= Date.now()) data.delete(k);
    return data.get(k);
  };
  const handler: Handler = async (url, init) => {
    assert.equal(url, "https://fake-redis.upstash.io");
    assert.equal(init.method, "POST");
    if (
      (init.headers as Record<string, string>).Authorization !==
      `Bearer ${token}`
    )
      return json({ error: "WRONGPASS" }, 401);
    const [cmd, ...a] = JSON.parse(String(init.body)) as (string | number)[];
    commands.push(String(cmd));
    const key = String(a[0]);
    switch (cmd) {
      case "GET": {
        const e = live(key);
        return json({ result: e && typeof e.v === "string" ? e.v : null });
      }
      case "MGET":
        return json({
          result: a.map((k) => {
            const e = live(String(k));
            return e && typeof e.v === "string" ? e.v : null;
          }),
        });
      case "SET": {
        const nx = a.includes("NX"),
          ex = a.indexOf("EX");
        if (nx && live(key)) return json({ result: null });
        data.set(key, {
          v: String(a[1]),
          exp: ex > 0 ? Date.now() + Number(a[ex + 1]) * 1000 : null,
        });
        return json({ result: "OK" });
      }
      case "DEL":
        return json({ result: data.delete(key) ? 1 : 0 });
      case "INCR": {
        const e = live(key),
          n = Number(e?.v ?? 0) + 1;
        data.set(key, { v: String(n), exp: e?.exp ?? null });
        return json({ result: n });
      }
      case "EXPIRE": {
        const e = live(key);
        if (e) e.exp = Date.now() + Number(a[1]) * 1000;
        return json({ result: e ? 1 : 0 });
      }
      case "SADD":
      case "SREM": {
        const set = new Set((live(key)?.v as string[]) ?? []);
        if (cmd === "SADD") set.add(String(a[1]));
        else set.delete(String(a[1]));
        data.set(key, { v: [...set], exp: null });
        return json({ result: 1 });
      }
      case "SMEMBERS":
        return json({ result: (live(key)?.v as string[]) ?? [] });
      default:
        return json({ error: `ERR unknown command '${cmd}'` }, 400);
    }
  };
  return { handler, data, commands };
}

test("Upstash store: commands, NX, expiry, sets and errors", async () => {
  const redis = fakeUpstash("tkn");
  stub(redis.handler);
  const store = upstashStore("https://fake-redis.upstash.io", "tkn");
  assert.equal(await store.get("missing"), null);
  assert.equal(await store.set("k", { a: 1 }), true);
  assert.deepEqual(await store.get("k"), { a: 1 });
  assert.equal(await store.set("k", { a: 2 }, { nx: true }), false);
  assert.deepEqual(await store.get("k"), { a: 1 });
  assert.equal(await store.set("t", "x", { ttl: 60 }), true);
  assert.ok(redis.data.get("t")!.exp! > Date.now());
  assert.deepEqual(await store.mget(["k", "nope", "t"]), [{ a: 1 }, null, "x"]);
  assert.deepEqual(await store.mget([]), []);
  assert.equal(await store.incr("c", 3600), 1);
  assert.equal(await store.incr("c", 3600), 2);
  assert.ok(
    redis.data.get("c")!.exp! > Date.now(),
    "first INCR sets the window",
  );
  await store.sadd("s", "a");
  await store.sadd("s", "b");
  await store.srem("s", "a");
  assert.deepEqual(await store.smembers("s"), ["b"]);
  await store.del("k");
  assert.equal(await store.get("k"), null);
  const bad = upstashStore("https://fake-redis.upstash.io", "wrong");
  await assert.rejects(bad.get("k"), /WRONGPASS/);
});

test("the full alert flow runs on the Upstash store backend", async () => {
  const redis = fakeUpstash("tkn");
  stub(redis.handler);
  const store = upstashStore("https://fake-redis.upstash.io", "tkn"),
    mailer = memoryMailer(),
    ctx: Ctx = {
      store,
      mailer,
      secret: "contract-test-secret-contract-test!!",
      siteUrl: "https://fasteign.test",
      now: () => new Date(),
    };
  let feed: FetchResult = {
    ok: true,
    listings: [listing("L0")],
    rejected: 0,
    fetchedAt: "",
  };
  const provider: ListingProvider = {
    info: INFO,
    configured: () => true,
    fetch: async () => feed,
  };
  await runCycle({ store, providers: [provider], alerts: ctx });
  const area = {
    id: "a1",
    name: "Vesturbær",
    color: "#2e715c",
    enabled: true,
    geometry: { kind: "circle", center: [-21.9566, 64.1453], radius: 1500 },
    filters: {},
  };
  assert.ok(
    (
      await requestSubscription(ctx, {
        email: "u@example.is",
        areas: [area],
        mode: "instant",
        ip: "1.2.3.4",
      })
    ).ok,
  );
  const token = /#t=([\w.-]+)/.exec(mailer.outbox.at(-1)!.text)![1];
  assert.ok((await verifySubscription(ctx, token)).ok);
  // Monitoring starts at verification: wait a tick so the next listing is newer.
  await new Promise((r) => setTimeout(r, 5));
  feed = { ...feed, listings: [listing("L0"), listing("L1")] };
  const report = await runCycle({ store, providers: [provider], alerts: ctx });
  assert.equal(report.matched, 1);
  assert.equal(report.emailsSent, 1);
  const again = await runCycle({ store, providers: [provider], alerts: ctx });
  assert.equal(again.emailsSent, 0);
  assert.equal(
    mailer.outbox.filter((m) => m.idempotencyKey.startsWith("alert-")).length,
    1,
  );
  for (const c of new Set(redis.commands))
    assert.ok(
      [
        "GET",
        "MGET",
        "SET",
        "DEL",
        "INCR",
        "EXPIRE",
        "SADD",
        "SREM",
        "SMEMBERS",
      ].includes(c),
      c,
    );
  // The lock is released after every run.
  assert.equal(redis.data.has("ev:lock:cycle"), false);
});

test("Resend mailer: request shape, idempotency key and error classification", async () => {
  const seen: { url: string; init: RequestInit }[] = [];
  let reply: Response | Error = json({ id: "re_123" });
  stub(async (url, init) => {
    seen.push({ url, init });
    if (reply instanceof Error) throw reply;
    return reply.clone();
  });
  const mailer = resendMailer("re_key", "Fasteign <vakt@fasteign.gunnthor.is>");
  const mail = {
    to: "u@example.is",
    subject: "Ný eign",
    text: "texti",
    html: "<p>texti</p>",
    headers: { "List-Unsubscribe": "<https://x/u?t=1>" },
    idempotencyKey: "alert-abc",
  };
  assert.deepEqual(await mailer.send(mail), { ok: true, id: "re_123" });
  const { url, init } = seen[0],
    headers = init.headers as Record<string, string>,
    body = JSON.parse(String(init.body));
  assert.equal(url, "https://api.resend.com/emails");
  assert.equal(init.method, "POST");
  assert.equal(headers.Authorization, "Bearer re_key");
  assert.equal(headers["Idempotency-Key"], "alert-abc");
  assert.deepEqual(body, {
    from: "Fasteign <vakt@fasteign.gunnthor.is>",
    to: ["u@example.is"],
    subject: "Ný eign",
    text: "texti",
    html: "<p>texti</p>",
    headers: { "List-Unsubscribe": "<https://x/u?t=1>" },
  });
  reply = json({ message: "rate limited" }, 429);
  assert.deepEqual(await mailer.send(mail), {
    ok: false,
    error: "Resend 429: rate limited",
    retryable: true,
  });
  reply = json({ message: "domain not verified" }, 403);
  const forbidden = await mailer.send(mail);
  assert.equal(forbidden.ok, false);
  assert.equal((forbidden as { retryable: boolean }).retryable, false);
  reply = json({ message: "boom" }, 503);
  assert.equal(
    ((await mailer.send(mail)) as { retryable: boolean }).retryable,
    true,
  );
  reply = Error("socket hang up");
  assert.deepEqual(await mailer.send(mail), {
    ok: false,
    error: "socket hang up",
    retryable: true,
  });
});

test("fasteignir.is adapter: Basic auth, paging, validation and failures", async () => {
  const env = { ...process.env };
  try {
    Object.assign(process.env, {
      FASTEIGNIR_API_USER: "user",
      FASTEIGNIR_API_PASSWORD: "pass",
      FASTEIGNIR_API_URL: "https://api.example",
    });
    delete process.env.FASTEIGNIR_API_LICENSED;
    assert.equal(
      fasteignirProvider.configured(),
      false,
      "credentials alone are not a licence",
    );
    process.env.FASTEIGNIR_API_LICENSED = "1";
    process.env.FASTEIGNIR_API_PRESENCE_MEANS_ACTIVE = "1";
    assert.equal(fasteignirProvider.configured(), true);
    const pages: string[] = [];
    stub(async (url, init) => {
      pages.push(url);
      assert.equal(
        (init.headers as Record<string, string>).Authorization,
        `Basic ${Buffer.from("user:pass").toString("base64")}`,
      );
      const page = Number(new URL(url).searchParams.get("page"));
      if (page === 1)
        return json([
          {
            identity: "1",
            street_name: "Hagamelur",
            street_number: 12,
            zip_code: 107,
            latitude: 64.1453,
            longitude: -21.9566,
            category: "Fjölbýli",
            sale_or_rent: "sale",
            price: 79900000,
            size: 85,
          },
          {
            identity: "2",
            street_name: "Hagamelur",
            sale_or_rent: "rent",
            price: 300000,
            size: 85,
          },
          { identity: "bad id!", street_name: "X", sale_or_rent: "sale" },
        ]);
      if (page === 2)
        return json({
          properties: [
            {
              identity: "3",
              street_name: "Ægisíða",
              sale_or_rent: "sale",
              price: 99000000,
              size: 120,
            },
          ],
        });
      return json([]);
    });
    const result = await fasteignirProvider.fetch();
    assert.ok(result.ok);
    if (!result.ok) return;
    assert.deepEqual(
      pages,
      [1, 2, 3].map((p) => `https://api.example/properties.json?page=${p}`),
    );
    assert.deepEqual(
      result.listings.map((l) => l.providerId),
      ["1", "3"],
    );
    assert.equal(
      result.rejected,
      1,
      "the rental is skipped, the bad id rejected",
    );
    assert.equal(result.listings[0].status, "active");
    assert.equal(result.listings[1].location, null);
    stub(async () => json({ error: "unauthorized" }, 401));
    const failed = await fasteignirProvider.fetch();
    assert.equal(failed.ok, false);
    assert.match((failed as { error: string }).error, /HTTP 401/);
    stub(async () => json({ unexpected: true }));
    assert.match(
      ((await fasteignirProvider.fetch()) as { error: string }).error,
      /óvænt snið/,
    );
  } finally {
    process.env = env;
  }
});

test("licensed JSON feed adapter: bearer token and validation", async () => {
  const env = { ...process.env };
  try {
    process.env.LISTINGS_FEED_URL = "https://feed.example/listings.json";
    process.env.LISTINGS_FEED_TOKEN = "secret";
    assert.equal(jsonFeedProvider.configured(), false);
    process.env.LISTINGS_FEED_LICENSED = "1";
    assert.equal(jsonFeedProvider.configured(), true);
    stub(async (url, init) => {
      assert.equal(url, "https://feed.example/listings.json");
      assert.equal(
        (init.headers as Record<string, string>).Authorization,
        "Bearer secret",
      );
      return json({
        listings: [
          listing("F1"),
          { ...listing("F2"), url: "javascript:alert(1)" },
        ],
      });
    });
    const result = await jsonFeedProvider.fetch();
    assert.ok(
      result.ok && result.listings.length === 1 && result.rejected === 1,
    );
    stub(async () => {
      throw Error("timeout");
    });
    assert.deepEqual(
      { ...(await jsonFeedProvider.fetch()), fetchedAt: "" },
      { ok: false, error: "timeout", fetchedAt: "" },
    );
  } finally {
    process.env = env;
  }
});

test("fasteignir.visir.is search: mapping keeps unknowns empty and skips rentals", async () => {
  const rows = JSON.parse(
    readFileSync("tests/fixtures/visir-search.json", "utf8"),
  );
  const [flat, shop, house, rental] = rows.map((r: Record<string, unknown>) =>
    mapVisirListing(r),
  );
  const v = validateListing(flat);
  assert.ok(v.ok);
  if (!v.ok) return;
  assert.deepEqual(
    {
      url: v.listing.url,
      status: v.listing.status,
      price: v.listing.price,
      size: v.listing.size,
      type: v.listing.type,
      rooms: v.listing.rooms,
      bedrooms: v.listing.bedrooms,
      location: v.listing.location,
      postcode: v.listing.address.postcode,
      image: v.listing.image,
    },
    {
      url: "https://fasteignir.visir.is/property/9000001/",
      status: "active",
      price: 159_000_000,
      size: 168.1,
      type: "apartment",
      rooms: 3,
      bedrooms: 2,
      location: { coordinates: [-21.8923581, 64.12395803], precision: "exact" },
      postcode: "103",
      // The cover photo is hotlinked since D31 (2026-12-21).
      image: "https://api-beta.fasteignir.is/pictures/9000001/x-469x310.jpg",
    },
  );
  // The agent's name is never carried over.
  assert.ok(!JSON.stringify(v.listing).includes("Nafn Fasteignasala"));
  const s = validateListing(shop);
  assert.ok(
    s.ok &&
      s.listing.price === null &&
      s.listing.size === null &&
      s.listing.location === null &&
      s.listing.type === "other" &&
      s.listing.bedrooms === null,
  );
  const h = validateListing(house);
  assert.ok(h.ok && h.listing.price === null && h.listing.type === "terraced");
  assert.equal(h.ok && h.listing.openHouse?.start, "2026-10-18T16:00:00.000Z");
  assert.equal(h.ok && h.listing.openHouse?.end, "2026-10-18T16:30:00.000Z");
  assert.equal(rental, null);
});

test("FASTEIGN_ENV=production (the Hetzner server) refuses development backends like VERCEL_ENV", () => {
  const env = { ...process.env };
  try {
    delete process.env.VERCEL_ENV;
    delete process.env.LISTINGS_VISIR_PRODUCTION;
    process.env.LISTINGS_VISIR = "1";
    process.env.FASTEIGN_ENV = "production";
    assert.equal(isProductionDeployment(), true);
    assert.equal(visirProvider.configured(), false);
    process.env.FASTEIGN_ENV = "development";
    assert.equal(isProductionDeployment(), false);
    assert.equal(visirProvider.configured(), true);
  } finally {
    process.env = env;
  }
});

test("fasteignir.visir.is search: paging, identification, switches and failures", async () => {
  const env = { ...process.env };
  try {
    delete process.env.LISTINGS_VISIR;
    assert.equal(visirProvider.configured(), false);
    process.env.LISTINGS_VISIR = "1";
    assert.equal(visirProvider.configured(), true);
    process.env.VERCEL_ENV = "production";
    assert.equal(
      visirProvider.configured(),
      false,
      "refused in production by default",
    );
    process.env.LISTINGS_VISIR_PRODUCTION = "1";
    assert.equal(visirProvider.configured(), true);
    const rows = JSON.parse(
      readFileSync("tests/fixtures/visir-search.json", "utf8"),
    );
    // Page 1 is full (padded with distinct ids), page 2 is short.
    const full = Array.from({ length: VISIR_PAGE_SIZE }, (_, i) => ({
      ...rows[0],
      id: String(8000000 + i),
    }));
    const urls: string[] = [];
    stub(async (url, init) => {
      urls.push(url);
      assert.match(
        (init.headers as Record<string, string>)["User-Agent"],
        /^Fasteign\//,
      );
      return json(new URL(url).searchParams.get("page") === "1" ? full : rows);
    });
    const result = await visirProvider.fetch();
    assert.ok(result.ok);
    if (!result.ok) return;
    assert.deepEqual(
      urls,
      [1, 2].map((p) => `${VISIR_SEARCH}?onpage=${VISIR_PAGE_SIZE}&page=${p}`),
    );
    assert.equal(result.listings.length, VISIR_PAGE_SIZE + 3, "rental skipped");
    // A server that ignores the page parameter stops after one repeat.
    urls.length = 0;
    stub(async (url) => {
      urls.push(url);
      return json(full);
    });
    const repeated = await visirProvider.fetch();
    assert.ok(repeated.ok && repeated.listings.length === VISIR_PAGE_SIZE);
    assert.equal(urls.length, 2);
    stub(async () => new Response("<html>villa</html>", { status: 502 }));
    assert.match(
      ((await visirProvider.fetch()) as { error: string }).error,
      /HTTP 502/,
    );
    stub(async () => new Response("<html>ekki json</html>", { status: 200 }));
    assert.equal((await visirProvider.fetch()).ok, false);
  } finally {
    process.env = env;
  }
});
