// URL state for /eignaleit, shared by the server page and the client explorer.
import { typeLabels, type ListingType } from "./listings";

export type ListingFilters = {
  q: string;
  type: "all" | ListingType;
  minPrice: string;
  maxPrice: string;
  minSize: string;
  maxSize: string;
  rooms: number;
  sort: "new" | "price-asc" | "price-desc" | "ppm-asc" | "deal";
  inView: boolean;
};
export const DEFAULT_LISTING_FILTERS: ListingFilters = {
  q: "",
  type: "all",
  minPrice: "",
  maxPrice: "",
  minSize: "",
  maxSize: "",
  rooms: 0,
  sort: "new",
  inView: true,
};
export function parseListingFilters(
  p: Record<string, string | string[] | undefined>,
): ListingFilters {
  const s = (k: string) => {
    const v = p[k];
    return (Array.isArray(v) ? v[0] : v)?.slice(0, 80) ?? "";
  };
  const numeric = (k: string) => (/^\d+(\.\d+)?$/.test(s(k)) ? s(k) : "");
  const type = s("type") as ListingFilters["type"];
  const sort = s("sort") as ListingFilters["sort"];
  return {
    q: s("q"),
    type: type in typeLabels ? type : "all",
    minPrice: numeric("minPrice"),
    maxPrice: numeric("maxPrice"),
    minSize: numeric("minSize"),
    maxSize: numeric("maxSize"),
    rooms: Math.min(5, Number(numeric("rooms")) || 0),
    sort: ["price-asc", "price-desc", "ppm-asc", "deal"].includes(sort)
      ? sort
      : "new",
    inView: s("inView") !== "0",
  };
}
export function serializeListingFilters(f: ListingFilters) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(f) as [keyof ListingFilters, unknown][]) {
    if (v === DEFAULT_LISTING_FILTERS[k]) continue;
    p.set(k, typeof v === "boolean" ? (v ? "1" : "0") : String(v));
  }
  return p.toString();
}
