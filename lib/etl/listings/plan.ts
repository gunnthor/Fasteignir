// Pure planning of one listing sync: compares a provider's accepted result
// with the stored listings of that source and returns every write needed.
// The caller (lib/etl/listings/sync.ts) applies the plan in one transaction.
import { createHash } from "node:crypto";
import type { ProviderListing } from "../../listing-types";

export type StoredListing = {
  listingId: number;
  providerListingId: string;
  status:
    | "active"
    | "reserved"
    | "unavailable"
    | "removed"
    | "sold_reported"
    | "sold_confirmed"
    | "out_of_scope";
  payloadHash: string;
  currentPrice: number | null;
  lastSeenAt: string;
  missingRuns: number;
};

export type Grace = { hours: number; runs: number };

export type ListingEvent =
  | "listed"
  | "price_increased"
  | "price_reduced"
  | "price_hidden"
  | "price_shown"
  | "unavailable"
  | "seen_again"
  | "removed"
  | "relisted"
  | "reserved"
  | "sold_reported"
  | "details_changed";

export type Payload = ReturnType<typeof listingPayload>;

// Structured, factual fields only. No description text, no images, and no
// open-house times (they change weekly and are not a property fact).
export function listingPayload(p: ProviderListing) {
  return {
    url: p.url,
    providerStatus: p.providerStatus,
    street: p.address.street,
    number: p.address.number,
    unit: p.address.unit,
    postcode: p.address.postcode,
    municipality: p.address.municipality,
    lon: p.location?.coordinates[0] ?? null,
    lat: p.location?.coordinates[1] ?? null,
    precision: p.location?.precision ?? null,
    price: p.price,
    type: p.type,
    size: p.size,
    rooms: p.rooms,
    bedrooms: p.bedrooms,
    built: p.built,
    fastnum: p.fastnum,
    publishedAt: p.publishedAt ?? null,
    agency: p.agency ?? null,
  };
}

export function payloadHash(payload: Payload) {
  const keys = Object.keys(payload).sort() as (keyof Payload)[];
  return createHash("sha256")
    .update(JSON.stringify(keys.map((k) => [k, payload[k]])))
    .digest("hex")
    .slice(0, 32);
}

export type Plan = {
  inserts: {
    providerListingId: string;
    status: StoredListing["status"];
    payload: Payload;
    hash: string;
    events: ListingEvent[];
  }[];
  updates: {
    listingId: number;
    providerListingId: string;
    status: StoredListing["status"];
    payload: Payload | null; // null: structured fields unchanged
    hash: string;
    priceChanged: boolean;
    relisted: boolean;
    events: { event: ListingEvent; detail?: Record<string, unknown> }[];
  }[];
  seen: number[]; // unchanged listings: only last_seen_* and missing_runs = 0
  missing: {
    listingId: number;
    status: StoredListing["status"];
    missingRuns: number;
    event: ListingEvent | null;
  }[];
  counts: {
    new: number;
    changed: number;
    unchanged: number;
    priceChanges: number;
    unavailable: number;
    removed: number;
    relisted: number;
  };
};

const statusFrom = (p: ProviderListing): StoredListing["status"] =>
  p.status === "reserved"
    ? "reserved"
    : p.status === "sold"
      ? "sold_reported"
      : "active";

export function planSync(
  stored: StoredListing[],
  incoming: ProviderListing[],
  now: string,
  grace: Grace,
): Plan {
  const byId = new Map(stored.map((s) => [s.providerListingId, s]));
  const present = new Set<string>();
  const plan: Plan = {
    inserts: [],
    updates: [],
    seen: [],
    missing: [],
    counts: {
      new: 0,
      changed: 0,
      unchanged: 0,
      priceChanges: 0,
      unavailable: 0,
      removed: 0,
      relisted: 0,
    },
  };
  for (const p of incoming) {
    if (present.has(p.providerId)) continue; // duplicates within a result
    present.add(p.providerId);
    const payload = listingPayload(p);
    const hash = payloadHash(payload);
    const old = byId.get(p.providerId);
    const status = statusFrom(p);
    if (!old) {
      const events: ListingEvent[] = ["listed"];
      if (status === "reserved") events.push("reserved");
      if (status === "sold_reported") events.push("sold_reported");
      plan.inserts.push({
        providerListingId: p.providerId,
        status,
        payload,
        hash,
        events,
      });
      plan.counts.new++;
      continue;
    }
    const events: Plan["updates"][number]["events"] = [];
    let relisted = false;
    // A confirmed sale is final for this advertisement.
    let next: StoredListing["status"] =
      old.status === "sold_confirmed" ? "sold_confirmed" : status;
    if (old.status === "removed") {
      events.push({
        event: "relisted",
        detail: { removedSince: old.lastSeenAt },
      });
      relisted = true;
      plan.counts.relisted++;
    } else if (old.status === "unavailable")
      events.push({
        event: "seen_again",
        detail: { missingRuns: old.missingRuns },
      });
    else if (old.status === "out_of_scope")
      // Back inside a widened postcode scope: followed again from here.
      events.push({ event: "seen_again", detail: { outOfScope: true } });
    if (next === "reserved" && old.status !== "reserved")
      events.push({ event: "reserved" });
    if (next === "sold_reported" && old.status !== "sold_reported")
      events.push({ event: "sold_reported" });
    if (old.status === "sold_confirmed") next = "sold_confirmed";
    const priceChanged = (p.price ?? null) !== (old.currentPrice ?? null);
    if (priceChanged) {
      plan.counts.priceChanges++;
      const detail = { from: old.currentPrice, to: p.price };
      if (old.currentPrice === null)
        events.push({ event: "price_shown", detail });
      else if (p.price === null) events.push({ event: "price_hidden", detail });
      else
        events.push({
          event:
            p.price < old.currentPrice ? "price_reduced" : "price_increased",
          detail,
        });
    }
    const fieldsChanged = hash !== old.payloadHash;
    if (fieldsChanged && !priceChanged)
      events.push({ event: "details_changed" });
    if (!events.length && next === old.status && !fieldsChanged) {
      plan.seen.push(old.listingId);
      plan.counts.unchanged++;
      continue;
    }
    plan.updates.push({
      listingId: old.listingId,
      providerListingId: p.providerId,
      status: next,
      payload: fieldsChanged ? payload : null,
      hash,
      priceChanged,
      relisted,
      events,
    });
    plan.counts.changed++;
  }
  const hoursSince = (t: string) =>
    (Date.parse(now) - Date.parse(t)) / 3_600_000;
  for (const s of stored) {
    if (present.has(s.providerListingId)) continue;
    if (
      s.status === "removed" ||
      s.status === "sold_confirmed" ||
      s.status === "out_of_scope"
    )
      continue;
    const missingRuns = s.missingRuns + 1;
    let status: StoredListing["status"] = s.status;
    let event: ListingEvent | null = null;
    if (missingRuns >= grace.runs && hoursSince(s.lastSeenAt) >= grace.hours) {
      status = "removed";
      event = "removed";
      plan.counts.removed++;
    } else if (s.status === "active" || s.status === "reserved") {
      status = "unavailable";
      event = "unavailable";
      plan.counts.unavailable++;
    } else if (s.status === "sold_reported") {
      // Sold according to the source and now gone: keep the claim, it ends here.
      status = "sold_reported";
    }
    plan.missing.push({ listingId: s.listingId, status, missingRuns, event });
  }
  return plan;
}

// Price history summary for one listing (timeline + reductions), used by pages.
export function priceSummary(history: { at: string; price: number | null }[]) {
  const priced = history.filter((h) => h.price !== null) as {
    at: string;
    price: number;
  }[];
  let reductions = 0,
    reducedBy = 0;
  for (let i = 1; i < priced.length; i++)
    if (priced[i].price < priced[i - 1].price) {
      reductions++;
      reducedBy += priced[i - 1].price - priced[i].price;
    }
  const first = priced[0]?.price ?? null,
    last = priced.at(-1)?.price ?? null;
  return {
    original: first,
    current: last,
    reductions,
    reducedBy,
    totalChange: first !== null && last !== null ? last - first : null,
    totalChangePct:
      first && last !== null ? ((last - first) / first) * 100 : null,
  };
}
