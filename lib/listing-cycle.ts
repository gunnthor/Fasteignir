// One synchronization cycle: fetch every configured provider, reconcile the
// listing state, match newly observed listings against verified subscribers'
// areas, then deliver pending notifications.
//
// Idempotency: matches are recorded under a per-subscriber "seen" key for the
// property's canonical identity (SET NX), before the new snapshot is saved. If a
// run dies after matching, the next run re-detects the same listings and the NX
// keys stop duplicates. Each email carries an idempotency key derived from the
// subscriber and the exact listings it contains, so a retry after a crash
// between sending and recording cannot send a second copy.
import { createHash } from "node:crypto";
import { alertEmail, type AlertItem } from "./eignavakt-email";
import {
  K,
  MAX_DELIVERIES,
  MAX_MATCHES,
  SEEN_TTL,
  links,
  unsubscribeHeaders,
  type Ctx,
  type Delivery,
  type DeliveryState,
  type Match,
  type Subscriber,
} from "./eignavakt";
import type { Store } from "./eignavakt-store";
import { applySync, emptySnapshot, freshness, removalGrace } from "./listing-reconcile";
import { loadSnapshot, saveSnapshot } from "./listing-store";
import {
  isListed,
  type FetchResult,
  type Listing,
  type ListingProvider,
  type ListingSnapshot,
} from "./listing-types";
import type { Mailer } from "./mailer";
import { alertingAreas } from "./watch";

export const LOCK_TTL = 240;
export const MAX_EMAILS_PER_RUN = 100;
export const MAX_ATTEMPTS = 5;
// Daily digests go out on the first run after 07:00 (Iceland is UTC all year)
// at least 20 hours after the previous digest.
export const DIGEST_HOUR = 7;
export const DIGEST_GAP_HOURS = 20;

export type CycleReport = {
  at: string;
  skipped: string | null;
  providers: {
    id: string;
    accepted: boolean;
    baseline: boolean;
    error: string | null;
    listed: number;
    events: Record<string, number>;
  }[];
  matched: number;
  emailsSent: number;
  emailsFailed: number;
  monitoring: boolean;
};

const sha = (s: string) => createHash("sha256").update(s).digest("hex");

export async function runCycle(
  deps: {
    store: Store;
    providers: ListingProvider[];
    // A one-off import only touches its provider; normal full cycles still
    // remove data from providers whose display permission was withdrawn.
    isolated?: boolean;
    // Null when email delivery is not configured: listings still sync, but no
    // subscriber is matched or notified.
    alerts: (Ctx & { mailer: Mailer }) | null;
  },
  now = new Date(),
): Promise<CycleReport> {
  const at = now.toISOString(),
    { store, providers, alerts } = deps,
    report: CycleReport = {
      at,
      skipped: null,
      providers: [],
      matched: 0,
      emailsSent: 0,
      emailsFailed: 0,
      monitoring: Boolean(alerts),
    };
  if (!(await store.set(K.lock, at, { nx: true, ttl: LOCK_TTL })))
    return { ...report, skipped: "Önnur samstilling er í gangi." };
  try {
    let snapshot = (await loadSnapshot(store)) ?? emptySnapshot(at);
    // A provider removed from configuration takes its listings with it (in
    // production this always removes development fixtures).
    const ids = new Set(providers.map((p) => p.info.id));
    if (!deps.isolated) snapshot = {
      ...snapshot,
      providers: snapshot.providers.filter((p) => ids.has(p.provider)),
      listings: snapshot.listings.filter((l) => ids.has(l.provider)),
    };
    const fresh: Listing[] = [];
    const grace = removalGrace(process.env.LISTINGS_GRACE_HOURS, process.env.LISTINGS_GRACE_RUNS);
    for (const provider of providers) {
      let result: FetchResult;
      try {
        result = await provider.fetch();
      } catch {
        result = {ok:false, error:"Villa við lestur gagna.", fetchedAt:at};
      }
      const outcome = applySync(snapshot, provider.info, result, at, grace);
      snapshot = outcome.snapshot;
      const counts: Record<string, number> = {};
      for (const e of outcome.events)
        counts[e.kind] = (counts[e.kind] ?? 0) + 1;
      report.providers.push({
        id: provider.info.id,
        accepted: outcome.accepted,
        baseline: outcome.baseline,
        error: outcome.error,
        listed: snapshot.listings.filter(
          (l) => l.provider === provider.info.id && isListed(l),
        ).length,
        events: counts,
      });
      // Only an accepted, non-baseline sync yields alertable listings, and only
      // those the provider reports as active.
      if (outcome.accepted && !outcome.baseline) {
        const byKey = new Map(snapshot.listings.map((l) => [l.key, l]));
        for (const e of outcome.events)
          if (e.kind === "new") {
            const l = byKey.get(e.key);
            if (l?.status === "active") fresh.push(l);
          }
      }
    }
    if (alerts && fresh.length) report.matched = await match(alerts, fresh);
    await saveSnapshot(store, snapshot);
    if (alerts) {
      const sent = await deliver(alerts, snapshot, now);
      report.emailsSent = sent.sent;
      report.emailsFailed = sent.failed;
    }
    return report;
  } finally {
    await store.del(K.lock);
  }
}

async function activeSubscribers(store: Store) {
  const ids = await store.smembers(K.subs);
  return (await store.mget<Subscriber>(ids.map(K.sub))).filter(
    (s): s is Subscriber => s !== null,
  );
}

async function match(ctx: Ctx, fresh: Listing[]) {
  let matched = 0;
  for (const sub of await activeSubscribers(ctx.store)) {
    const added: Match[] = [];
    for (const l of fresh) {
      const areas = alertingAreas(l, sub.areas);
      if (!areas.length) continue;
      // One alert per property per subscriber, whichever provider or area.
      const first = await ctx.store.set(K.seen(sub.id, l.canonical), l.key, {
        nx: true,
        ttl: SEEN_TTL,
      });
      if (!first) continue;
      added.push({
        listingKey: l.key,
        canonical: l.canonical,
        areaIds: areas.map((a) => a.id),
        at: l.firstSeen,
        notifiedAt: null,
        deliveryId: null,
        attempts: 0,
        skipped: null,
      });
    }
    if (!added.length) continue;
    const existing = (await ctx.store.get<Match[]>(K.matches(sub.id))) ?? [];
    await ctx.store.set(
      K.matches(sub.id),
      [...added, ...existing].slice(0, MAX_MATCHES),
    );
    matched += added.length;
  }
  return matched;
}

async function deliver(ctx: Ctx, snapshot: ListingSnapshot, now: Date) {
  const at = now.toISOString(),
    byKey = new Map(snapshot.listings.map((l) => [l.key, l])),
    providerName = new Map(snapshot.providers.map((p) => [p.provider, p.name])),
    stale = new Set(
      snapshot.providers
        .filter((p) => freshness(p, at) !== "fresh")
        .map((p) => p.provider),
    );
  let sent = 0,
    failed = 0;
  for (const sub of await activeSubscribers(ctx.store)) {
    if (sent + failed >= MAX_EMAILS_PER_RUN) break;
    const matches = (await ctx.store.get<Match[]>(K.matches(sub.id))) ?? [];
    const pending = matches.filter((m) => !m.notifiedAt && !m.skipped);
    if (!pending.length) continue;
    const state = (await ctx.store.get<DeliveryState>(K.state(sub.id))) ?? {
      lastDigestAt: null,
    };
    const inflight = pending.filter((m) => m.deliveryId);
    if (
      !inflight.length &&
      sub.mode === "daily" &&
      (now.getUTCHours() < DIGEST_HOUR ||
        (state.lastDigestAt !== null &&
          now.getTime() - Date.parse(state.lastDigestAt) <
            DIGEST_GAP_HOURS * 3_600_000))
    )
      continue;
    const batches = new Map<string, Match[]>();
    // A batch whose send was interrupted is resent unchanged under its original
    // id, so the provider's idempotency check suppresses a second copy.
    for (const m of inflight)
      batches.set(m.deliveryId!, [...(batches.get(m.deliveryId!) ?? []), m]);
    const fresh: Match[] = [];
    for (const m of pending) {
      if (m.deliveryId) continue;
      const l = byKey.get(m.listingKey);
      if (l && stale.has(l.provider)) continue; // wait for fresh data
      const areas = sub.areas.filter(
        (a) => a.enabled && m.areaIds.includes(a.id),
      );
      if (!l || l.status !== "active") m.skipped = "Ekki lengur auglýst";
      else if (!areas.length) m.skipped = "Svæði óvirkt";
      else fresh.push(m);
    }
    if (fresh.length) {
      const id = sha(
        `${sub.id}:${fresh
          .map((m) => m.listingKey)
          .sort()
          .join(",")}`,
      ).slice(0, 24);
      for (const m of fresh) m.deliveryId = id;
      batches.set(id, fresh);
    }
    // Record batch ids before sending (see the idempotency note above).
    await ctx.store.set(K.matches(sub.id), matches);
    const log = (await ctx.store.get<Delivery[]>(K.deliveries(sub.id))) ?? [];
    for (const [deliveryId, batch] of batches) {
      const items: AlertItem[] = batch.flatMap((m) => {
        const l = byKey.get(m.listingKey);
        if (!l) return [];
        const areas = sub.areas.filter((a) => m.areaIds.includes(a.id));
        return [
          {
            listing: l,
            areas: areas.length ? areas : sub.areas.slice(0, 1),
            providerName: providerName.get(l.provider) ?? l.provider,
          },
        ];
      });
      if (!items.length) {
        for (const m of batch) m.skipped = "Ekki lengur auglýst";
        continue;
      }
      const l = links(ctx, sub),
        mail = alertEmail(
          items,
          { site: ctx.siteUrl, manage: l.manage, unsubscribe: l.unsubscribe },
          sub.mode === "daily",
        ),
        result = await ctx.mailer.send({
          to: sub.email,
          ...mail,
          headers: unsubscribeHeaders(l.oneClick),
          idempotencyKey: `alert-${deliveryId}`,
        });
      log.unshift({
        id: deliveryId,
        at,
        kind: sub.mode === "daily" ? "digest" : "alert",
        listingKeys: batch.map((m) => m.listingKey).sort(),
        status: result.ok ? "sent" : "failed",
        messageId: result.ok ? result.id : null,
        error: result.ok ? null : result.error,
      });
      for (const m of batch) {
        if (result.ok) m.notifiedAt = at;
        else {
          m.attempts++;
          if (!result.retryable || m.attempts >= MAX_ATTEMPTS)
            m.skipped = "Sending mistókst";
          // The batch keeps its id: a timed-out request may still have been
          // delivered, and only the same idempotency key prevents a duplicate.
        }
      }
      if (result.ok) sent++;
      else failed++;
      if (result.ok && sub.mode === "daily")
        await ctx.store.set(K.state(sub.id), { lastDigestAt: at });
    }
    // Only the cycle writes matches and deliveries, under the cycle lock.
    await ctx.store.set(K.deliveries(sub.id), log.slice(0, MAX_DELIVERIES));
    await ctx.store.set(K.matches(sub.id), matches);
  }
  return { sent, failed };
}
