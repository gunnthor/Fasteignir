// Normalized schema for properties currently advertised for sale ("auglýstar
// eignir"). Deliberately separate from lib/types (HMS registered sales): an asking
// price is never a transaction price and the two datasets are never merged.
import type { LngLat } from "./geo";
import type { Claim, Renovation } from "./listing-renovations";

export type ListingType =
  | "apartment" // Fjölbýli
  | "house" // Einbýli
  | "terraced" // Rað- og parhús
  | "other"; // Annað (atvinnuhúsnæði, lóðir, sumarhús…)

// Status as last reliably established. Only the provider can declare a listing
// reserved or sold; disappearing from a feed only ever yields "unavailable" and,
// after repeated confirmed absence, "withdrawn".
export type ListingStatus =
  | "active" // Auglýst til sölu (provider says active)
  | "reserved" // Provider reports an accepted offer ("Í söluferli")
  | "sold" // Provider explicitly reports sold
  | "unknown" // Present in the feed without a status the adapter understands
  | "unavailable" // Missing from the latest successful sync; not yet confirmed gone
  | "withdrawn"; // Missing from several successful syncs over 48 h ("Ekki lengur auglýst")

export type LocationPrecision = "exact" | "approximate";

// One listing as an adapter returns it, before reconciliation.
export type ProviderListing = {
  providerId: string;
  url: string;
  status: "active" | "reserved" | "sold" | "unknown";
  providerStatus: string | null;
  address: {
    street: string;
    number: string | null;
    unit: string | null;
    postcode: string | null;
    municipality: string | null;
  };
  location: { coordinates: LngLat; precision: LocationPrecision } | null;
  price: number | null;
  type: ListingType | null;
  size: number | null;
  rooms: number | null;
  bedrooms: number | null;
  built: number | null;
  // Fasteignanúmer (seven digits), when the provider states it.
  fastnum: string | null;
  openHouse: { start: string; end: string | null } | null;
  // Only set when hotlinking the image is allowed (a licence, or for Vísir
  // the owner's decision D31). Never downloaded or proxied.
  image: string | null;
  sourceUpdated: string | null;
  publishedAt?: string | null;
  agency?: string | null;
};

// A listing as stored and served, with observation history.
export type Listing = Omit<ProviderListing, "status"> & {
  // `${provider}:${providerId}`, stable for the life of the advertisement.
  key: string;
  // The same property across providers (see canonicalKey in listing-reconcile).
  canonical: string;
  provider: string;
  status: ListingStatus;
  firstSeen: string;
  lastSeen: string;
  // Last accepted sync that reported this listing as active or reserved; null
  // while the provider has never given it a status we understand.
  lastVerified: string | null;
  missingRuns: number;
  priceHistory: { at: string; price: number }[];
  // Optional for old version-1 snapshots, which have no status log.
  statusHistory?: {
    at: string;
    status: ListingStatus;
    previousSeen?: string;
  }[];
  renovations?: Renovation[];
  // Operator-provided candidate, checked independently against HMS.
  contractId?: string;
  // This site's advertisement page (/auglysingar/[id]) when the listing comes
  // from the database (D32); the card links there instead of the source.
  adPage?: string;
  // Already advertised when the source's first sync ran, so when it first
  // appeared is unknown: never shown as new (D32).
  baseline?: boolean;
  // Development fixtures are flagged on every record so they can never pass as
  // real inventory.
  fixture: boolean;
};

export type ProviderInfo = {
  id: string;
  name: string;
  // Shown under each listing ("Heimild: …").
  attribution: string;
  homepage: string;
  // How often the source refreshes, used for freshness warnings.
  expectedIntervalHours: number;
  fixture: boolean;
  // Set to false where long-term history is not authorized.
  retainHistory?: boolean;
};

export type FetchResult =
  | {
      ok: true;
      listings: ProviderListing[];
      rejected: number;
      fetchedAt: string;
      // For timestamped full exports. Loading one file twice is one observation.
      observedAt?: string;
      complete?: boolean;
      claims?: Map<string, Claim[]>;
      contracts?: Map<string, string>;
    }
  | { ok: false; error: string; fetchedAt: string };

export interface ListingProvider {
  info: ProviderInfo;
  // Whether credentials/licence are configured; an unconfigured provider is
  // never fetched and never shown as a source.
  configured(): boolean;
  fetch(): Promise<FetchResult>;
}

export type ProviderSyncStatus = {
  provider: string;
  name: string;
  attribution: string;
  fixture: boolean;
  lastAttempt: string | null;
  lastSuccess: string | null;
  lastError: string | null;
  // Consecutive failed or rejected syncs.
  failures: number;
  active: number;
  rejected: number;
  expectedIntervalHours: number;
};

export type ListingSnapshot = {
  version: 1;
  generatedAt: string;
  providers: ProviderSyncStatus[];
  listings: Listing[];
};

export type ListingEvent = {
  kind:
    | "new" // first observation of this advertisement
    | "updated" // attributes changed
    | "price" // asking price changed
    | "reappeared" // back after being unavailable/withdrawn
    | "status" // provider status changed (e.g. active → reserved)
    | "unavailable"
    | "withdrawn";
  key: string;
  at: string;
};

export const STATUS_LABEL: Record<ListingStatus, string> = {
  active: "Auglýst til sölu",
  reserved: "Í söluferli samkvæmt auglýsanda",
  sold: "Seld samkvæmt auglýsanda",
  unknown: "Staða óstaðfest",
  unavailable: "Ekki í nýjustu gögnum — staða óstaðfest",
  withdrawn: "Ekki lengur auglýst",
};

export const TYPE_LABEL: Record<ListingType, string> = {
  apartment: "Fjölbýli",
  house: "Einbýli",
  terraced: "Rað- eða parhús",
  other: "Annað",
};

// Listings worth showing on the map: still advertised as far as we know.
export const isListed = (l: Pick<Listing, "status">) =>
  l.status === "active" || l.status === "reserved" || l.status === "unknown";

// "Hagamelur 12, íbúð 0201, 107 Reykjavíkurborg"
export const addressLine = (l: Pick<ProviderListing, "address">) =>
  [
    [l.address.street, l.address.number].filter(Boolean).join(" "),
    l.address.unit,
    [l.address.postcode, l.address.municipality].filter(Boolean).join(" "),
  ]
    .filter(Boolean)
    .join(", ");
