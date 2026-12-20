// Reconciles one provider sync against the stored listing state. Pure: the
// caller supplies the clock, so retries and tests are deterministic.
//
// Rules (documented in docs/EIGNAVAKT.md):
// - A failed fetch, an empty feed where listings existed, a feed with more than
//   20% invalid records, or one that lost more than half its listings at once is
//   rejected as a whole. Rejected syncs change no listing and produce no events,
//   so an outage can never mark inventory as withdrawn or sold.
// - A listing missing from an accepted sync becomes "unavailable"; after
//   WITHDRAWN_AFTER_RUNS consecutive accepted syncs spanning WITHDRAWN_AFTER_HOURS
//   it becomes "withdrawn". Only the provider can report "sold".
// - The first accepted sync of a provider is a baseline: its listings are not
//   "new" for alerting purposes.
import { validateListing } from "./listing-validate";
import { recordClaims } from "./listing-renovations";
import type {
  FetchResult,
  Listing,
  ListingEvent,
  ListingSnapshot,
  ProviderInfo,
  ProviderListing,
  ProviderSyncStatus,
} from "./listing-types";

export const WITHDRAWN_AFTER_RUNS = 3;
export const WITHDRAWN_AFTER_HOURS = 48;
export const PRUNE_AFTER_DAYS = 30;
export const MAX_INVALID_SHARE = 0.2;
export const MASS_DROP_MIN = 20;
export const MASS_DROP_SHARE = 0.5;
export const PRICE_HISTORY = 12;

const HOUR = 3_600_000;

export function removalGrace(hours?: string, runs?: string) {
  const bounded = (v: string | undefined, min: number, max: number, fallback: number) =>
    v !== undefined && Number.isInteger(Number(v)) && Number(v) >= min && Number(v) <= max ? Number(v) : fallback;
  return {
    hours: bounded(hours, 1, 24 * 365, WITHDRAWN_AFTER_HOURS),
    runs: bounded(runs, 2, 1000, WITHDRAWN_AFTER_RUNS),
  };
}

function statusLog(old: Listing, status: Listing["status"], at: string) {
  // No retroactive reconstruction of pre-upgrade absences or relistings.
  const history = old.statusHistory ?? [{ at: old.lastSeen, status: old.status }];
  return status === old.status ? history : [...history, { at, status, previousSeen: old.lastSeen }];
}

// Lowercase, accents kept (Icelandic letters are significant), punctuation dropped.
const norm = (s: string | null) =>
  (s ?? "")
    .normalize("NFC")
    .toLocaleLowerCase("is")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

// The same property across providers. A fasteignanúmer identifies it exactly;
// otherwise a full address including the unit designation and postcode is used.
// Without a unit, two flats in one building would collide, so such listings stay
// provider-scoped and are never merged.
export function canonicalKey(provider: string, l: ProviderListing) {
  if (l.fastnum) return `fn:${l.fastnum}`;
  const { street, number, unit, postcode } = l.address;
  const designation = norm(unit).replace(/^(?:íbúð|íb)\s+/u, "");
  if (norm(number) && postcode && /^(?:\d{2} ?)?\d{4}$/u.test(designation))
    return `ad:${postcode}|${norm(street)} ${norm(number)}|${designation}`;
  return `p:${provider}:${l.providerId}`;
}

export function emptyStatus(info: ProviderInfo): ProviderSyncStatus {
  return {
    provider: info.id,
    name: info.name,
    attribution: info.attribution,
    fixture: info.fixture,
    lastAttempt: null,
    lastSuccess: null,
    lastError: null,
    failures: 0,
    active: 0,
    rejected: 0,
    expectedIntervalHours: info.expectedIntervalHours,
  };
}

export const emptySnapshot = (now: string): ListingSnapshot => ({
  version: 1,
  generatedAt: now,
  providers: [],
  listings: [],
});

const SAME_FIELDS = [
  "url",
  "type",
  "size",
  "rooms",
  "bedrooms",
  "built",
  "fastnum",
  "image",
  "publishedAt",
  "agency",
] as const;

function changed(a: Listing, b: ProviderListing) {
  return (
    SAME_FIELDS.some((f) => a[f] !== b[f]) ||
    JSON.stringify(a.address) !== JSON.stringify(b.address) ||
    JSON.stringify(a.location) !== JSON.stringify(b.location) ||
    JSON.stringify(a.openHouse) !== JSON.stringify(b.openHouse)
  );
}

export type SyncOutcome = {
  snapshot: ListingSnapshot;
  events: ListingEvent[];
  accepted: boolean;
  // True for the first accepted sync of a provider: nothing is "new" yet.
  baseline: boolean;
  error: string | null;
};

export function applySync(
  previous: ListingSnapshot,
  info: ProviderInfo,
  result: FetchResult,
  attemptedAt: string,
  grace = removalGrace(),
): SyncOutcome {
  const now = result.ok && result.observedAt ? result.observedAt : attemptedAt;
  const status: ProviderSyncStatus = {
    ...(previous.providers.find((p) => p.provider === info.id) ??
      emptyStatus(info)),
    name: info.name,
    attribution: info.attribution,
    fixture: info.fixture,
    expectedIntervalHours: info.expectedIntervalHours,
    lastAttempt: attemptedAt,
  };
  const others = previous.listings.filter((l) => l.provider !== info.id),
    mine = previous.listings.filter((l) => l.provider === info.id),
    previouslyListed = mine.filter(
      (l) => l.status !== "withdrawn" && l.status !== "sold",
    ).length;

  const reject = (error: string): SyncOutcome => ({
    snapshot: {
      ...previous,
      generatedAt: attemptedAt,
      providers: upsert(previous.providers, {
        ...status,
        lastError: error,
        failures: status.failures + 1,
      }),
    },
    events: [],
    accepted: false,
    baseline: false,
    error,
  });

  if (!result.ok) return reject(`Sækja mistókst: ${result.error}`);
  if (result.complete === false) return reject("Gögn eru ófullkomin. Fyrri staða er óbreytt.");
  if (!Number.isFinite(Date.parse(now)) || now > attemptedAt || (status.lastSuccess && now < status.lastSuccess))
    return reject("Dagsetning gagnanna er utan leyfilegs bils.");
  if (result.observedAt && status.lastSuccess === now) {
    return { snapshot: previous, accepted: true, baseline: false, events: [], error: null };
  }

  // Re-validate whatever the adapter returned; drop duplicate ids.
  const seen = new Set<string>(),
    incoming: ProviderListing[] = [];
  let rejected = result.rejected;
  for (const raw of result.listings) {
    const v = validateListing(raw);
    if (!v.ok || seen.has(v.listing.providerId)) {
      rejected++;
      continue;
    }
    seen.add(v.listing.providerId);
    incoming.push(v.listing);
  }
  const total = incoming.length + rejected;
  if (incoming.length === 0 && previouslyListed > 0)
    return reject(
      "Veitan skilaði engum gildum eignum; fyrri staða er óbreytt.",
    );
  if (total >= 10 && rejected / total > MAX_INVALID_SHARE)
    return reject(
      `${rejected} af ${total} færslum voru ógildar; samstillingu hafnað.`,
    );
  if (
    previouslyListed >= MASS_DROP_MIN &&
    incoming.length < previouslyListed * MASS_DROP_SHARE
  )
    return reject(
      `Fjöldi eigna féll úr ${previouslyListed} í ${incoming.length}; samstillingu hafnað þar til það skýrist.`,
    );

  const baseline = status.lastSuccess === null,
    byId = new Map(mine.map((l) => [l.providerId, l])),
    events: ListingEvent[] = [],
    next: Listing[] = [],
    event = (kind: ListingEvent["kind"], key: string) =>
      events.push({ kind, key, at: now });

  if (rejected && mine.some((l) => !seen.has(l.providerId) && !["withdrawn", "sold"].includes(l.status)))
    return reject("Auglýsingar vantar samhliða ógildum færslum. Fyrri staða er óbreytt.");

  const retain = info.retainHistory !== false;
  const keep = <T>(history: T[]) => retain ? history : history.slice(-PRICE_HISTORY);

  for (const p of incoming) {
    const key = `${info.id}:${p.providerId}`,
      old = byId.get(p.providerId);
    if (old?.fastnum && p.fastnum && old.fastnum !== p.fastnum)
      return reject("Fastanúmer auglýsingar breyttist. Skoða þarf tengingu.");
    const renovations = retain ? recordClaims(old?.renovations, result.claims?.get(p.providerId), now) : [];
    const contractId = result.contracts?.get(p.providerId);
    byId.delete(p.providerId);
    const verified = p.status === "active" || p.status === "reserved";
    if (!old) {
      next.push({
        ...p,
        key,
        canonical: canonicalKey(info.id, p),
        provider: info.id,
        firstSeen: now,
        lastSeen: now,
        lastVerified: verified ? now : null,
        missingRuns: 0,
        priceHistory: p.price === null ? [] : [{ at: now, price: p.price }],
        statusHistory: [{at: now, status: p.status}],
        renovations,
        contractId,
        fixture: info.fixture,
      });
      if (!baseline) event("new", key);
      continue;
    }
    const wasGone = old.status === "unavailable" || old.status === "withdrawn" ||
      (old.status === "sold" && p.status !== "sold");
    const priceHistory =
      p.price !== null && p.price !== old.priceHistory.at(-1)?.price
        ? keep([...old.priceHistory, { at: now, price: p.price }])
        : old.priceHistory;
    if (wasGone) event("reappeared", key);
    else if (old.status !== p.status || old.providerStatus !== p.providerStatus)
      event("status", key);
    if (p.price !== old.price && old.price !== null && p.price !== null)
      event("price", key);
    else if (changed(old, p) || renovations.length !== (old.renovations?.length ?? 0)) event("updated", key);
    next.push({
      ...p,
      key,
      canonical: canonicalKey(info.id, p),
      provider: info.id,
      firstSeen: old.firstSeen,
      lastSeen: now,
      lastVerified: verified ? now : old.lastVerified,
      missingRuns: 0,
      priceHistory,
      statusHistory: keep(statusLog(old, p.status, now)),
      renovations,
      contractId,
      fixture: info.fixture,
    });
  }

  // Listings absent from this accepted sync.
  const pruneBefore = Date.parse(now) - PRUNE_AFTER_DAYS * 24 * HOUR;
  for (const old of byId.values()) {
    if (old.status === "sold" || old.status === "withdrawn") {
      if (retain || Date.parse(old.lastSeen) >= pruneBefore)
        next.push(old);
      continue;
    }
    const missingRuns = old.missingRuns + 1,
      goneLong =
        missingRuns >= grace.runs &&
        Date.parse(now) - Date.parse(old.lastSeen) >=
          grace.hours * HOUR;
    const status = goneLong ? "withdrawn" : "unavailable";
    if (status !== old.status) event(status, old.key);
    next.push({ ...old, status, missingRuns, statusHistory: keep(statusLog(old, status, now)) });
  }

  next.sort((a, b) => a.key.localeCompare(b.key));
  return {
    snapshot: {
      version: 1,
      generatedAt: attemptedAt,
      providers: upsert(previous.providers, {
        ...status,
        lastSuccess: now,
        lastError: null,
        failures: 0,
        active: incoming.filter((l) => l.status !== "sold").length,
        rejected,
      }),
      listings: [...others, ...next],
    },
    events,
    accepted: true,
    baseline,
    error: null,
  };
}

function upsert(list: ProviderSyncStatus[], s: ProviderSyncStatus) {
  return [...list.filter((p) => p.provider !== s.provider), s].sort((a, b) =>
    a.provider.localeCompare(b.provider),
  );
}

// A provider's data is stale when it has not synced successfully for twice its
// expected interval (at least 6 hours). Stale data is flagged in the interface
// and never produces alerts.
export function staleAfterHours(
  s: Pick<ProviderSyncStatus, "expectedIntervalHours">,
) {
  return Math.max(6, s.expectedIntervalHours * 2);
}
export function freshness(
  s: ProviderSyncStatus,
  now: string,
): "fresh" | "stale" | "never" {
  if (!s.lastSuccess) return "never";
  return Date.parse(now) - Date.parse(s.lastSuccess) > staleAfterHours(s) * HOUR
    ? "stale"
    : "fresh";
}
