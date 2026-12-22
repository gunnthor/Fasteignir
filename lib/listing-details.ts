// The advertisement page on fasteignir.visir.is (/property/<id>/): photos,
// description and the facts the advertiser states (D31). Server/worker only.
// The page is HTML without a documented format; the parser is deliberately
// tolerant and returns null when the page does not look like an
// advertisement, so a layout change fails loudly instead of storing nothing.
import { createHash } from "node:crypto";
import * as cheerio from "cheerio";

export const VISIR_SITE = "https://fasteignir.visir.is";
export const visirPropertyUrl = (id: string) =>
  `${VISIR_SITE}/property/${encodeURIComponent(id)}/`;

export type ListingDetails = {
  description: string | null;
  // Large photos in the advertisement's order and a small version of each.
  images: string[];
  thumbnails: string[];
  features: string[];
  fastnum: string | null;
  builtYear: number | null;
  areaM2: number | null;
  rooms: number | null;
  bathrooms: number | null;
  bedrooms: number | null;
  fasteignamat: number | null;
  brunabotamat: number | null;
  encumbrances: number | null;
  listedOn: string | null; // YYYY-MM-DD
  agency: string | null;
  category: string | null;
  title: string | null;
  price: number | null;
};

const MONTHS: Record<string, number> = {
  jan: 1,
  feb: 2,
  mar: 3,
  apr: 4,
  maí: 5,
  mai: 5,
  jún: 6,
  jun: 6,
  júl: 7,
  jul: 7,
  ágú: 8,
  agu: 8,
  ág: 8,
  sep: 9,
  okt: 10,
  nóv: 11,
  nov: 11,
  des: 12,
};

// "21. des. 2026" → "2026-12-21".
export function parseIcelandicDate(text: string): string | null {
  const m = /(\d{1,2})\.\s*([\p{L}]+)\.?\s*(\d{4})/u.exec(text);
  if (!m) return null;
  const month = MONTHS[m[2].toLocaleLowerCase("is").slice(0, 3)];
  const day = Number(m[1]),
    year = Number(m[3]);
  if (!month || day < 1 || day > 31 || year < 1990 || year > 2100) return null;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

// "54.900.000 kr." → 54900000; "0 kr." or blank → null.
export function parseKronur(text: string): number | null {
  const digits = text.replace(/[^\d]/g, "");
  const n = digits ? Number(digits) : 0;
  return n > 0 && n < 100_000_000_000 ? n : null;
}

// "89,6 m²" → 89.6
const decimal = (text: string) => {
  const m = /(\d+(?:[.,]\d+)?)/.exec(text.replace(/\.(?=\d{3}\b)/g, ""));
  const n = m ? Number(m[1].replace(",", ".")) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
};

const clean = (s: string) => s.replace(/\s+/g, " ").trim();

// Plain text with paragraph breaks from the description's HTML.
export function htmlToText(html: string): string {
  const $ = cheerio.load(`<div id="x">${html}</div>`);
  const root = $("#x");
  root.find("script, style, iframe, img").remove();
  root.find("br").replaceWith("\n");
  root.find("p, div, li, h1, h2, h3, h4, h5, h6, tr, ul, ol").each((_, el) => {
    if (el.tagName === "li") $(el).prepend("\n• ");
    else $(el).prepend("\n").append("\n");
  });
  return root
    .text()
    .replace(/\r/g, "")
    .replace(/\u00a0/g, " ")
    .split("\n")
    .map((line) => line.replace(/[ \t]+/g, " ").trim())
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

const PHOTO =
  /pictures\/(\d+)\/([0-9a-f]{16,64})-(\d+)x(\d+)\.(jpe?g|png|webp)/gi;

// Every photo of this advertisement on the page (other advertisements'
// thumbnails and the static map are left out), largest size of each.
export function photosOf(html: string, providerId: string) {
  const sizes = new Map<string, { w: number; url: string }[]>();
  for (const m of html.matchAll(PHOTO)) {
    if (m[1] !== providerId) continue;
    const start = m.index ?? 0;
    // Recover the full URL (host may differ between pages).
    const before = html.lastIndexOf("http", start);
    const url =
      before >= 0 &&
      start - before < 80 &&
      !/["'\s]/.test(html.slice(before, start))
        ? html.slice(before, start) + m[0]
        : `https://api-beta.fasteignir.is/${m[0]}`;
    if (!url.startsWith("https://")) continue;
    const list = sizes.get(m[2]) ?? [];
    if (!list.some((x) => x.url === url)) list.push({ w: Number(m[3]), url });
    sizes.set(m[2], list);
  }
  const images: string[] = [],
    thumbnails: string[] = [];
  for (const list of sizes.values()) {
    const byWidth = [...list].sort((a, b) => b.w - a.w);
    images.push(byWidth[0].url);
    // The smallest at least 300 px wide, for lists and the gallery strip.
    const small = [...list].sort((a, b) => a.w - b.w).find((x) => x.w >= 300);
    thumbnails.push((small ?? byWidth[0]).url);
  }
  return { images, thumbnails };
}

export function parseVisirDetail(
  html: string,
  providerId: string,
): ListingDetails | null {
  const $ = cheerio.load(html);
  const facts = new Map<string, string>();
  $(".property__bottom-item").each((_, el) => {
    const label = clean($(el).find(".property__bottom-text").first().text());
    const value = clean($(el).find(".property__bottom-title").first().text());
    if (label) facts.set(label.toLocaleLowerCase("is"), value);
  });
  const title = clean($(".property__center-title").first().text()) || null;
  if (!title && !facts.size) return null;

  let builtYear: number | null = null,
    areaM2: number | null = null,
    rooms: number | null = null,
    bathrooms: number | null = null,
    bedrooms: number | null = null;
  const features: string[] = [];
  $(".description__head-text").each((_, el) => {
    const t = clean($(el).text());
    if (!t) return;
    let m: RegExpExecArray | null;
    if ((m = /^Byggt\s+(\d{4})$/i.exec(t))) builtYear = Number(m[1]);
    else if (/m²$|m2$/i.test(t)) areaM2 = decimal(t);
    else if (/baðherb/i.test(t)) bathrooms = decimal(t);
    else if (/svefnh/i.test(t)) bedrooms = decimal(t);
    else if (/herb\.?$/i.test(t)) rooms = decimal(t);
    else if (t.length <= 60 && !features.includes(t)) features.push(t);
  });
  const year = new Date().getUTCFullYear();
  if (builtYear !== null && (builtYear < 1700 || builtYear > year + 5))
    builtYear = null;

  const fastnum =
    /(\d{7})/.exec(facts.get("fasteignanúmer") ?? "")?.[1] ?? null;
  const descriptionHtml = $(".description__bottom-text").first().html();
  const description = descriptionHtml ? htmlToText(descriptionHtml) : "";
  const dateText = $(".property-date-row").first().text();
  const agency =
    clean(
      $('.agency a[href*="/realestate/view/"] img').first().attr("alt") ??
        $('a[href*="/realestate/view/"] img').first().attr("alt") ??
        "",
    ) || null;
  const { images, thumbnails } = photosOf(html, providerId);
  return {
    description: description ? description.slice(0, 30_000) : null,
    images: images.slice(0, 200),
    thumbnails: thumbnails.slice(0, 200),
    features,
    fastnum,
    builtYear,
    areaM2,
    rooms,
    bathrooms,
    bedrooms,
    fasteignamat: parseKronur(facts.get("fasteignamat") ?? ""),
    brunabotamat: parseKronur(facts.get("brunabótamat") ?? ""),
    encumbrances: parseKronur(facts.get("áhvílandi") ?? ""),
    listedOn: /Skráð/.test(dateText) ? parseIcelandicDate(dateText) : null,
    agency: agency ? agency.slice(0, 120) : null,
    category: clean($(".property__center-class").first().text()) || null,
    title,
    price: parseKronur($(".property__center-price").first().text()),
  };
}

export function detailsHash(d: ListingDetails) {
  return createHash("sha256")
    .update(JSON.stringify(d))
    .digest("hex")
    .slice(0, 32);
}
