// HTML parsing and geocoding for scripts/fetch-listings.ts (server/script only).
import * as cheerio from "cheerio";
import { numberValue } from "./data";
import {
  LISTING_SOURCE,
  inIceland,
  type ListingType,
  type ScrapedCard,
} from "./listings";

const typeByCategory: [RegExp, ListingType][] = [
  [/fjölbýli|hæð|íbúð|hæðir/i, "apartment"],
  [/einbýli|raðhús|parhús|tvíbýli|sérbýli|keðjuhús/i, "house"],
  [/sumar|frístund|orlof/i, "summer"],
  [/lóð|jörð|land/i, "land"],
];
export function listingType(category: string): ListingType {
  return typeByCategory.find(([re]) => re.test(category))?.[1] ?? "other";
}

/** "77.900.000 kr." → 77900000; "Tilboð" or blank → null. */
export function parsePrice(text: string): number | null {
  const digits = text.replace(/[^\d]/g, "");
  if (!digits || !/\d{4,}/.test(digits)) return null;
  const n = Number(digits);
  return n >= 100_000 ? n : null;
}

const intOrNull = (s: string) => {
  const n = numberValue(s.replace(/[^\d,.]/g, ""));
  return n == null ? null : Math.round(n);
};

/** Split "Naustavör 9" / "Hraunbær 102b" / "Ástún" into street and house number. */
export function splitAddress(address: string): {
  street: string;
  houseNumber: string | null;
} {
  const clean = address.replace(/\s+/g, " ").trim();
  const m =
    /^(.*?\D)\s*(\d+)([a-zA-ZáéíóúýþæöðÁÉÍÓÚÝÞÆÖÐ](?![a-zA-ZáéíóúýþæöðÁÉÍÓÚÝÞÆÖÐ]))?/.exec(
      clean,
    );
  if (!m || !m[1].trim()) return { street: clean, houseNumber: null };
  return {
    street: m[1].trim(),
    houseNumber: m[2] + (m[3] ? m[3].toLowerCase() : ""),
  };
}

/** Parse one HTML page from /ajaxsearch/getresults into listing cards. */
export function parseResultsPage(html: string): {
  cards: ScrapedCard[];
  pages: number | null;
  total: number | null;
} {
  const $ = cheerio.load(html);
  const cards = new Map<string, ScrapedCard>();
  $(".estate__item").each((_, el) => {
    const item = $(el);
    const href = item.find('a[href^="/property/"]').first().attr("href");
    const id = href?.match(/^\/property\/(\d+)/)?.[1];
    if (!id || cards.has(id)) return;
    const title = item.find(".estate__item-title").first();
    const street = title
      .find("span")
      .first()
      .text()
      .replace(/\s+/g, " ")
      .trim();
    const place = title
      .clone()
      .children("span")
      .remove()
      .end()
      .text()
      .replace(/\s+/g, " ")
      .trim();
    const pm = /^(\d{3})\s*(.*)$/.exec(place);
    const content = item.find(".estate__item-content").first();
    const scope = content.length ? content : item;
    const param = (n: number) =>
      scope.find(`.estate__parameters--${n}`).first().text().trim();
    const category = scope.find(".estate__class").first().text().trim();
    const size = numberValue(param(1).replace(/m²|m2/gi, "").trim());
    const img = item
      .find('img[src*="/pictures/"]')
      .toArray()
      .map((i) => $(i).attr("src") ?? "")
      .find((s) => !s.includes("staticmap"));
    const split = splitAddress(street);
    cards.set(id, {
      id,
      url: `${LISTING_SOURCE}/property/${id}`,
      address: street,
      street: split.street,
      houseNumber: split.houseNumber,
      postcode: pm?.[1] ?? "",
      town: (pm?.[2] ?? place).trim(),
      category,
      type: listingType(category),
      size: size && size > 0 ? size : null,
      rooms: param(2) ? intOrNull(param(2)) : null,
      bathrooms: param(3) ? intOrNull(param(3)) : null,
      bedrooms: param(4) ? intOrNull(param(4)) : null,
      price: parsePrice(scope.find(".estate__price").first().text()),
      image: img || null,
    });
  });
  const footer = $(".b-navigation-footer-rez").first().text();
  const total = /([\d.]+)\s*eignir/.exec(footer)?.[1];
  const pages = /([\d.]+)\s*síð/.exec(footer)?.[1];
  return {
    cards: [...cards.values()],
    total: total ? Number(total.replace(/\./g, "")) : null,
    pages: pages ? Number(pages.replace(/\./g, "")) : null,
  };
}

/** Coordinates embedded in a /property/{id} detail page ("lat: 64.1, lng: -21.9"). */
export function parseDetailCoordinates(html: string): [number, number] | null {
  const lat = /lat\s*[:=]\s*['"]?(-?\d{2}\.\d+)/.exec(html)?.[1];
  const lng = /lng\s*[:=]\s*['"]?(-?\d{1,3}\.\d+)/.exec(html)?.[1];
  if (!lat || !lng) return null;
  const point: [number, number] = [Number(lng), Number(lat)];
  return inIceland(point) ? point : null;
}

export const streetKey = (s: string) =>
  s.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();

/**
 * Index Staðfangaskrá rows by "street|number|postcode" (nominative and dative street
 * names). A key maps to a point only when all its rows agree within ~60 m.
 */
export function buildAddressIndex(records: Record<string, string>[]) {
  const raw = new Map<string, [number, number][]>();
  for (const a of records) {
    if (["2", "9"].includes(a.yfirfarid)) continue;
    const lat = numberValue(a.n_hnit_wgs84),
      lon = numberValue(a.e_hnit_wgs84);
    if (!lat || !lon || !inIceland([lon, lat]) || !a.husnr) continue;
    const number = a.husnr.trim() + (a.bokst ?? "").trim().toLowerCase();
    for (const name of new Set([a.heiti_nf, a.heiti_tgf])) {
      if (!name) continue;
      const key = `${streetKey(name)}|${number}|${a.postnr}`;
      const list = raw.get(key) ?? [];
      list.push([lon, lat]);
      raw.set(key, list);
    }
  }
  const index = new Map<string, [number, number]>();
  for (const [key, points] of raw) {
    const lon = points.reduce((s, p) => s + p[0], 0) / points.length,
      lat = points.reduce((s, p) => s + p[1], 0) / points.length;
    // ~60 m: 0.00055° latitude, 0.0012° longitude at 64°N.
    if (
      points.every(
        (p) => Math.abs(p[1] - lat) < 0.00055 && Math.abs(p[0] - lon) < 0.0012,
      )
    )
      index.set(key, [+lon.toFixed(6), +lat.toFixed(6)]);
  }
  return index;
}

export function geocode(
  index: Map<string, [number, number]>,
  card: Pick<ScrapedCard, "street" | "houseNumber" | "postcode">,
): [number, number] | null {
  if (!card.houseNumber || !card.postcode) return null;
  return (
    index.get(
      `${streetKey(card.street)}|${card.houseNumber}|${card.postcode}`,
    ) ?? null
  );
}
