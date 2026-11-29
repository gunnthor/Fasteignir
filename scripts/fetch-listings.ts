// Collects properties currently for sale on fasteignir.visir.is for the /eignaleit map.
// Usage: npm run listings [-- --limit-pages N] [--max-details N] [--allow-mass-removal]
// Polite by design: one request at a time with a pause; robots.txt allows these paths.
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { gzipSync, gunzipSync } from "node:zlib";
import { decodeCSV } from "../lib/data";
import { LISTING_SOURCE } from "../lib/listings";
import {
  buildAddressIndex,
  geocode,
  parseDetailCoordinates,
  parseResultsPage,
} from "../lib/listings-scrape";
import type { Listing, ScrapedCard } from "../lib/listings";

const OUT = "data/processed/listings.json.gz",
  REPORT = "data/processed/listings-report.json",
  COORDS = "data/state/listing-coords.json",
  DELAY_MS = 700,
  UA = "Mozilla/5.0 (compatible; fasteign-local/0.1; personal research)";

const args = process.argv.slice(2);
const flag = (name: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? Number(args[i + 1]) : null;
};
const limitPages = flag("--limit-pages"),
  maxDetails = flag("--max-details") ?? 4000,
  allowMassRemoval = args.includes("--allow-mass-removal");

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function get(url: string, attempt = 1): Promise<string> {
  try {
    const res = await fetch(url, {
      headers: { "User-Agent": UA, "X-Requested-With": "XMLHttpRequest" },
      signal: AbortSignal.timeout(30_000),
    });
    if (!res.ok) throw Error(`HTTP ${res.status}`);
    return await res.text();
  } catch (e) {
    if (attempt >= 4) throw Error(`${url}: ${(e as Error).message}`);
    await sleep(2000 * 2 ** attempt);
    return get(url, attempt + 1);
  }
}

async function writeAtomic(path: string, data: string | Buffer) {
  await writeFile(path + ".tmp", data);
  await rename(path + ".tmp", path);
}

async function readPrevious(): Promise<Listing[]> {
  if (!existsSync(OUT)) return [];
  return JSON.parse(gunzipSync(await readFile(OUT)).toString());
}

async function main() {
  await mkdir("data/processed", { recursive: true });
  await mkdir("data/state", { recursive: true });
  const today = new Date().toISOString().slice(0, 10);
  const previous = new Map((await readPrevious()).map((l) => [l.id, l]));
  const coordCache: Record<string, [number, number] | null> = existsSync(COORDS)
    ? JSON.parse(await readFile(COORDS, "utf8"))
    : {};

  // 1. Crawl result pages.
  const cards = new Map<string, ScrapedCard>();
  let pages = limitPages ?? Infinity,
    total: number | null = null,
    emptyStreak = 0;
  for (let page = 1; page <= pages; page++) {
    const html = await get(
      `${LISTING_SOURCE}/ajaxsearch/getresults?stype=sale&page=${page}`,
    );
    const parsed = parseResultsPage(html);
    if (page === 1) {
      if (!parsed.cards.length)
        throw Error("No listings on first page: markup changed?");
      total = parsed.total;
      if (parsed.pages) pages = Math.min(pages, parsed.pages);
      console.log(
        `Visir reports ${total ?? "?"} listings on ${parsed.pages ?? "?"} pages`,
      );
    }
    const before = cards.size;
    for (const c of parsed.cards) if (!cards.has(c.id)) cards.set(c.id, c);
    emptyStreak = cards.size === before ? emptyStreak + 1 : 0;
    if (emptyStreak >= 3) break;
    if (page % 25 === 0 || page === pages)
      console.log(`  page ${page}/${pages}: ${cards.size} unique listings`);
    await sleep(DELAY_MS);
  }

  // 2. Coordinates: official address register first, Visir detail page as fallback.
  const index = existsSync("data/raw/stadfangaskra.csv")
    ? buildAddressIndex(
        decodeCSV(await readFile("data/raw/stadfangaskra.csv")).records,
      )
    : new Map<string, [number, number]>();
  if (!index.size)
    console.warn(
      "data/raw/stadfangaskra.csv missing: run `npm run ingest` first for better geocoding",
    );
  const counts = { stadfangaskra: 0, visir: 0, none: 0 };
  let detailFetches = 0;
  const listings: Listing[] = [];
  for (const card of cards.values()) {
    let coordinates = geocode(index, card),
      coordinateSource: Listing["coordinateSource"] = coordinates
        ? "stadfangaskra"
        : null;
    if (!coordinates) {
      if (!(card.id in coordCache) && detailFetches < maxDetails) {
        detailFetches++;
        try {
          coordCache[card.id] = parseDetailCoordinates(await get(card.url));
        } catch (e) {
          console.warn((e as Error).message);
        }
        await sleep(DELAY_MS);
        if (detailFetches % 200 === 0) {
          console.log(`  ${detailFetches} detail pages fetched`);
          await writeAtomic(COORDS, JSON.stringify(coordCache));
        }
      }
      coordinates = coordCache[card.id] ?? null;
      if (coordinates) coordinateSource = "visir";
    }
    counts[coordinateSource ?? "none"]++;
    listings.push({
      ...card,
      coordinates,
      coordinateSource,
      firstSeen: previous.get(card.id)?.firstSeen ?? today,
      lastSeen: today,
    });
  }
  await writeAtomic(COORDS, JSON.stringify(coordCache));

  // 3. Guards and output.
  if (
    !limitPages &&
    !allowMassRemoval &&
    previous.size > 500 &&
    listings.length < previous.size * 0.5
  )
    throw Error(
      `Only ${listings.length} listings vs ${previous.size} last run; refusing to overwrite (use --allow-mass-removal)`,
    );
  listings.sort((a, b) => +b.id - +a.id);
  await writeAtomic(OUT, gzipSync(JSON.stringify(listings)));
  const report = {
    scrapedAt: new Date().toISOString(),
    source: LISTING_SOURCE,
    reportedTotal: total,
    count: listings.length,
    partial: !!limitPages,
    coordinates: counts,
    detailFetches,
    newSinceLastRun: listings.filter((l) => !previous.has(l.id)).length,
    removedSinceLastRun: [...previous.keys()].filter((id) => !cards.has(id))
      .length,
    categories: Object.fromEntries(
      [...new Set(listings.map((l) => l.category))].map((c) => [
        c,
        listings.filter((l) => l.category === c).length,
      ]),
    ),
  };
  await writeAtomic(REPORT, JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
