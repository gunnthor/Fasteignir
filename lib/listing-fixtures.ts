// Development fixtures: clearly synthetic listings for building and testing the
// map and the alert pipeline before a licensed source is connected. Street names
// are invented ("Prófunargata"), links point to example.com and every record is
// flagged `fixture`. The provider refuses to run on a production deployment
// (see lib/listing-providers).
import type { LngLat } from "./geo";
import type { ListingType, ProviderListing } from "./listing-types";

// Anchor points in the Capital Region (approximate neighbourhood centres).
const PLACES: {
  name: string;
  postcode: string;
  municipality: string;
  at: LngLat;
}[] = [
  {
    name: "Vesturbær",
    postcode: "107",
    municipality: "Reykjavíkurborg",
    at: [-21.958, 64.146],
  },
  {
    name: "Miðborg",
    postcode: "101",
    municipality: "Reykjavíkurborg",
    at: [-21.935, 64.145],
  },
  {
    name: "Hlíðar",
    postcode: "105",
    municipality: "Reykjavíkurborg",
    at: [-21.911, 64.135],
  },
  {
    name: "Laugardalur",
    postcode: "104",
    municipality: "Reykjavíkurborg",
    at: [-21.872, 64.139],
  },
  {
    name: "Háaleiti",
    postcode: "108",
    municipality: "Reykjavíkurborg",
    at: [-21.866, 64.128],
  },
  {
    name: "Breiðholt",
    postcode: "109",
    municipality: "Reykjavíkurborg",
    at: [-21.842, 64.106],
  },
  {
    name: "Árbær",
    postcode: "110",
    municipality: "Reykjavíkurborg",
    at: [-21.79, 64.118],
  },
  {
    name: "Grafarvogur",
    postcode: "112",
    municipality: "Reykjavíkurborg",
    at: [-21.79, 64.143],
  },
  {
    name: "Kópavogur",
    postcode: "200",
    municipality: "Kópavogsbær",
    at: [-21.893, 64.11],
  },
  {
    name: "Salahverfi",
    postcode: "201",
    municipality: "Kópavogsbær",
    at: [-21.86, 64.087],
  },
  {
    name: "Garðabær",
    postcode: "210",
    municipality: "Garðabær",
    at: [-21.92, 64.088],
  },
  {
    name: "Hafnarfjörður",
    postcode: "220",
    municipality: "Hafnarfjarðarkaupstaður",
    at: [-21.955, 64.067],
  },
  {
    name: "Mosfellsbær",
    postcode: "270",
    municipality: "Mosfellsbær",
    at: [-21.7, 64.166],
  },
  {
    name: "Seltjarnarnes",
    postcode: "170",
    municipality: "Seltjarnarnesbær",
    at: [-21.995, 64.153],
  },
];
const STREETS = [
  "Prófunargata",
  "Sýnidæmisvegur",
  "Tilraunastígur",
  "Dæmahagi",
  "Prufutún",
];

// Small deterministic PRNG (mulberry32) so fixtures are identical on every run.
function random(seed: number) {
  return () => {
    seed |= 0;
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const FIXTURE_COUNT = 180;

export function fixtureListings(
  count = FIXTURE_COUNT,
  now = new Date(),
): ProviderListing[] {
  const r = random(20261018),
    out: ProviderListing[] = [],
    // Open houses two days ahead, 17:00–17:30 UTC.
    day = new Date(now.getTime() + 2 * 86_400_000).toISOString().slice(0, 10);
  for (let i = 0; i < count; i++) {
    const place = PLACES[Math.floor(r() * PLACES.length)],
      type: ListingType =
        r() < 0.62
          ? "apartment"
          : r() < 0.5
            ? "terraced"
            : r() < 0.85
              ? "house"
              : "other",
      size =
        type === "apartment"
          ? Math.round(45 + r() * 95)
          : type === "other"
            ? Math.round(30 + r() * 300)
            : Math.round(120 + r() * 180),
      ppmBase = place.postcode < "110" ? 980_000 : 760_000,
      price =
        Math.round((size * ppmBase * (0.8 + r() * 0.45)) / 100_000) * 100_000,
      // About 1.2 km of jitter around the anchor.
      at: LngLat = [
        place.at[0] + (r() - 0.5) * 0.045,
        place.at[1] + (r() - 0.5) * 0.02,
      ],
      // Some listings deliberately lack data the provider might not state.
      missingRooms = r() < 0.08,
      missingLocation = i % 37 === 5,
      approximate = i % 11 === 3,
      // Every tenth pair shares a building, to exercise stacked markers.
      number = String(
        i % 10 === 1 ? Math.floor((i - 1) / 2) + 1 : Math.floor(i / 2) + 1,
      ),
      rooms = Math.max(1, Math.round(size / 28));
    out.push({
      providerId: `fx-${String(i + 1).padStart(4, "0")}`,
      url: `https://example.com/profunargogn/${i + 1}`,
      status: i % 23 === 7 ? "reserved" : i % 41 === 9 ? "unknown" : "active",
      providerStatus:
        i % 23 === 7 ? "Tilboð samþykkt" : i % 41 === 9 ? null : "Til sölu",
      address: {
        street: STREETS[i % STREETS.length],
        number,
        unit:
          type === "apartment"
            ? `íbúð ${String(1 + (i % 4)).padStart(2, "0")}0${1 + (i % 3)}`
            : null,
        postcode: place.postcode,
        municipality: place.municipality,
      },
      location: missingLocation
        ? null
        : {
            coordinates: [round(at[0]), round(at[1])],
            precision: approximate ? "approximate" : "exact",
          },
      price: i % 53 === 13 ? null : price,
      type,
      size,
      rooms: missingRooms ? null : rooms,
      bedrooms: missingRooms || i % 3 === 0 ? null : Math.max(0, rooms - 1),
      built: r() < 0.1 ? null : Math.round(1945 + r() * 80),
      fastnum: null,
      openHouse:
        i % 9 === 4
          ? { start: `${day}T17:00:00.000Z`, end: `${day}T17:30:00.000Z` }
          : null,
      image: null,
      sourceUpdated: null,
    });
  }
  return out;
}
const round = (n: number) => Math.round(n * 1e6) / 1e6;
