// Listing provider adapters. Each maps one authorized source to the normalized
// ProviderListing schema; the map and alerts never see a provider's own format.
//
// No provider is enabled by default. Licensed sources need credentials and an
// explicit acknowledgement that a written licence covers display, caching and
// alerts (`*_LICENSED=1`). The one unlicensed source (visirProvider) is an
// explicit owner decision with its own switches. See docs/EIGNAVAKT.md.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fixtureListings } from "./listing-fixtures";
import { manualProvider } from "./listing-manual";
import { extractRenovations, type Claim } from "./listing-renovations";
import { validateListing } from "./listing-validate";
import type {
  FetchResult,
  ListingProvider,
  ListingType,
  ProviderListing,
} from "./listing-types";

const TIMEOUT = 20_000;
const MAX_BYTES = 25 * 1024 * 1024;

// The public site: Vercel sets VERCEL_ENV; the Hetzner server's services and
// builds set FASTEIGN_ENV (deploy/). Development backends are refused there.
export const isProductionDeployment = () =>
  process.env.VERCEL_ENV === "production" ||
  process.env.FASTEIGN_ENV === "production";

// Local development state (store, outbox, fixture overrides). Browser tests use
// their own directory so they never wipe a developer's data.
export const devDir = () => {
  const dir = process.env.EIGNAVAKT_DEV_DIR;
  return dir && /^\.?[\w-]+$/.test(dir) ? dir : ".eignavakt-dev";
};

// Runs every candidate through validation and counts what was dropped.
function validated(
  candidates: unknown[],
  fetchedAt: string,
  allowText = false,
): Extract<FetchResult, { ok: true }> {
  const listings: ProviderListing[] = [];
  const claims = new Map<string, Claim[]>();
  let rejected = 0;
  for (const c of candidates) {
    const v = validateListing(c);
    if (v.ok) {
      listings.push(v.listing);
      const description = (c as Record<string, unknown>).description;
      if (
        allowText &&
        typeof description === "string" &&
        description.length <= 20_000 &&
        !claims.has(v.listing.providerId)
      ) {
        const found = extractRenovations(
          description,
          v.listing.publishedAt ?? null,
        );
        if (found.length <= 100) claims.set(v.listing.providerId, found);
      }
    } else rejected++;
  }
  return {
    ok: true,
    listings,
    rejected,
    fetchedAt,
    ...(claims.size ? { claims } : {}),
  };
}

async function getJson(url: string, headers: Record<string, string>) {
  const response = await fetch(url, {
    headers: { Accept: "application/json", ...headers },
    signal: AbortSignal.timeout(TIMEOUT),
    cache: "no-store",
  });
  if (!response.ok) throw Error(`HTTP ${response.status}`);
  const length = Number(response.headers.get("content-length") ?? 0);
  if (length > MAX_BYTES) throw Error("svar of stórt");
  const body = await response.text();
  if (body.length > MAX_BYTES) throw Error("svar of stórt");
  return JSON.parse(body) as unknown;
}

// ---------------------------------------------------------------------------
// Development fixtures. Enabled only with LISTINGS_FIXTURES=1 and never on a
// production deployment. A local file can add or remove listings so tests can
// simulate new advertisements and removals between syncs.
export const FIXTURE_OVERRIDES = "fixture-feed.json";
export const fixtureProvider: ListingProvider = {
  info: {
    id: "profun",
    name: "Prófunargögn",
    attribution: "Tilbúin prófunargögn — ekki raunverulegar auglýsingar",
    homepage: "https://example.com/",
    expectedIntervalHours: 1,
    fixture: true,
    retainHistory: true,
  },
  configured: () =>
    process.env.LISTINGS_FIXTURES === "1" && !isProductionDeployment(),
  async fetch() {
    const fetchedAt = new Date().toISOString();
    let overrides: {
      add?: unknown[];
      remove?: string[];
      fail?: boolean;
      empty?: boolean;
      prices?: Record<string, number>;
    } = {};
    try {
      overrides = JSON.parse(
        await readFile(
          path.join(process.cwd(), devDir(), FIXTURE_OVERRIDES),
          "utf8",
        ),
      );
    } catch {}
    if (overrides.fail) return { ok: false, error: "prófunarbilun", fetchedAt };
    if (overrides.empty)
      return { ok: true, listings: [], rejected: 0, fetchedAt };
    const removed = new Set(overrides.remove ?? []);
    const base = fixtureListings()
      .filter((l) => !removed.has(l.providerId))
      .map((l) =>
        overrides.prices?.[l.providerId]
          ? { ...l, price: overrides.prices[l.providerId] }
          : l,
      );
    return validated([...base, ...(overrides.add ?? [])], fetchedAt, true);
  },
};

// ---------------------------------------------------------------------------
// Fasteignir.is (Sýn hf.) partner API. Its published documentation
// (api-beta.fasteignir.is/doc) describes HTTP Basic authentication and a
// Properties resource; credentials are issued privately and no public licence
// for redistribution exists. This adapter maps the documented field names and
// must be verified against real responses once access is granted.
const CATEGORY: Record<string, ListingType> = {
  fjolbyli: "apartment",
  fjölbýli: "apartment",
  fjölbýlishús: "apartment",
  hæð: "apartment",
  hæðir: "apartment",
  einbyli: "house",
  einbýli: "house",
  einbýlishús: "house",
  parhús: "terraced",
  raðhús: "terraced",
  "rað- og parhús": "terraced",
};

export function mapFasteignirProperty(
  p: Record<string, unknown>,
  options: { presenceMeansActive: boolean; urlTemplate: string },
): unknown {
  const id = String(p.identity ?? p.id ?? "");
  if (String(p.sale_or_rent ?? "sale").toLowerCase() !== "sale") return null;
  const lat = Number(p.latitude),
    lng = Number(p.longitude),
    open =
      typeof p.openhouse_date === "string" && p.openhouse_time_start
        ? {
            start: `${p.openhouse_date}T${p.openhouse_time_start}:00Z`,
            end: p.openhouse_time_end
              ? `${p.openhouse_date}T${p.openhouse_time_end}:00Z`
              : null,
          }
        : null;
  return {
    providerId: id,
    url: options.urlTemplate.replace("{id}", encodeURIComponent(id)),
    // The documented schema has no status field. Presence in the feed means
    // "advertised" only if the licence terms say so.
    status: options.presenceMeansActive ? "active" : "unknown",
    providerStatus: null,
    address: {
      street: p.street_name,
      number: p.street_number == null ? null : String(p.street_number),
      unit:
        typeof p.position_in_house === "string" ? p.position_in_house : null,
      postcode: p.zip_code == null ? null : String(p.zip_code),
      municipality: null,
    },
    location:
      Number.isFinite(lat) && Number.isFinite(lng) && p.latitude != null
        ? { coordinates: [lng, lat], precision: "exact" }
        : null,
    price: p.price,
    type:
      CATEGORY[String(p.category ?? "").toLowerCase()] ??
      (p.category ? "other" : null),
    size: p.size,
    rooms: p.rooms,
    bedrooms: p.bedrooms,
    built: p.construction_year,
    fastnum: null,
    openHouse: open,
    image: null,
    sourceUpdated: p.updated_at,
  };
}

export const fasteignirProvider: ListingProvider = {
  info: {
    id: "fasteignir",
    name: "Fasteignir.is",
    attribution: "Fasteignir.is",
    homepage: "https://fasteignir.visir.is/",
    expectedIntervalHours: 6,
    retainHistory: process.env.FASTEIGNIR_API_HISTORY === "1",
    fixture: false,
  },
  configured: () =>
    Boolean(
      process.env.FASTEIGNIR_API_USER &&
      process.env.FASTEIGNIR_API_PASSWORD &&
      process.env.FASTEIGNIR_API_LICENSED === "1",
    ),
  async fetch() {
    const fetchedAt = new Date().toISOString(),
      base = process.env.FASTEIGNIR_API_URL || "https://api-beta.fasteignir.is",
      auth = Buffer.from(
        `${process.env.FASTEIGNIR_API_USER}:${process.env.FASTEIGNIR_API_PASSWORD}`,
      ).toString("base64"),
      options = {
        presenceMeansActive:
          process.env.FASTEIGNIR_API_PRESENCE_MEANS_ACTIVE === "1",
        urlTemplate:
          process.env.FASTEIGNIR_LISTING_URL ||
          "https://fasteignir.visir.is/property/{id}",
      };
    try {
      const candidates: unknown[] = [];
      for (let page = 1; page <= 200; page++) {
        const body = await getJson(`${base}/properties.json?page=${page}`, {
          Authorization: `Basic ${auth}`,
        });
        const rows = Array.isArray(body)
          ? body
          : Array.isArray((body as { properties?: unknown[] })?.properties)
            ? (body as { properties: unknown[] }).properties
            : null;
        if (!rows) throw Error("óvænt snið á svari");
        if (!rows.length) break;
        if (page === 200) throw Error("vantar lokasíðu");
        for (const row of rows)
          if (row && typeof row === "object")
            candidates.push(
              mapFasteignirProperty(row as Record<string, unknown>, options),
            );
      }
      return validated(candidates.filter(Boolean), fetchedAt);
    } catch (e) {
      return { ok: false, error: (e as Error).message, fetchedAt };
    }
  },
};

// ---------------------------------------------------------------------------
// A licensed feed delivered directly in the normalized format, for example by a
// real-estate agency: GET LISTINGS_FEED_URL → { "listings": ProviderListing[] }.
export const jsonFeedProvider: ListingProvider = {
  info: {
    id: process.env.LISTINGS_FEED_ID || "feed",
    name: process.env.LISTINGS_FEED_NAME || "Auglýsingaveita",
    attribution:
      process.env.LISTINGS_FEED_ATTRIBUTION ||
      process.env.LISTINGS_FEED_NAME ||
      "Auglýsingaveita",
    homepage: process.env.LISTINGS_FEED_HOMEPAGE || "https://example.com/",
    expectedIntervalHours:
      Number(process.env.LISTINGS_FEED_INTERVAL_HOURS) || 6,
    retainHistory: process.env.LISTINGS_FEED_HISTORY === "1",
    fixture: false,
  },
  configured: () =>
    Boolean(
      process.env.LISTINGS_FEED_URL &&
      process.env.LISTINGS_FEED_LICENSED === "1",
    ),
  async fetch() {
    const fetchedAt = new Date().toISOString();
    try {
      const body = (await getJson(
        process.env.LISTINGS_FEED_URL!,
        process.env.LISTINGS_FEED_TOKEN
          ? { Authorization: `Bearer ${process.env.LISTINGS_FEED_TOKEN}` }
          : {},
      )) as { listings?: unknown[]; complete?: boolean; count?: number };
      if (!Array.isArray(body?.listings)) throw Error("óvænt snið á svari");
      if (
        body.complete === false ||
        (body.count !== undefined && body.count !== body.listings.length)
      )
        throw Error("vantar hluta af gögnum");
      return validated(
        body.listings,
        fetchedAt,
        jsonFeedProvider.info.retainHistory,
      );
    } catch (e) {
      return { ok: false, error: (e as Error).message, fetchedAt };
    }
  },
};

// ---------------------------------------------------------------------------
// The public search endpoint behind fasteignir.visir.is. Undocumented and not
// licensed for reuse (the site reserves all rights); the owner enabled it on
// 2026-10-18 accepting that risk. Off unless LISTINGS_VISIR=1, and refused on a
// production deployment unless LISTINGS_VISIR_PRODUCTION=1 as well. Requests
// identify Fasteign and are paced. Since 2026-12-21 (D31) the cover photo is
// shown to signed-in users by linking to the source's URL; photos are never
// downloaded, copied or proxied.
// Observed format (sample, 2026-10-18): strings throughout; "price": "0" means
// price on request; "size" uses a decimal comma and "0" when not stated;
// "sale_or_rent": "1" on every for-sale listing; no status field.
export const VISIR_SEARCH = "https://fasteignir.visir.is/api/search";
export const VISIR_PAGE_SIZE = 500;
// 2026-12-20: the search returned 21+ full pages (commercial, plots and summer
// houses included), so 20 pages made every sync fail.
const VISIR_MAX_PAGES = 40;
const VISIR_PAUSE_MS = 1500;
export const USER_AGENT = "Fasteign/0.1 (+https://fasteign.gunnthor.is)";

const VISIR_CATEGORY: Record<string, ListingType> = {
  fjölbýlishús: "apartment",
  fjölbýli: "apartment",
  hæð: "apartment",
  hæðir: "apartment",
  einbýlishús: "house",
  einbýli: "house",
  parhús: "terraced",
  raðhús: "terraced",
  "rað- og parhús": "terraced",
};
// "168,1" → 168.1; anything non-positive is "not stated".
const positive = (v: unknown) => {
  const n = Number(String(v ?? "").replace(",", "."));
  return Number.isFinite(n) && n > 0 ? n : null;
};

export function mapVisirListing(p: Record<string, unknown>): unknown {
  if (String(p.sale_or_rent) !== "1") return null;
  const id = String(p.id ?? ""),
    zip = (p.zip ?? {}) as Record<string, unknown>,
    lat = positive(p.latitude),
    lng = Number(p.longitude),
    open = (p.openhouse ?? {}) as Record<string, unknown>,
    time = (t: unknown) =>
      typeof t === "string" && /^\d{2}:\d{2}/.test(t) ? t.slice(0, 5) : null,
    start = time(open.time_start),
    end = time(open.time_end),
    price = positive(p.price),
    category = String(p.category ?? "")
      .trim()
      .toLocaleLowerCase("is");
  return {
    providerId: id,
    url: `https://fasteignir.visir.is/property/${encodeURIComponent(id)}/`,
    // Listed in the site's public search for sale: advertised. No reserved or
    // sold status exists in this source.
    status: "active",
    providerStatus: null,
    address: {
      street: p.street_name,
      number:
        p.street_number == null || p.street_number === ""
          ? null
          : String(p.street_number),
      unit: null,
      postcode: zip.zip == null ? null : String(zip.zip),
      municipality: typeof zip.town === "string" ? zip.town : null,
    },
    location:
      lat !== null && Number.isFinite(lng) && p.longitude != null
        ? { coordinates: [lng, lat], precision: "exact" }
        : null,
    // Prices under a million are placeholders or rents, not asking prices.
    price: price !== null && price >= 1_000_000 ? price : null,
    type: VISIR_CATEGORY[category] ?? (category ? "other" : null),
    size: positive(p.size),
    rooms: positive(p.rooms),
    bedrooms: positive(p.bedrooms),
    built: null,
    fastnum: null,
    openHouse:
      typeof open.date === "string" && start
        ? {
            start: `${open.date}T${start}:00Z`,
            end: end ? `${open.date}T${end}:00Z` : null,
          }
        : null,
    // Hotlinked cover photo (D31); validation keeps https URLs only.
    image: typeof p.image === "string" && p.image ? p.image : null,
    sourceUpdated: null,
  };
}

export const visirProvider: ListingProvider = {
  info: {
    id: "visir",
    name: "Fasteignir.is",
    attribution: "Fasteignir.is",
    homepage: "https://fasteignir.visir.is/",
    expectedIntervalHours: 2,
    fixture: false,
    retainHistory: false,
  },
  configured: () =>
    process.env.LISTINGS_VISIR === "1" &&
    (!isProductionDeployment() ||
      process.env.LISTINGS_VISIR_PRODUCTION === "1"),
  async fetch() {
    const fetchedAt = new Date().toISOString();
    try {
      const candidates: unknown[] = [],
        seen = new Set<string>();
      for (let page = 1; page <= VISIR_MAX_PAGES; page++) {
        if (page > 1) await new Promise((r) => setTimeout(r, VISIR_PAUSE_MS));
        const rows = await getJson(
          `${VISIR_SEARCH}?onpage=${VISIR_PAGE_SIZE}&page=${page}`,
          { "User-Agent": USER_AGENT },
        );
        if (!Array.isArray(rows)) throw Error("óvænt snið á svari");
        let added = 0;
        for (const row of rows) {
          if (!row || typeof row !== "object") continue;
          const id = String((row as { id?: unknown }).id ?? "");
          if (seen.has(id)) continue;
          seen.add(id);
          added++;
          candidates.push(mapVisirListing(row as Record<string, unknown>));
        }
        // A short page ends the list; a page of repeats means paging is ignored.
        if (rows.length && !added)
          return {
            ...validated(candidates.filter(Boolean), fetchedAt),
            complete: false,
          };
        if (rows.length < VISIR_PAGE_SIZE) break;
        if (page === VISIR_MAX_PAGES)
          throw Error("fleiri síður en búist var við; samstillingu hætt");
      }
      return validated(candidates.filter(Boolean), fetchedAt);
    } catch (e) {
      return { ok: false, error: (e as Error).message, fetchedAt };
    }
  },
};

export const ALL_PROVIDERS = [
  manualProvider,
  fixtureProvider,
  fasteignirProvider,
  visirProvider,
  jsonFeedProvider,
];
export function configuredProviders() {
  const enabled = ALL_PROVIDERS.filter((p) => p.configured());
  if (new Set(enabled.map((p) => p.info.id)).size !== enabled.length)
    throw Error("Auðkenni auglýsingaveitna verða að vera einstök.");
  return enabled;
}
