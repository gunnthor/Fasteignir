// Shared listing builders for the listing and Eignavakt unit tests.
import type { ProviderInfo, ProviderListing } from "../../lib/listing-types";

export const INFO: ProviderInfo = {
  id: "test",
  name: "Prófveita",
  attribution: "Prófveita",
  homepage: "https://example.com/",
  expectedIntervalHours: 2,
  fixture: false,
};

export function listing(
  id: string,
  extra: Partial<ProviderListing> = {},
): ProviderListing {
  return {
    providerId: id,
    url: `https://example.com/eign/${id}`,
    status: "active",
    providerStatus: "Til sölu",
    address: {
      street: "Prófunargata",
      number: id.replace(/\D/g, "") || "1",
      unit: null,
      postcode: "107",
      municipality: "Reykjavíkurborg",
    },
    location: { coordinates: [-21.9566, 64.1453], precision: "exact" },
    price: 79_900_000,
    type: "apartment",
    size: 85,
    rooms: 3,
    bedrooms: 2,
    built: 1962,
    fastnum: null,
    openHouse: null,
    image: null,
    sourceUpdated: null,
    ...extra,
  };
}
