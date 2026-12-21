// "Saga hússins": one timeline of what Fasteign's own sources record about a
// property (construction year, registered contracts, advertisements,
// renovation claims), with registered prices also shown in today's money
// using the consumer price index. Older archives are offered only as search
// links: Tímarit.is disallows automated access (robots.txt /api) and its
// content is for private use, so nothing is fetched or stored from it
// (docs/DECISIONS.md D11). No information about people is included.
import type { PropertyHistory } from "./history";
import type { PropertyRecord } from "./property-db";
import type { TimeIndex } from "./analytics";
import { ACTION, COMPONENT } from "./listing-renovations";

export type TimelineCategory =
  "construction" | "sale" | "listing" | "renovation";
export type TimelineConfidence =
  "registered" | "advertised" | "unverified" | "verified";
export type TimelineEvent = {
  date: string; // YYYY-MM-DD, or YYYY-01-01 when only the year is known
  yearOnly: boolean;
  category: TimelineCategory;
  summary: string;
  // Registered price in nominal ISK and, when the CPI covers it, in the money
  // of `realMonth`.
  nominal?: number;
  real?: number;
  source: string;
  confidence: TimelineConfidence;
  href?: string;
};

export const CATEGORY_LABEL: Record<TimelineCategory, string> = {
  construction: "Bygging",
  sale: "Kaupsamningur",
  listing: "Auglýsing",
  renovation: "Framkvæmdir",
};
export const CONFIDENCE_LABEL: Record<TimelineConfidence, string> = {
  registered: "Skráð í opinberri skrá",
  advertised: "Úr auglýsingu",
  unverified: "Óstaðfest",
  verified: "Staðfest",
};
const SOURCE_KIND: Record<string, string> = {
  listing: "Auglýsing",
  manual: "Handskráð",
  permit: "Byggingarleyfi",
  inspection: "Ástandsskýrsla",
  user: "Notandi",
  historical: "Heimild",
};
const label = (m: Record<string, string>, k: string) => m[k] ?? k;
const MONTHS = [
  "janúar",
  "febrúar",
  "mars",
  "apríl",
  "maí",
  "júní",
  "júlí",
  "ágúst",
  "september",
  "október",
  "nóvember",
  "desember",
];
// "2026-11" → "nóvember 2026"
export const monthName = (m: string) =>
  `${MONTHS[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

export const latestMonth = (index: TimeIndex | undefined) =>
  index && index.size
    ? [...index.keys()].reduce((a, b) => (b > a ? b : a))
    : null;

// A nominal amount from `date` expressed in the money of the index's latest
// month. Null when the index does not cover the month.
export function inPresentMoney(
  amount: number,
  date: string,
  index: TimeIndex | undefined,
) {
  const to = latestMonth(index);
  const base = index?.get(date.slice(0, 7));
  if (!to || !base || date.slice(0, 7) > to) return null;
  return (amount * index!.get(to)!) / base;
}

export function buildTimeline(
  history: Pick<PropertyHistory, "sales">,
  record: Pick<PropertyRecord, "listings" | "renovations"> | null,
  cpi?: TimeIndex,
): TimelineEvent[] {
  const events: TimelineEvent[] = [];
  const built = history.sales.findLast((s) => s.built)?.built;
  if (built)
    events.push({
      date: `${built}-01-01`,
      yearOnly: true,
      category: "construction",
      summary: `Byggð ${built} samkvæmt kaupskrá`,
      source: "Kaupskrá HMS",
      confidence: "registered",
    });
  for (const s of history.sales) {
    const priced = s.price > 0;
    events.push({
      date: s.date,
      yearOnly: false,
      category: "sale",
      summary: `Seld${
        s.bundle === 1
          ? " ásamt einni annarri eign"
          : s.bundle
            ? ` ásamt ${s.bundle} öðrum eignum`
            : ""
      }${priced ? "" : ", kaupverð ekki skráð"}`,
      nominal: priced ? s.price : undefined,
      real: priced
        ? (inPresentMoney(s.price, s.date, cpi) ?? undefined)
        : undefined,
      source: "Kaupskrá HMS",
      confidence: "registered",
    });
  }
  for (const l of record?.listings ?? []) {
    const first = l.prices.find((p) => p.price != null)?.price ?? null;
    events.push({
      date: l.firstSeen.slice(0, 10),
      yearOnly: false,
      category: "listing",
      summary: first ? "Auglýst til sölu" : "Auglýst til sölu, verð ekki gefið",
      nominal: first ?? undefined,
      source: l.source,
      confidence: "advertised",
      href: l.url ?? undefined,
    });
    if (l.removedAt)
      events.push({
        date: l.removedAt.slice(0, 10),
        yearOnly: false,
        category: "listing",
        summary: "Hætt að auglýsa",
        source: l.source,
        confidence: "advertised",
      });
  }
  for (const r of record?.renovations ?? []) {
    // Completed work only; website entries count once verified (D29).
    if (!r.yearFrom || r.stage !== "completed") continue;
    if (r.sourceKind === "user" && r.verification !== "verified") continue;
    events.push({
      date: `${r.yearFrom}-01-01`,
      yearOnly: true,
      category: "renovation",
      summary: `${label(COMPONENT, r.component)}: ${label(ACTION, r.action)}${r.estimated ? " (ár áætlað)" : ""}`,
      source: label(SOURCE_KIND, r.sourceKind),
      confidence: r.verification === "verified" ? "verified" : "unverified",
    });
  }
  // Newest first; year-only events sort to the start of their year.
  return events.sort((a, b) => b.date.localeCompare(a.date));
}

export const decadeOf = (date: string) =>
  Math.floor(Number(date.slice(0, 4)) / 10) * 10;

// Search links for Tímarit.is (newspapers and magazines). Both the
// nominative and the dative street name are searched, as exact phrases,
// oldest first.
export function archiveSearches(names: string[]) {
  return [...new Set(names.map((n) => n.trim()).filter(Boolean))].map(
    (name) => ({
      label: name,
      href: `https://timarit.is/search?q=${encodeURIComponent(`"${name}"`)}&sort=date`,
    }),
  );
}
