// Listing collection into the database (every 3 hours). Each configured
// provider (lib/listing-providers.ts) is an isolated source: its own batch,
// transaction and failure. A failed, incomplete or collapsing result never
// marks anything removed and never advances the watermark.
import { createHash } from "node:crypto";
import type pg from "pg";
import { configuredProviders } from "../../listing-providers";
import type {
  FetchResult,
  ListingProvider,
  ProviderListing,
} from "../../listing-types";
import { insertUnnest } from "../bulk";
import type { Job, JobContext } from "../runner";
import { postcodeScope, type PostcodeScope } from "../scope";
import { matchListings } from "./match";
import { planSync, type StoredListing } from "./plan";

export const sourceFor = (provider: ListingProvider) =>
  `listings_${provider.info.id.replace(/[^a-z0-9_]/gu, "_")}`;

async function grace(db: pg.Pool) {
  const r = await db.query<{ key: string; value: number }>(
    "SELECT key, value::text::numeric AS value FROM ops.system_settings WHERE key IN ('listings.removal_grace_hours', 'listings.removal_grace_runs')",
  );
  const get = (k: string, d: number) =>
    Number(r.rows.find((x) => x.key === k)?.value ?? d);
  return {
    hours: get("listings.removal_grace_hours", 48),
    runs: get("listings.removal_grace_runs", 3),
  };
}

export type SyncOutcome = {
  source: string;
  status: "loaded" | "failed" | "skipped";
  error?: string;
  counts?: Record<string, number>;
};

export async function syncProvider(
  ctx: JobContext,
  provider: ListingProvider,
  result: FetchResult,
  opts: {
    minShareOfActive?: number;
    allowMassRemoval?: boolean;
    scope?: PostcodeScope;
  } = {},
): Promise<SyncOutcome> {
  const source = sourceFor(provider);
  const db = ctx.db;
  const src = await db.query<{
    enabled: boolean;
    config: { retain_history?: boolean };
  }>("SELECT enabled, config FROM ops.data_sources WHERE source_code = $1", [
    source,
  ]);
  if (!src.rowCount)
    return {
      source,
      status: "skipped",
      error: "Gagnalind ekki skráð í ops.data_sources",
    };
  if (!src.rows[0].enabled)
    return { source, status: "skipped", error: "Gagnalind óvirk" };
  if (!result.ok)
    return {
      source,
      status: "failed",
      error: `Sækja mistókst: ${result.error}`,
    };
  if (result.complete === false)
    return { source, status: "failed", error: "Gögn ófullkomin; engu breytt" };
  const observedAt = result.observedAt ?? result.fetchedAt;
  // Only listings in the postcode scope (lib/etl/scope.ts) are tracked. Stored
  // listings outside it are left as they are, not marked as gone.
  const scope = opts.scope ?? postcodeScope();
  const incoming: ProviderListing[] = result.listings.filter((l) =>
    scope.has(l.address.postcode),
  );
  const outOfScope = result.listings.length - incoming.length;
  const stored = await db.query<StoredListing & { postcode: string | null }>(
    `SELECT listing_id AS "listingId", provider_listing_id AS "providerListingId", status, payload_hash AS "payloadHash",
       current_price AS "currentPrice", last_seen_at AS "lastSeenAt", missing_runs AS "missingRuns", postcode
     FROM core.listings WHERE source_code = $1`,
    [source],
  );
  // A stored listing whose postcode was outside but now comes back inside
  // the scope is kept, so it is updated rather than inserted twice.
  const incomingIds = new Set(incoming.map((l) => l.providerId));
  // Still "active" outside the scope: no longer followed, so the status says
  // so (migration 0012) instead of claiming the advertisement is live.
  const leaving = stored.rows.filter(
    (s) =>
      !scope.has(s.postcode) &&
      !incomingIds.has(s.providerListingId) &&
      ["active", "reserved", "unavailable"].includes(s.status),
  );
  stored.rows = stored.rows.filter(
    (s) => scope.has(s.postcode) || incomingIds.has(s.providerListingId),
  );
  const active = stored.rows.filter((s) =>
    ["active", "reserved", "unavailable"].includes(s.status),
  ).length;
  const minShare = opts.minShareOfActive ?? 0.5;
  if (
    active > 20 &&
    incoming.length < active * minShare &&
    !opts.allowMassRemoval
  )
    return {
      source,
      status: "failed",
      error: `Aðeins ${incoming.length} auglýsingar en ${active} virkar; engu breytt`,
    };
  if (result.rejected > Math.max(10, result.listings.length * 0.2))
    return {
      source,
      status: "failed",
      error: `${result.rejected} ógildar færslur; engu breytt`,
    };

  const plan = planSync(stored.rows, incoming, observedAt, await grace(db));
  const digest = createHash("sha256")
    .update(`${source}|${observedAt}|${incoming.length}`)
    .digest("hex");
  const batch = await db.query<{ batch_id: number }>(
    `INSERT INTO ops.import_batches (source_code, run_id, source_url, retrieved_at, content_sha256, row_count, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'loading') RETURNING batch_id`,
    [
      source,
      ctx.runId,
      provider.info.homepage,
      observedAt,
      digest,
      incoming.length,
    ],
  );
  const batchId = batch.rows[0].batch_id;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    const fixture = provider.info.fixture;
    const toInsert = plan.inserts.map((i) => {
      const p = i.payload;
      return [
        source,
        i.providerListingId,
        fixture,
        p.url,
        i.status,
        p.providerStatus,
        observedAt,
        observedAt,
        batchId,
        p.publishedAt,
        p.price,
        p.price,
        [p.street, p.number].filter(Boolean).join(" ") +
          (p.postcode ? `, ${p.postcode}` : "") +
          (p.municipality ? ` ${p.municipality}` : ""),
        p.street,
        p.number,
        p.unit,
        p.postcode,
        p.municipality,
        p.type,
        p.size,
        p.rooms,
        p.bedrooms,
        p.built,
        p.agency,
        p.lon !== null && p.lat !== null
          ? `SRID=4326;POINT(${p.lon} ${p.lat})`
          : null,
        p.precision,
        p.fastnum,
        `src:${source}:${i.providerListingId}`,
        i.hash,
      ];
    });
    await insertUnnest(
      client,
      "core.listings",
      [
        { name: "source_code", type: "text" },
        { name: "provider_listing_id", type: "text" },
        { name: "fixture", type: "boolean" },
        { name: "url", type: "text" },
        { name: "status", type: "text" },
        { name: "provider_status", type: "text" },
        { name: "first_seen_at", type: "timestamptz" },
        { name: "last_seen_at", type: "timestamptz" },
        { name: "last_seen_batch_id", type: "bigint" },
        { name: "published_at", type: "timestamptz" },
        { name: "original_price", type: "bigint" },
        { name: "current_price", type: "bigint" },
        { name: "address_text", type: "text" },
        { name: "street", type: "text" },
        { name: "house_number", type: "text" },
        { name: "unit_designation", type: "text" },
        { name: "postcode", type: "text" },
        { name: "municipality", type: "text" },
        { name: "property_type", type: "text" },
        { name: "area_m2", type: "numeric" },
        { name: "rooms", type: "numeric" },
        { name: "bedrooms", type: "numeric" },
        { name: "built_year", type: "integer" },
        { name: "agency", type: "text" },
        { name: "geom", type: "text", cast: "geometry" },
        { name: "location_precision", type: "text" },
        { name: "source_fastnum", type: "text" },
        { name: "property_key", type: "text" },
        { name: "payload_hash", type: "text" },
      ],
      toInsert,
    );
    const ids = new Map<string, number>();
    if (plan.inserts.length) {
      const r = await client.query<{
        listing_id: number;
        provider_listing_id: string;
      }>(
        "SELECT listing_id, provider_listing_id FROM core.listings WHERE source_code = $1 AND provider_listing_id = ANY($2::text[])",
        [source, plan.inserts.map((i) => i.providerListingId)],
      );
      for (const x of r.rows) ids.set(x.provider_listing_id, x.listing_id);
    }

    // Raw observations: new listings and changed structured fields only.
    const observations: unknown[][] = [];
    for (const i of plan.inserts)
      observations.push([
        source,
        i.providerListingId,
        batchId,
        observedAt,
        i.hash,
        JSON.stringify(i.payload),
      ]);
    for (const u of plan.updates)
      if (u.payload)
        observations.push([
          source,
          u.providerListingId,
          batchId,
          observedAt,
          u.hash,
          JSON.stringify(u.payload),
        ]);
    await insertUnnest(
      client,
      "raw.listing_observations",
      [
        { name: "source_code", type: "text" },
        { name: "provider_listing_id", type: "text" },
        { name: "batch_id", type: "bigint" },
        { name: "observed_at", type: "timestamptz" },
        { name: "payload_hash", type: "text" },
        { name: "payload", type: "jsonb" },
      ],
      observations,
    );

    const events: unknown[][] = [];
    const prices: unknown[][] = [];
    for (const i of plan.inserts) {
      const id = ids.get(i.providerListingId)!;
      for (const e of i.events)
        events.push([id, observedAt, batchId, e, i.status, null]);
      prices.push([id, observedAt, batchId, i.payload.price, null]);
    }
    for (const u of plan.updates) {
      const p = u.payload;
      await client.query(
        `UPDATE core.listings SET status = $2, last_seen_at = $3, last_seen_batch_id = $4, missing_runs = 0,
           removed_at = CASE WHEN $5 THEN NULL ELSE removed_at END,
           relisted_count = relisted_count + CASE WHEN $5 THEN 1 ELSE 0 END,
           current_price = CASE WHEN $6 THEN $7::bigint ELSE current_price END,
           price_changed_at = CASE WHEN $6 THEN $3 ELSE price_changed_at END,
           payload_hash = $8, updated_at = now(),
           url = coalesce($9, url), provider_status = $10, published_at = coalesce($11, published_at),
           street = coalesce($12, street), house_number = coalesce($13, house_number), unit_designation = coalesce($14, unit_designation),
           postcode = coalesce($15, postcode), property_type = coalesce($16, property_type), area_m2 = coalesce($17, area_m2),
           rooms = coalesce($18, rooms), bedrooms = coalesce($19, bedrooms), built_year = coalesce($20, built_year),
           agency = coalesce($21, agency), source_fastnum = coalesce($22, source_fastnum),
           matched_at = CASE WHEN $23 THEN NULL ELSE matched_at END
         WHERE listing_id = $1`,
        [
          u.listingId,
          u.status,
          observedAt,
          batchId,
          u.relisted,
          u.priceChanged,
          p?.price ?? null,
          u.hash,
          p?.url ?? null,
          p?.providerStatus ?? null,
          p?.publishedAt ?? null,
          p?.street ?? null,
          p?.number ?? null,
          p?.unit ?? null,
          p?.postcode ?? null,
          p?.type ?? null,
          p?.size ?? null,
          p?.rooms ?? null,
          p?.bedrooms ?? null,
          p?.built ?? null,
          p?.agency ?? null,
          p?.fastnum ?? null,
          Boolean(p && (p.street || p.number || p.unit || p.fastnum)),
        ],
      );
      for (const e of u.events)
        events.push([
          u.listingId,
          observedAt,
          batchId,
          e.event,
          u.status,
          e.detail ? JSON.stringify(e.detail) : null,
        ]);
      if (u.priceChanged) {
        const prev =
          u.events.find((e) => e.detail && "from" in e.detail)?.detail?.from ??
          null;
        prices.push([u.listingId, observedAt, batchId, p?.price ?? null, prev]);
      }
    }
    if (plan.seen.length)
      await client.query(
        `UPDATE core.listings SET last_seen_at = $2, last_seen_batch_id = $3, missing_runs = 0 WHERE listing_id = ANY($1::bigint[])`,
        [plan.seen, observedAt, batchId],
      );
    for (const m of plan.missing) {
      await client.query(
        `UPDATE core.listings SET status = $2, missing_runs = $3,
           removed_at = CASE WHEN $2 = 'removed' THEN $4::timestamptz ELSE removed_at END, updated_at = now()
         WHERE listing_id = $1`,
        [m.listingId, m.status, m.missingRuns, observedAt],
      );
      if (m.event)
        events.push([
          m.listingId,
          observedAt,
          batchId,
          m.event,
          m.status,
          JSON.stringify({ missingRuns: m.missingRuns }),
        ]);
    }
    if (leaving.length) {
      await client.query(
        `UPDATE core.listings SET status = 'out_of_scope', updated_at = now()
         WHERE listing_id = ANY($1::bigint[])`,
        [leaving.map((l) => l.listingId)],
      );
      for (const l of leaving)
        events.push([
          l.listingId,
          observedAt,
          batchId,
          "out_of_scope",
          "out_of_scope",
          JSON.stringify({ previousStatus: l.status, postcode: l.postcode }),
        ]);
    }
    await insertUnnest(
      client,
      "core.listing_status_history",
      [
        { name: "listing_id", type: "bigint" },
        { name: "at", type: "timestamptz" },
        { name: "batch_id", type: "bigint" },
        { name: "event", type: "text" },
        { name: "status", type: "text" },
        { name: "detail", type: "jsonb" },
      ],
      events,
    );
    await insertUnnest(
      client,
      "core.listing_price_history",
      [
        { name: "listing_id", type: "bigint" },
        { name: "observed_at", type: "timestamptz" },
        { name: "batch_id", type: "bigint" },
        { name: "price", type: "bigint" },
        { name: "previous_price", type: "bigint" },
      ],
      prices,
    );

    // Cover photos (hotlinked URLs, D31): kept apart from the payload hash so
    // a new photo is not a change of the property's facts.
    const covers = incoming.filter((p) => p.image);
    if (covers.length)
      await client.query(
        `UPDATE core.listings l SET image_url = v.image
         FROM unnest($2::text[], $3::text[]) v(id, image)
         WHERE l.source_code = $1 AND l.provider_listing_id = v.id AND l.image_url IS DISTINCT FROM v.image`,
        [source, covers.map((p) => p.providerId), covers.map((p) => p.image)],
      );

    // Renovation claims supplied with the result (sources that permit text use).
    let claims = 0;
    if (result.claims)
      for (const [providerId, list] of result.claims) {
        const id =
          ids.get(providerId) ??
          stored.rows.find((s) => s.providerListingId === providerId)
            ?.listingId;
        if (!id) continue;
        for (const c of list) {
          const r = await client.query(
            `INSERT INTO core.renovation_events (source_kind, source_ref, listing_id, component, action, scope, stage, extent,
               year_from, year_to, estimated, confidence, evidence, published_at)
             VALUES ('listing', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
             ON CONFLICT DO NOTHING`,
            [
              `${source}:${providerId}`,
              id,
              c.component,
              c.action,
              c.scope,
              c.stage,
              c.extent,
              c.from,
              c.to,
              c.estimated,
              c.confidence,
              (c as { evidence?: string }).evidence?.slice(0, 200) ?? null,
              incoming.find((p) => p.providerId === providerId)?.publishedAt ??
                null,
            ],
          );
          claims += r.rowCount ?? 0;
        }
      }

    const matching = await matchListings(client);
    await client.query(
      "INSERT INTO ops.source_watermarks (source_code, watermark_key, value, run_id) VALUES ($1, 'last_observed_at', $2, $3) ON CONFLICT (source_code, watermark_key) DO UPDATE SET value = excluded.value, run_id = excluded.run_id, updated_at = now()",
      [source, observedAt, ctx.runId],
    );
    await client.query(
      "UPDATE ops.import_batches SET status = 'loaded', completed_at = now() WHERE batch_id = $1",
      [batchId],
    );
    if (ctx.dryRun) {
      await client.query("ROLLBACK");
      await db.query(
        "UPDATE ops.import_batches SET status = 'failed', completed_at = now() WHERE batch_id = $1",
        [batchId],
      );
    } else await client.query("COMMIT");
    return {
      source,
      status: "loaded",
      counts: {
        ...plan.counts,
        claims,
        ...matching,
        rejected: result.rejected,
        outOfScope,
        outOfScopeEnded: leaving.length,
      },
    };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    await db
      .query(
        "UPDATE ops.import_batches SET status = 'failed', completed_at = now() WHERE batch_id = $1",
        [batchId],
      )
      .catch(() => {});
    return { source, status: "failed", error: (e as Error).message };
  } finally {
    client.release();
  }
}

export const listingsJob: Job = {
  name: "listings_sync",
  description:
    "Auglýsingar til sölu: sækir frá virkum heimildum, skráir nýjar, verðbreytingar, tekið úr sölu og aftur á sölu; tengir við eignir.",
  frequency: "every_3h",
  runOrder: 10,
  async run(ctx) {
    const providers = configuredProviders();
    if (!providers.length)
      return { status: "skipped", message: "Engin auglýsingaveita virk" };
    const outcomes: SyncOutcome[] = [];
    for (const p of providers) {
      ctx.throwIfAborted();
      let result: FetchResult;
      try {
        result = await p.fetch();
      } catch (e) {
        result = {
          ok: false,
          error: (e as Error).message,
          fetchedAt: new Date().toISOString(),
        };
      }
      const outcome = await syncProvider(ctx, p, result, {
        allowMassRemoval: ctx.params.allowMassRemoval === true,
      });
      outcomes.push(outcome);
      await ctx.log(
        outcome.status === "failed" ? "error" : "info",
        `${outcome.source}: ${outcome.status}`,
        { ...outcome.counts, error: outcome.error },
      );
      if (outcome.counts) {
        ctx.counts.extracted +=
          (outcome.counts.new ?? 0) +
          (outcome.counts.changed ?? 0) +
          (outcome.counts.unchanged ?? 0);
        ctx.counts.inserted += outcome.counts.new ?? 0;
        ctx.counts.updated += outcome.counts.changed ?? 0;
        ctx.counts.unchanged += outcome.counts.unchanged ?? 0;
        ctx.counts.removed += outcome.counts.removed ?? 0;
        ctx.counts.unmatched +=
          (outcome.counts.unmatched ?? 0) + (outcome.counts.review ?? 0);
        ctx.counts.rejected += outcome.counts.rejected ?? 0;
      }
    }
    ctx.summary.sources = outcomes;
    const failed = outcomes.filter((o) => o.status === "failed");
    if (failed.length === outcomes.length)
      throw Error(failed.map((f) => `${f.source}: ${f.error}`).join("; "));
    if (failed.length)
      await ctx.log("warn", "Sumar heimildir brugðust", {
        failed: failed.map((f) => f.source),
      });
  },
};

// A listing is "sold_confirmed" only when its matched unit has exactly one
// registered single-unit sale dated from 30 days before we first saw the
// advertisement to 90 days after it was last seen. A later sale of the same
// flat is never attached to an old advertisement.
export async function confirmSales(client: pg.ClientBase) {
  const r = await client.query<{
    listing_id: number;
    faerslunumer: string;
    price_isk: number | null;
    contract_date: string;
  }>(
    `WITH candidates AS (
       SELECT l.listing_id, t.faerslunumer, t.price_isk, t.contract_date,
         count(*) OVER (PARTITION BY l.listing_id) AS n
       FROM core.listings l
       JOIN core.transaction_properties p ON p.fastnum = l.fastnum
       JOIN core.transactions t ON t.faerslunumer = p.faerslunumer
       WHERE l.fastnum IS NOT NULL AND NOT l.fixture AND l.status IN ('active', 'reserved', 'unavailable', 'removed', 'sold_reported')
         AND l.match_status IN ('auto_accepted', 'accepted') AND t.removed_batch_id IS NULL AND t.property_count = 1
         AND t.contract_date BETWEEN (l.first_seen_at AT TIME ZONE 'UTC')::date - 30
                                 AND (coalesce(l.removed_at, l.last_seen_at) AT TIME ZONE 'UTC')::date + 90
     )
     UPDATE core.listings l SET status = 'sold_confirmed', sold_faerslunumer = c.faerslunumer, sold_price = c.price_isk,
       sold_date = c.contract_date, updated_at = now()
     FROM candidates c WHERE c.listing_id = l.listing_id AND c.n = 1
     RETURNING l.listing_id, c.faerslunumer, c.price_isk, c.contract_date::text`,
  );
  for (const x of r.rows)
    await client.query(
      `INSERT INTO core.listing_status_history (listing_id, at, event, status, detail) VALUES ($1, now(), 'sold_confirmed', 'sold_confirmed', $2)`,
      [
        x.listing_id,
        JSON.stringify({
          faerslunumer: x.faerslunumer,
          price: x.price_isk,
          date: x.contract_date,
        }),
      ],
    );
  return r.rowCount ?? 0;
}

export const confirmSalesJob: Job = {
  name: "listings_confirm_sales",
  description:
    "Staðfestir sölu auglýstra eigna út frá þinglýstum kaupsamningum í kaupskrá (eftir daglegan innlestur).",
  frequency: "daily",
  runOrder: 40,
  async run(ctx) {
    const client = await ctx.db.connect();
    try {
      await client.query("BEGIN");
      ctx.counts.updated = await confirmSales(client);
      if (ctx.dryRun) await client.query("ROLLBACK");
      else await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  },
};

export const listingsMatchJob: Job = {
  name: "listings_rematch",
  description:
    "Endurtengir allar auglýsingar sem ekki hafa verið yfirfarnar handvirkt við staðföng og eignir.",
  frequency: "weekly",
  runOrder: 50,
  async run(ctx) {
    const client = await ctx.db.connect();
    try {
      await client.query("BEGIN");
      const r = await matchListings(client, { all: true });
      if (ctx.dryRun) await client.query("ROLLBACK");
      else await client.query("COMMIT");
      ctx.summary.matching = r;
      ctx.counts.updated = r.matched;
      ctx.counts.unmatched = r.unmatched + r.review;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  },
};
