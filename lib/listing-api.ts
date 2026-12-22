// The public listings payload: every listing still advertised (bounded), with
// per-provider freshness so the interface can warn about stale data.
import { freshness, staleAfterHours } from "./listing-reconcile";
import { isListed, type Listing, type ListingSnapshot } from "./listing-types";
import { inventory, observedDays, type ConfirmedSale } from "./listing-history";

export const MAX_LISTINGS = 5000;
// From the database (D32): every advertisement in the postcode scope (~7 600).
export const MAX_DB_LISTINGS = 12000;

// Fields the browser never needs are dropped (about a fifth of the payload).
export type PublicListing = Omit<
  Listing,
  | "missingRuns"
  | "providerId"
  | "canonical"
  | "lastSeen"
  | "sourceUpdated"
  | "contractId"
> & { observedDays: number | null };
export function publicListing(listing: Listing): PublicListing {
  const {
    missingRuns: _m,
    providerId: _p,
    canonical: _c,
    lastSeen: _l,
    sourceUpdated: _s,
    contractId: _id,
    ...l
  } = listing;
  return { ...l, observedDays: observedDays(listing) };
}
export type SourceStatus = {
  id: string;
  name: string;
  attribution: string;
  fixture: boolean;
  lastSuccess: string | null;
  lastAttempt: string | null;
  failing: boolean;
  freshness: "fresh" | "stale" | "never";
  staleAfterHours: number;
  count: number;
};
export type ArchivedListing = {
  listing: PublicListing;
  sourceName: string;
  syncedAt: string | null;
  sale: ConfirmedSale | null;
};
export type ListingsResponse = {
  // "none": no authorized source is connected yet.
  state: "none" | "ok" | "stale";
  generatedAt: string | null;
  sources: SourceStatus[];
  fixture: boolean;
  monitoring: boolean;
  truncated: boolean;
  listings: PublicListing[];
  inventory?: ReturnType<typeof inventory>;
};

export function buildListingsResponse(
  snapshot: ListingSnapshot | null,
  monitoring: boolean,
  now: string,
  max = MAX_LISTINGS,
): ListingsResponse {
  if (!snapshot || !snapshot.providers.length)
    return {
      state: "none",
      generatedAt: snapshot?.generatedAt ?? null,
      sources: [],
      fixture: false,
      monitoring,
      truncated: false,
      listings: [],
    };
  const sources: SourceStatus[] = snapshot.providers.map((p) => ({
    id: p.provider,
    name: p.name,
    attribution: p.attribution,
    fixture: p.fixture,
    lastSuccess: p.lastSuccess,
    lastAttempt: p.lastAttempt,
    failing: p.failures > 0,
    freshness: freshness(p, now),
    staleAfterHours: staleAfterHours(p),
    count: 0,
  }));
  const byId = new Map(sources.map((s) => [s.id, s]));
  const listed = snapshot.listings
    .filter((l) => isListed(l) && byId.has(l.provider))
    // Newest first, so truncation drops the oldest advertisements.
    .sort(
      (a, b) =>
        b.firstSeen.localeCompare(a.firstSeen) || a.key.localeCompare(b.key),
    );
  for (const l of listed) byId.get(l.provider)!.count++;
  return {
    state: sources.some((s) => s.freshness !== "fresh") ? "stale" : "ok",
    generatedAt: snapshot.generatedAt,
    sources,
    fixture: sources.some((s) => s.fixture),
    monitoring,
    truncated: listed.length > max,
    inventory: inventory(listed),
    listings: listed.slice(0, max).map(publicListing),
  };
}
