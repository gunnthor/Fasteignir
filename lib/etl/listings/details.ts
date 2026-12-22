// Advertisement pages (D31): photos, description and the facts on each
// fasteignir.visir.is advertisement page, for advertisements that
// listings_sync keeps. New advertisements are read first, then ones whose
// price changed since their page was read, then pages older than 30 days.
// One request at a time with a pause, within a time and page budget per run,
// so a backlog is worked off over several runs.
//
// What a page adds: the fastanúmer (exact match to the register), the
// advertised construction year and agency, the photos and description shown
// to signed-in users, features (Bílskúr, Lyfta …) from the page and from the
// description (lib/listing-features.ts, 0019) and renovation claims
// extracted from the description (lib/listing-renovations.ts).
import type pg from "pg";
import {
  detailsHash,
  parseVisirDetail,
  visirPropertyUrl,
  type ListingDetails,
} from "../../listing-details";
import { DESCRIBED_VERSION, describedFeatures } from "../../listing-features";
import { USER_AGENT, visirProvider } from "../../listing-providers";
import { extractRenovations } from "../../listing-renovations";
import type { Job, JobContext } from "../runner";
import { matchListings } from "./match";

export const DETAILS_SOURCE = "listings_visir";
const PAUSE_MS = 1500;
const TIMEOUT_MS = 20_000;
const MAX_BYTES = 3 * 1024 * 1024;
const DEFAULT_PAGES = 1200;
const DEFAULT_MINUTES = 40;
const REFRESH_DAYS = 30;
// Consecutive failures that end a run: the site is down or refusing us.
const STOP_AFTER_FAILURES = 10;

export type PageResult = { status: number; html: string | null };
export type PageFetcher = (providerId: string) => Promise<PageResult>;

export const fetchVisirPage: PageFetcher = async (providerId) => {
  const response = await fetch(visirPropertyUrl(providerId), {
    headers: { "User-Agent": USER_AGENT, Accept: "text/html" },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    cache: "no-store",
    redirect: "follow",
  });
  if (!response.ok) return { status: response.status, html: null };
  // A removed advertisement redirects to the site's 404 page with 200.
  if (/\/404(\.html)?$/.test(new URL(response.url).pathname))
    return { status: 404, html: null };
  const html = await response.text();
  if (html.length > MAX_BYTES) throw Error("síða of stór");
  return { status: response.status, html };
};

export type Target = {
  listing_id: number;
  provider_listing_id: string;
  current_price: number | null;
  is_new: boolean;
};

// Advertisements still followed whose page is missing, failed (retried with
// backoff: 3, 6, 12, 24, 48 h), changed price since it was read, or is old.
export async function detailTargets(
  db: pg.Pool | pg.ClientBase,
  limit: number,
  source = DETAILS_SOURCE,
) {
  const r = await db.query<Target>(
    `SELECT l.listing_id, l.provider_listing_id, l.current_price, d.listing_id IS NULL AS is_new
     FROM core.listings l
     LEFT JOIN core.listing_details d USING (listing_id)
     WHERE l.source_code = $1 AND NOT l.fixture AND l.status IN ('active', 'reserved', 'unavailable')
       AND (d.listing_id IS NULL
         OR (d.fetch_status = 'failed'
             AND d.fetched_at < now() - make_interval(hours => 3 * power(2, least(d.failures - 1, 4))::int))
         OR (d.fetch_status = 'ok' AND (d.price_at_fetch IS DISTINCT FROM l.current_price
             OR d.fetched_at < now() - make_interval(days => $3))))
     ORDER BY (d.listing_id IS NULL) DESC, (d.fetch_status = 'ok') DESC, l.first_seen_at DESC, l.listing_id DESC
     LIMIT $2`,
    [source, limit, REFRESH_DAYS],
  );
  return r.rows;
}

export async function storeDetails(
  client: pg.ClientBase,
  t: Target,
  d: ListingDetails,
  status: number,
  source = DETAILS_SOURCE,
) {
  const hash = detailsHash(d);
  const prev = await client.query<{ content_hash: string | null }>(
    "SELECT content_hash FROM core.listing_details WHERE listing_id = $1",
    [t.listing_id],
  );
  const changed = prev.rows[0]?.content_hash !== hash;
  await client.query(
    `INSERT INTO core.listing_details (listing_id, fetched_at, fetch_status, http_status, failures, error, price_at_fetch,
       content_hash, description, images, thumbnails, features, source_fastnum, built_year, bathrooms, fasteignamat,
       brunabotamat, encumbrances, listed_on, agency, described_features, described_version, updated_at)
     VALUES ($1, now(), 'ok', $2, 0, NULL, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, now())
     ON CONFLICT (listing_id) DO UPDATE SET fetched_at = now(), fetch_status = 'ok', http_status = excluded.http_status,
       failures = 0, error = NULL, price_at_fetch = excluded.price_at_fetch, content_hash = excluded.content_hash,
       description = excluded.description, images = excluded.images, thumbnails = excluded.thumbnails,
       features = excluded.features, source_fastnum = excluded.source_fastnum, built_year = excluded.built_year,
       bathrooms = excluded.bathrooms, fasteignamat = excluded.fasteignamat, brunabotamat = excluded.brunabotamat,
       encumbrances = excluded.encumbrances, listed_on = excluded.listed_on, agency = excluded.agency,
       described_features = excluded.described_features, described_version = excluded.described_version,
       updated_at = CASE WHEN core.listing_details.content_hash IS DISTINCT FROM excluded.content_hash THEN now()
                         ELSE core.listing_details.updated_at END`,
    [
      t.listing_id,
      status,
      t.current_price,
      hash,
      d.description,
      d.images,
      d.thumbnails,
      d.features,
      d.fastnum,
      d.builtYear,
      d.bathrooms,
      d.fasteignamat,
      d.brunabotamat,
      d.encumbrances,
      d.listedOn,
      d.agency,
      describedFeatures(d.description),
      DESCRIBED_VERSION,
    ],
  );
  // The stated fastanúmer re-runs matching unless an administrator decided.
  const l = await client.query<{ rematch: boolean }>(
    `UPDATE core.listings SET source_fastnum = coalesce($2, source_fastnum), built_year = coalesce($3, built_year),
       agency = coalesce($4, agency),
       matched_at = CASE WHEN $2::text IS NOT NULL AND source_fastnum IS DISTINCT FROM $2
                          AND coalesce(match_status, '') NOT IN ('accepted', 'rejected') THEN NULL ELSE matched_at END,
       updated_at = now()
     WHERE listing_id = $1
     RETURNING matched_at IS NULL AS rematch`,
    [t.listing_id, d.fastnum, d.builtYear, d.agency],
  );
  let claims = 0;
  if (changed && d.description) {
    const found = extractRenovations(
      d.description,
      d.listedOn ? `${d.listedOn}T12:00:00Z` : null,
    );
    if (found.length <= 100)
      for (const c of found) {
        const r = await client.query(
          `INSERT INTO core.renovation_events (source_kind, source_ref, listing_id, component, action, scope, stage, extent,
             year_from, year_to, estimated, confidence, evidence, published_at)
           VALUES ('listing', $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
           ON CONFLICT DO NOTHING`,
          [
            `${source}:${t.provider_listing_id}`,
            t.listing_id,
            c.component,
            c.action,
            c.scope,
            c.stage,
            c.extent,
            c.from,
            c.to,
            c.estimated,
            c.confidence,
            c.evidence?.slice(0, 200) ?? null,
            d.listedOn,
          ],
        );
        claims += r.rowCount ?? 0;
      }
  }
  return { changed, claims, rematch: Boolean(l.rows[0]?.rematch) };
}

// Stored descriptions read by older rules (or before 0019) are read again,
// without fetching their pages. Returns how many were read.
export async function refreshDescribed(db: pg.Pool | pg.ClientBase) {
  let read = 0;
  for (;;) {
    const rows = (
      await db.query<{ listing_id: number; description: string | null }>(
        `SELECT listing_id, description FROM core.listing_details
         WHERE described_version <> $1 AND content_hash IS NOT NULL
         ORDER BY listing_id LIMIT 500`,
        [DESCRIBED_VERSION],
      )
    ).rows;
    if (!rows.length) return read;
    await db.query(
      `UPDATE core.listing_details d
       SET described_features = ARRAY(SELECT jsonb_array_elements_text(x.f)), described_version = $2
       FROM jsonb_to_recordset($1::jsonb) AS x(id bigint, f jsonb)
       WHERE d.listing_id = x.id`,
      [
        JSON.stringify(
          rows.map((x) => ({
            id: x.listing_id,
            f: describedFeatures(x.description),
          })),
        ),
        DESCRIBED_VERSION,
      ],
    );
    read += rows.length;
  }
}

export async function storeFailure(
  client: pg.ClientBase,
  t: Target,
  status: number | null,
  error: string,
) {
  await client.query(
    `INSERT INTO core.listing_details (listing_id, fetched_at, fetch_status, http_status, failures, error, price_at_fetch)
     VALUES ($1, now(), 'failed', $2, 1, $3, $4)
     ON CONFLICT (listing_id) DO UPDATE SET fetched_at = now(), fetch_status = 'failed', http_status = excluded.http_status,
       failures = core.listing_details.failures + 1, error = excluded.error, updated_at = now()`,
    [t.listing_id, status, error.slice(0, 300), t.current_price],
  );
}

const sleep = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener(
      "abort",
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
  });

export async function readDetails(
  ctx: JobContext,
  fetchPage: PageFetcher,
  opts: {
    pages?: number;
    minutes?: number;
    pauseMs?: number;
    source?: string;
  } = {},
) {
  const source = opts.source ?? DETAILS_SOURCE;
  const pages = opts.pages ?? DEFAULT_PAGES;
  const deadline = Date.now() + (opts.minutes ?? DEFAULT_MINUTES) * 60_000;
  const pause = opts.pauseMs ?? PAUSE_MS;
  // Descriptions already stored, read by older rules: no fetching needed.
  const described = ctx.dryRun ? 0 : await refreshDescribed(ctx.db);
  const targets = await detailTargets(ctx.db, pages, source);
  const summary = {
    described,
    targets: targets.length,
    read: 0,
    added: 0,
    refreshed: 0,
    changed: 0,
    failed: 0,
    gone: 0,
    claims: 0,
    fastnums: 0,
    matched: 0,
    review: 0,
    unmatched: 0,
    stopped: null as string | null,
  };
  let streak = 0;
  for (const [i, t] of targets.entries()) {
    if (ctx.signal.aborted || Date.now() > deadline) {
      summary.stopped = ctx.signal.aborted ? "aborted" : "time budget";
      break;
    }
    if (i > 0) await sleep(pause, ctx.signal);
    let page: PageResult | null = null,
      error: string | null = null;
    try {
      page = await fetchPage(t.provider_listing_id);
    } catch (e) {
      error = (e as Error).message;
    }
    // Refused or throttled: stop at once and try again next run.
    if (page && (page.status === 403 || page.status === 429)) {
      summary.stopped = `HTTP ${page.status}`;
      break;
    }
    const details =
      page?.html != null
        ? parseVisirDetail(page.html, t.provider_listing_id)
        : null;
    if (!details)
      error ??= page
        ? page.html
          ? "óþekkt snið á síðu"
          : page.status === 404 || page.status === 410
            ? "auglýsing ekki lengur á vefnum"
            : `HTTP ${page.status}`
        : "engin svörun";
    if (ctx.dryRun) {
      summary.read++;
      if (details) summary.fastnums += details.fastnum ? 1 : 0;
      else summary.failed++;
      continue;
    }
    const client = await ctx.db.connect();
    try {
      await client.query("BEGIN");
      if (details) {
        const r = await storeDetails(client, t, details, page!.status, source);
        summary.read++;
        if (t.is_new) summary.added++;
        else summary.refreshed++;
        if (r.changed) summary.changed++;
        summary.claims += r.claims;
        if (details.fastnum) summary.fastnums++;
        streak = 0;
      } else {
        await storeFailure(client, t, page?.status ?? null, error!);
        summary.failed++;
        // A removed advertisement is not a sign of trouble.
        if (page?.status === 404 || page?.status === 410) summary.gone++;
        else streak++;
      }
      await client.query("COMMIT");
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
    if (streak >= STOP_AFTER_FAILURES) {
      summary.stopped = `${streak} villur í röð`;
      break;
    }
  }
  // Match advertisements whose page gave a fastanúmer.
  if (!ctx.dryRun && summary.read) {
    const client = await ctx.db.connect();
    try {
      await client.query("BEGIN");
      const m = await matchListings(client);
      await client.query("COMMIT");
      summary.matched = m.matched;
      summary.review = m.review;
      summary.unmatched = m.unmatched;
    } catch (e) {
      await client.query("ROLLBACK").catch(() => {});
      throw e;
    } finally {
      client.release();
    }
  }
  return summary;
}

const numberParam = (v: unknown, fallback: number, max: number) => {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? Math.min(n, max) : fallback;
};

export const listingDetailsJob: Job = {
  name: "listing_details",
  description:
    "Auglýsingasíður: myndir, lýsing, fastanúmer, byggingarár, fasteignamat og eiginleikar nýrra og breyttra auglýsinga á fasteignir.visir.is; tengir við eignir og les framkvæmdir úr lýsingum.",
  source: DETAILS_SOURCE,
  frequency: "every_3h",
  runOrder: 12,
  async run(ctx) {
    if (!visirProvider.configured())
      return { status: "skipped", message: "Vísir-auglýsingar ekki virkar" };
    const summary = await readDetails(ctx, fetchVisirPage, {
      pages: numberParam(
        ctx.params.pages,
        ctx.dryRun ? 5 : DEFAULT_PAGES,
        20_000,
      ),
      minutes: numberParam(ctx.params.minutes, DEFAULT_MINUTES, 24 * 60),
    });
    Object.assign(ctx.summary, summary);
    ctx.counts.extracted = summary.read + summary.failed;
    ctx.counts.inserted = summary.added;
    ctx.counts.updated = summary.refreshed;
    ctx.counts.rejected = summary.failed;
    ctx.counts.unmatched = summary.review + summary.unmatched;
    await ctx.log("info", "listing_details", summary);
    // Nothing read although there was work: the run failed (and is retried).
    if (
      !ctx.dryRun &&
      !summary.read &&
      (summary.failed > summary.gone || summary.stopped)
    )
      throw Error(`Engin auglýsingasíða lesin: ${summary.stopped ?? "villur"}`);
  },
};
