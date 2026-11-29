// Current for-sale listings scraped from fasteignir.visir.is (see scripts/fetch-listings.ts).
// Listings are asking prices, never registered sales: they must not feed price statistics.

export const LISTING_SOURCE = "https://fasteignir.visir.is";

export type ListingType = "apartment" | "house" | "summer" | "land" | "other";

export type Listing = {
  id: string;
  url: string;
  address: string;
  street: string;
  houseNumber: string | null;
  postcode: string;
  town: string;
  category: string;
  type: ListingType;
  size: number | null;
  rooms: number | null;
  bathrooms: number | null;
  bedrooms: number | null;
  price: number | null;
  image: string | null;
  coordinates: [number, number] | null;
  coordinateSource: "stadfangaskra" | "visir" | null;
  firstSeen: string;
  lastSeen: string;
};

export type ScrapedCard = Omit<
  Listing,
  "coordinates" | "coordinateSource" | "firstSeen" | "lastSeen"
>;

export const typeLabels: Record<ListingType, string> = {
  apartment: "Fjölbýli",
  house: "Sérbýli",
  summer: "Sumarhús",
  land: "Lóðir og jarðir",
  other: "Annað",
};

export const inIceland = ([lon, lat]: [number, number]) =>
  lat >= 63 && lat <= 67.5 && lon >= -25 && lon <= -12;
