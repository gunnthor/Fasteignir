// Vöktun: turns listing events and newly registered sales into per-user
// notifications (idempotent by dedupe key), queues emails (instant, daily or
// weekly digests) in app.notification_outbox, and delivers the queue.
// Development never sends real email: the queue is written to a local file.
import path from "node:path";
import type pg from "pg";
import { escapeHtml, fileMailer, resendMailer, type Mailer } from "../mailer";
import type { Job, JobContext } from "../etl/runner";
import { postcodeScope } from "../etl/scope";
import {
  describeSearch,
  parseSavedSearch,
  savedSearchMatchSql,
  SEARCH_FROM,
} from "../listing-search";
import { listingText, renovationText, saleText, valuationText } from "./text";

const SOURCE = "internal_notifications";
const LISTING_EVENTS: Record<string, string> = {
  listed: "listed",
  price_reduced: "price_changed",
  price_increased: "price_changed",
  removed: "removed",
  relisted: "relisted",
  sold_reported: "sold_reported",
  sold_confirmed: "sold_confirmed",
};

type Pending = {
  user_id: number;
  watch_id: number;
  frequency: string;
  kind: string;
  title: string;
  body: string;
  url: string | null;
  entity_type: string;
  entity_key: string;
  event_at: string;
  dedupe_key: string;
};

async function maxPerWatch(db: pg.Pool | pg.ClientBase) {
  const r = await db.query<{ v: number }>(
    "SELECT value::text::int AS v FROM ops.system_settings WHERE key = 'notifications.max_per_watch_per_run'",
  );
  return r.rows[0]?.v ?? 25;
}

// Watches matching a listing or a unit: by unit, staðfang, street, postcode or listing.
const WATCH_MATCH = `
  w.active AND w.created_at <= x.event_at AND (
       (w.target_type = 'property' AND w.target_key = x.fastnum)
    OR (w.target_type = 'address' AND w.target_key = x.heinum)
    OR (w.target_type = 'street' AND w.target_key = x.street_key)
    OR (w.target_type = 'area' AND w.target_key = x.postcode)
    OR (w.target_type = 'listing' AND w.target_key = x.listing_key))`;

export async function generateNotifications(
  client: pg.ClientBase,
  since: {
    eventId: number;
    batchId: number;
    valuationAt?: string | null;
    renovationAt?: string | null;
  },
) {
  const listing = await client.query<
    Pending & {
      event: string;
      detail: { from?: number; to?: number } | null;
      price: number | null;
      sold_price: number | null;
      address: string;
      event_id: number;
    }
  >(
    `WITH x AS (
       SELECT h.event_id, h.event, h.detail, h.at AS event_at, l.listing_id::text AS listing_key, l.fastnum, l.heinum, l.postcode,
         lower(a.street) || '|' || a.postcode AS street_key, l.current_price AS price, l.sold_price, l.address_text AS address
       FROM core.listing_status_history h JOIN core.listings l USING (listing_id)
       LEFT JOIN core.addresses a ON a.heinum = l.heinum
       WHERE h.event_id > $1 AND NOT l.fixture AND h.event = ANY($2::text[])
     )
     SELECT w.user_id, w.watch_id, w.frequency, x.event, x.detail, x.price, x.sold_price, x.address, x.event_at, x.event_id,
       CASE WHEN x.fastnum IS NOT NULL THEN '/eign/' || x.fastnum END AS url,
       'listing' AS entity_type, x.listing_key AS entity_key, 'le:' || x.event_id AS dedupe_key
     FROM x JOIN app.watchlist_items w ON ${WATCH_MATCH}
       AND (w.events @> ARRAY[CASE x.event WHEN 'price_reduced' THEN 'price_changed' WHEN 'price_increased' THEN 'price_changed' ELSE x.event END])
     ORDER BY x.event_id`,
    [since.eventId, Object.keys(LISTING_EVENTS)],
  );
  const sales = await client.query<
    Pending & {
      price_isk: number | null;
      contract_date: string;
      property_count: number;
      address: string;
    }
  >(
    `WITH x AS (
       SELECT t.faerslunumer, t.price_isk, t.contract_date::text, t.property_count, t.first_batch_id,
         now() AS event_at, u.fastnum, u.heinum, a.postcode, lower(a.street) || '|' || a.postcode AS street_key, NULL::text AS listing_key,
         coalesce(u.address_text, a.street || ' ' || a.house_number) AS address
       FROM core.transactions t JOIN core.transaction_properties tp USING (faerslunumer)
       JOIN core.property_units u ON u.fastnum = tp.fastnum
       LEFT JOIN core.addresses a ON a.heinum = u.heinum
       WHERE t.first_batch_id > $1 AND t.removed_batch_id IS NULL
     )
     SELECT DISTINCT ON (w.user_id, x.faerslunumer) w.user_id, w.watch_id, w.frequency, x.price_isk, x.contract_date, x.property_count, x.address,
       x.event_at, '/eign/' || x.fastnum AS url, 'transaction' AS entity_type, x.faerslunumer AS entity_key, 'sale:' || x.faerslunumer AS dedupe_key
     FROM x JOIN app.watchlist_items w ON w.active AND w.events @> ARRAY['registered_sale'] AND (
          (w.target_type = 'property' AND w.target_key = x.fastnum) OR (w.target_type = 'address' AND w.target_key = x.heinum)
       OR (w.target_type = 'street' AND w.target_key = x.street_key) OR (w.target_type = 'area' AND w.target_key = x.postcode))
     ORDER BY w.user_id, x.faerslunumer, w.target_type = 'property' DESC`,
    [since.batchId],
  );
  const searched = await searchWatchEvents(client, since.eventId);
  const valued = since.valuationAt
    ? await valuationEvents(client, since.valuationAt)
    : { rows: [], latest: null };
  const renovated = since.renovationAt
    ? await renovationEvents(client, since.renovationAt)
    : { rows: [], latest: null };
  const limit = await maxPerWatch(client);
  const perWatch = new Map<number, number>();
  const rows: Pending[] = [];
  const overflow = new Map<number, { user_id: number; n: number }>();
  const push = (p: Pending) => {
    const n = (perWatch.get(p.watch_id) ?? 0) + 1;
    perWatch.set(p.watch_id, n);
    if (n > limit) {
      const o = overflow.get(p.watch_id) ?? { user_id: p.user_id, n: 0 };
      o.n++;
      overflow.set(p.watch_id, o);
    } else rows.push(p);
  };
  for (const r of listing.rows) {
    const t = listingText({
      event: r.event,
      address: r.address,
      from: r.detail?.from ?? null,
      to: r.detail?.to ?? null,
      price: r.price,
      soldPrice: r.sold_price,
    });
    if (t) push({ ...r, ...t });
  }
  for (const r of searched) {
    const t = listingText({
      event: r.event,
      address: r.address,
      from: r.detail?.from ?? null,
      to: r.detail?.to ?? null,
      price: r.price,
      soldPrice: r.sold_price,
    });
    if (t) push({ ...r, ...t, body: `${t.body} Leit: ${r.search}.` });
  }
  for (const r of valued.rows)
    push({
      ...r,
      ...valuationText(r.address, r.baseline, r.central, r.valued_on),
    });
  for (const r of sales.rows)
    push({
      ...r,
      ...saleText(r.address, r.price_isk, r.contract_date, r.property_count),
    });
  for (const r of renovated.rows)
    push({
      ...r,
      ...renovationText({
        address: r.address,
        component: r.component,
        action: r.action,
        scope: r.scope,
        stage: r.stage,
        year: r.work_year,
        sourceKind: r.source_kind,
      }),
    });
  let inserted = 0;
  const instant: number[] = [];
  for (const p of rows) {
    const r = await client.query<{ notification_id: number }>(
      `INSERT INTO app.notifications (user_id, watch_id, kind, title, body, url, entity_type, entity_key, event_at, dedupe_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) ON CONFLICT (user_id, dedupe_key) DO NOTHING RETURNING notification_id`,
      [
        p.user_id,
        p.watch_id,
        p.kind,
        p.title,
        p.body,
        p.url,
        p.entity_type,
        p.entity_key,
        p.event_at,
        p.dedupe_key,
      ],
    );
    if (r.rowCount) {
      inserted++;
      if (p.frequency === "instant") instant.push(r.rows[0].notification_id);
    }
  }
  for (const [watchId, o] of overflow)
    await client.query(
      `INSERT INTO app.notifications (user_id, watch_id, kind, title, body, entity_type, entity_key, event_at, dedupe_key)
       VALUES ($1, $2, 'summary', 'Fleiri breytingar', $3, 'watch', $2::text, now(), 'overflow:' || $2 || ':' || $4)
       ON CONFLICT (user_id, dedupe_key) DO NOTHING`,
      [
        o.user_id,
        watchId,
        `${o.n} breytingar til viðbótar á vaktaða svæðinu síðan síðast.`,
        since.eventId,
      ],
    );
  // Instant: one email per notification, unless the account turned email
  // off (D39); the notification stays on the website either way.
  if (instant.length)
    await client.query(
      `INSERT INTO app.notification_outbox (user_id, to_address, subject, body_text, kind, dedupe_key)
       SELECT n.user_id, u.email, n.title,
         n.body || coalesce(E'\n\n' || $2 || n.url, '') || ${mailFooter("u", "n.watch_id")},
         'instant', 'n:' || n.notification_id
       FROM app.notifications n JOIN app.users u USING (user_id)
       WHERE n.notification_id = ANY($1::bigint[]) AND u.status = 'active' AND u.email_notifications
       ON CONFLICT (dedupe_key) DO NOTHING`,
      [instant, siteUrl()],
    );
  const maxEvent = [...listing.rows, ...searched].reduce(
    (m, r) => Math.max(m, r.event_id),
    since.eventId,
  );
  const lastEvent = await client.query<{ m: number | null }>(
    "SELECT max(event_id)::bigint AS m FROM core.listing_status_history",
  );
  const lastBatch = await client.query<{ m: number | null }>(
    "SELECT max(first_batch_id)::bigint AS m FROM core.transactions",
  );
  return {
    inserted,
    instant: instant.length,
    overflow: [...overflow.values()].reduce((s, o) => s + o.n, 0),
    eventId: Math.max(maxEvent, Number(lastEvent.rows[0].m ?? since.eventId)),
    batchId: Math.max(
      since.batchId,
      Number(lastBatch.rows[0].m ?? since.batchId),
    ),
    valuationAt: valued.latest ?? since.valuationAt ?? null,
    renovationAt: renovated.latest ?? since.renovationAt ?? null,
  };
}

// When a renovation claim becomes news: an advertisement's claim when it is
// found, any other claim when an administrator verifies it (unverified
// website entries never notify; analytics.renovation_evidence leaves them out).
const RENOVATION_NOTICED = `CASE WHEN r.source_kind = 'listing' THEN r.discovered_at ELSE coalesce(r.verified_at, r.discovered_at) END`;

export async function latestRenovationAt(db: pg.ClientBase | pg.Pool) {
  const r = await db.query<{ m: string | null }>(
    `SELECT max(${RENOVATION_NOTICED})::text AS m FROM analytics.renovation_evidence e
     JOIN core.renovation_events r USING (renovation_id)`,
  );
  return r.rows[0].m;
}

// "Newly discovered renovation" (§9) for property and staðfang watches that
// include the event; building-level work reaches every unit of the building.
async function renovationEvents(client: pg.ClientBase, since: string) {
  const r = await client.query<
    Pending & {
      component: string;
      action: string;
      scope: string;
      stage: string;
      work_year: number | null;
      source_kind: string;
      address: string;
    }
  >(
    `WITH x AS (
       SELECT e.renovation_id, e.component, e.action, e.scope, e.stage, e.work_year, e.fastnum, e.heinum, e.building_id,
         r.source_kind, ${RENOVATION_NOTICED} AS event_at
       FROM analytics.renovation_evidence e JOIN core.renovation_events r USING (renovation_id)
       WHERE e.stage IN ('completed', 'underway', 'planned', 'required') AND (e.verified OR e.confidence <> 'low')
         AND ${RENOVATION_NOTICED} > $1::timestamptz
     ), m AS (
       SELECT DISTINCT ON (w.user_id, x.renovation_id) w.user_id, w.watch_id, w.frequency, w.label, x.*,
         CASE WHEN w.target_type = 'property' THEN w.target_key ELSE x.fastnum END AS unit
       FROM x JOIN app.watchlist_items w ON w.active AND w.events @> ARRAY['renovation_found'] AND w.created_at <= x.event_at
         AND ((w.target_type = 'property' AND (w.target_key = x.fastnum
                OR (x.scope = 'building' AND x.building_id IS NOT NULL
                    AND x.building_id = (SELECT pu.building_id FROM core.property_units pu WHERE pu.fastnum = w.target_key))))
           OR (w.target_type = 'address' AND (w.target_key = x.heinum
                OR (x.scope = 'building' AND x.building_id IS NOT NULL
                    AND EXISTS (SELECT 1 FROM core.property_units pu WHERE pu.heinum = w.target_key AND pu.building_id = x.building_id)))))
       ORDER BY w.user_id, x.renovation_id, w.target_type = 'property' DESC
     )
     SELECT m.user_id, m.watch_id, m.frequency, m.component, m.action, m.scope, m.stage, m.work_year, m.source_kind,
       m.event_at, coalesce(u.address_text, m.label, 'Vöktuð eign') AS address,
       CASE WHEN m.unit IS NOT NULL THEN '/eign/' || m.unit END AS url,
       'renovation' AS entity_type, m.renovation_id::text AS entity_key, 'ren:' || m.renovation_id AS dedupe_key
     FROM m LEFT JOIN core.property_units u ON u.fastnum = m.unit
     ORDER BY m.event_at, m.renovation_id`,
    [since],
  );
  return { rows: r.rows, latest: await latestRenovationAt(client) };
}

// The newest change time in the valuation history: the watermark for
// valuation notifications (a same-day rerun updates its row and created_at).
export async function latestValuationAt(db: pg.ClientBase | pg.Pool) {
  const r = await db.query<{ m: string | null }>(
    "SELECT max(created_at)::text AS m FROM analytics.property_valuations",
  );
  return r.rows[0].m;
}

async function valuationChangePct(db: pg.ClientBase) {
  const r = await db.query<{ v: number }>(
    "SELECT value::text::numeric AS v FROM ops.system_settings WHERE key = 'notifications.valuation_change_pct'",
  );
  const v = Number(r.rows[0]?.v);
  return Number.isFinite(v) && v > 0 ? v : 5;
}

// Meaningful valuation changes (§9) for property watches that include the
// event. Each user's baseline is the estimate in their last valuation
// notification for the unit, else the estimate in force when they started
// watching, else the first estimate after that; only the same model is
// compared, so a switch between the plain and index-adjusted model never
// looks like a price change. Rows changed since `since` are considered.
async function valuationEvents(client: pg.ClientBase, since: string) {
  const pct = await valuationChangePct(client);
  const r = await client.query<
    Pending & {
      central: number;
      baseline: number;
      valued_on: string;
      address: string;
      changed_at: string;
    }
  >(
    `WITH x AS (
       SELECT v.fastnum, v.valued_on, v.model, v.central, v.created_at
       FROM analytics.property_valuations v
       WHERE v.created_at > $1::timestamptz AND v.available
     ), b AS (
       SELECT w.user_id, w.watch_id, w.frequency, x.*, coalesce(
         (SELECT pv.central FROM app.notifications nn
            JOIN analytics.property_valuations pv ON pv.fastnum = x.fastnum AND pv.model = x.model
              AND pv.valued_on = split_part(nn.dedupe_key, ':', 3)::date
          WHERE nn.user_id = w.user_id AND nn.kind = 'valuation_changed' AND nn.entity_key = x.fastnum
            AND split_part(nn.dedupe_key, ':', 4) = x.model AND pv.valued_on < x.valued_on
          ORDER BY pv.valued_on DESC LIMIT 1),
         (SELECT p.central FROM analytics.property_valuations p
          WHERE p.fastnum = x.fastnum AND p.model = x.model AND p.available AND p.valued_on < x.valued_on
            AND p.valued_on <= w.created_at::date ORDER BY p.valued_on DESC LIMIT 1),
         (SELECT p.central FROM analytics.property_valuations p
          WHERE p.fastnum = x.fastnum AND p.model = x.model AND p.available AND p.valued_on < x.valued_on
          ORDER BY p.valued_on LIMIT 1)) AS baseline
       FROM x JOIN app.watchlist_items w ON w.active AND w.target_type = 'property' AND w.target_key = x.fastnum
         AND w.events @> ARRAY['valuation_changed']
     )
     SELECT b.user_id, b.watch_id, b.frequency, b.central::float8 AS central, b.baseline::float8 AS baseline,
       b.valued_on::text AS valued_on, b.created_at::text AS changed_at, b.created_at AS event_at,
       coalesce(u.address_text, a.street || ' ' || a.house_number, b.fastnum) AS address,
       '/eign/' || b.fastnum AS url, 'property' AS entity_type, b.fastnum AS entity_key,
       'val:' || b.fastnum || ':' || b.valued_on || ':' || b.model AS dedupe_key
     FROM b LEFT JOIN core.property_units u ON u.fastnum = b.fastnum LEFT JOIN core.addresses a ON a.heinum = u.heinum
     WHERE b.baseline > 0 AND abs(b.central - b.baseline) >= b.baseline * $2::numeric / 100
     ORDER BY b.valued_on, b.fastnum`,
    [since, pct],
  );
  return { rows: r.rows, latest: await latestValuationAt(client) };
}

// Saved searches (target_type 'search'): each watch's filters run against the
// listings with new events, so a search matches what /auglysingar would show
// as a certain match (unknown data never notifies). A stored key that no
// longer parses is skipped, not an error. Events before the watch existed are
// ignored, like for the other watch types.
async function searchWatchEvents(client: pg.ClientBase, eventId: number) {
  const ws = await client.query<{
    watch_id: number;
    user_id: number;
    frequency: string;
    target_key: string;
    label: string | null;
    events: string[];
    created_at: string;
  }>(
    `SELECT watch_id, user_id, frequency, target_key, label, events, created_at FROM app.watchlist_items
     WHERE active AND target_type = 'search' ORDER BY watch_id`,
  );
  const scope = postcodeScope().spec;
  const out: (Pending & {
    event: string;
    detail: { from?: number; to?: number } | null;
    price: number | null;
    sold_price: number | null;
    address: string;
    event_id: number;
    search: string;
  })[] = [];
  for (const w of ws.rows) {
    const f = parseSavedSearch(w.target_key);
    if (!f) continue;
    const events = Object.entries(LISTING_EVENTS)
      .filter(([, kind]) => w.events.includes(kind))
      .map(([event]) => event);
    if (!events.length) continue;
    const { where, values } = savedSearchMatchSql(f, scope, 3);
    const r = await client.query(
      `SELECT h.event_id, h.event, h.detail, h.at AS event_at, x.listing_id, x.fastnum, x.current_price AS price,
         x.sold_price, x.address_text AS address
       FROM core.listing_status_history h
       JOIN (SELECT * FROM ${SEARCH_FROM} WHERE ${where}) x USING (listing_id)
       WHERE h.event_id > $1 AND h.event = ANY($2::text[]) AND h.at >= $3
       ORDER BY h.event_id`,
      [eventId, events, w.created_at, ...values],
    );
    const search = w.label ?? describeSearch(f);
    for (const x of r.rows)
      out.push({
        user_id: w.user_id,
        watch_id: w.watch_id,
        frequency: w.frequency,
        kind: "",
        title: "",
        body: "",
        // The advertisement itself: photos, description and facts (D31).
        url: `/auglysingar/${x.listing_id}`,
        entity_type: "listing",
        entity_key: String(x.listing_id),
        event_at: x.event_at,
        dedupe_key: `le:${x.event_id}`,
        event: x.event,
        detail: x.detail,
        price: x.price === null ? null : Number(x.price),
        sold_price: x.sold_price === null ? null : Number(x.sold_price),
        address: x.address,
        event_id: Number(x.event_id),
        search,
      });
  }
  return out;
}

const siteUrl = () =>
  (process.env.FASTEIGN_SITE_URL ?? "https://fasteign.gunnthor.is").replace(
    /\/$/u,
    "",
  );

// The end of every notification email (§25, D39): where to change the
// settings and a link that turns email off without signing in, for one
// watch (instant mails) or for the whole account (digests). `$2`/`$3` is
// the site URL parameter of the query that uses it, `u` the app.users row.
function mailFooter(u: string, watchId: string | null, site = "$2") {
  return `E'\\n\\n—\\nStillingar tilkynninga: ' || ${site} || '/minar-eignir#voktun'
    || E'\\nAfþakka tölvupóst: ' || ${site} || '/tilkynningar/afskra/' || ${u}.unsubscribe_token${
      watchId ? ` || coalesce('?vakt=' || ${watchId}, '')` : ""
    }`;
}

// Daily or weekly digest of unread notifications from digest-frequency
// watches, for accounts that have not turned email off (D39).
export async function queueDigests(
  client: pg.ClientBase,
  frequency: "daily" | "weekly",
  day: string,
) {
  const r = await client.query(
    `WITH due AS (
       SELECT n.user_id, u.email, u.unsubscribe_token, count(*) AS n,
         string_agg('• ' || n.title || '. ' || n.body || coalesce(' ' || $3 || n.url, ''), E'\n' ORDER BY n.event_at) AS lines
       FROM app.notifications n JOIN app.watchlist_items w USING (watch_id) JOIN app.users u ON u.user_id = n.user_id
       LEFT JOIN app.notification_cursors c ON c.user_id = n.user_id
       WHERE w.frequency = $1 AND n.read_at IS NULL AND u.status = 'active' AND u.email_notifications
         AND n.created_at > coalesce(c.last_digest_at, '-infinity')
       GROUP BY n.user_id, u.email, u.unsubscribe_token
     ), queued AS (
       INSERT INTO app.notification_outbox (user_id, to_address, subject, body_text, kind, dedupe_key)
       SELECT user_id, email,
         CASE WHEN n = 1 THEN 'Fasteign: 1 breyting á vöktuðum eignum' ELSE 'Fasteign: ' || n || ' breytingar á vöktuðum eignum' END,
         lines || ${mailFooter("due", null, "$3")}, $1 || '_digest', 'digest:' || $1 || ':' || user_id || ':' || $2
       FROM due ON CONFLICT (dedupe_key) DO NOTHING RETURNING user_id
     )
     INSERT INTO app.notification_cursors (user_id, last_digest_at) SELECT user_id, now() FROM queued
     ON CONFLICT (user_id) DO UPDATE SET last_digest_at = excluded.last_digest_at
     RETURNING user_id`,
    [frequency, day, siteUrl()],
  );
  return r.rowCount ?? 0;
}

export function notificationMailer(): { mailer: Mailer; live: boolean } {
  const live =
    process.env.NOTIFY_EMAIL_LIVE === "1" &&
    Boolean(process.env.RESEND_API_KEY && process.env.NOTIFY_FROM);
  if (live)
    return {
      mailer: resendMailer(
        process.env.RESEND_API_KEY!,
        process.env.NOTIFY_FROM!,
      ),
      live,
    };
  return {
    mailer: fileMailer(
      process.env.NOTIFY_OUTBOX_FILE ??
        path.join(process.cwd(), ".notifications-dev", "outbox.json"),
    ),
    live: false,
  };
}

export async function deliverOutbox(
  db: pg.Pool,
  mailer: Mailer,
  opts: { emailEnabled: boolean; live: boolean; limit?: number },
) {
  let sent = 0,
    failed = 0,
    suppressed = 0;
  for (let i = 0; i < (opts.limit ?? 200); i++) {
    const picked = await db.query<{
      outbox_id: number;
      to_address: string;
      subject: string;
      body_text: string;
      dedupe_key: string;
      attempts: number;
      email_notifications: boolean | null;
      unsubscribe_token: string | null;
    }>(
      `WITH m AS (
         UPDATE app.notification_outbox SET status = 'sending', attempts = attempts + 1
         WHERE outbox_id = (SELECT outbox_id FROM app.notification_outbox WHERE status = 'pending' AND next_attempt_at <= now()
                            ORDER BY outbox_id LIMIT 1 FOR UPDATE SKIP LOCKED)
         RETURNING outbox_id, user_id, to_address, subject, body_text, dedupe_key, attempts
       )
       SELECT m.*, u.email_notifications, u.unsubscribe_token FROM m LEFT JOIN app.users u USING (user_id)`,
    );
    const m = picked.rows[0];
    if (!m) break;
    // Live sending needs both the environment switch and the admin setting.
    if (opts.live && !opts.emailEnabled) {
      await db.query(
        "UPDATE app.notification_outbox SET status = 'suppressed', last_error = 'Tölvupóstur óvirkur í stillingum' WHERE outbox_id = $1",
        [m.outbox_id],
      );
      suppressed++;
      continue;
    }
    // The account turned email off after this mail was queued (D39).
    if (m.email_notifications === false) {
      await db.query(
        "UPDATE app.notification_outbox SET status = 'suppressed', last_error = 'Notandi afþakkaði tölvupóst' WHERE outbox_id = $1",
        [m.outbox_id],
      );
      suppressed++;
      continue;
    }
    const result = await mailer.send({
      to: m.to_address,
      subject: m.subject,
      text: m.body_text,
      html: `<pre style="font-family:inherit;white-space:pre-wrap">${escapeHtml(m.body_text)}</pre>`,
      // One-click unsubscribe (RFC 8058) for mail clients that offer it.
      headers: m.unsubscribe_token
        ? {
            "List-Unsubscribe": `<${siteUrl()}/api/tilkynningar/afskra?t=${m.unsubscribe_token}>`,
            "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
          }
        : undefined,
      idempotencyKey: m.dedupe_key,
    });
    if (result.ok) {
      await db.query(
        "UPDATE app.notification_outbox SET status = 'sent', sent_at = now(), last_error = NULL WHERE outbox_id = $1",
        [m.outbox_id],
      );
      sent++;
    } else {
      const giveUp = !result.retryable || m.attempts >= 5;
      await db.query(
        `UPDATE app.notification_outbox SET status = $2, last_error = $3,
           next_attempt_at = now() + make_interval(mins => (5 * power(2, attempts - 1))::int) WHERE outbox_id = $1`,
        [
          m.outbox_id,
          giveUp ? "failed" : "pending",
          result.error.slice(0, 500),
        ],
      );
      failed++;
    }
  }
  return { sent, failed, suppressed };
}

async function generateJob(ctx: JobContext) {
  const eventId = Number((await ctx.getWatermark("listing_event_id")) ?? 0);
  const batchId = Number((await ctx.getWatermark("transaction_batch_id")) ?? 0);
  const client = await ctx.db.connect();
  try {
    await client.query("BEGIN");
    // First run: start from now instead of notifying the whole history.
    const first = eventId === 0 && batchId === 0;
    // Valuation notifications start from the current history the first time
    // this watermark is missing (also on installations older than 0015).
    const valuationAt =
      (await ctx.getWatermark("valuation_created_at")) ??
      (await latestValuationAt(client)) ??
      "-infinity";
    // Renovation notifications likewise start from what exists (0017).
    const renovationAt =
      (await ctx.getWatermark("renovation_at")) ??
      (await latestRenovationAt(client)) ??
      "-infinity";
    const r = first
      ? {
          inserted: 0,
          instant: 0,
          overflow: 0,
          ...(await client
            .query<{ e: number; b: number }>(
              "SELECT coalesce((SELECT max(event_id) FROM core.listing_status_history), 0)::bigint AS e, coalesce((SELECT max(first_batch_id) FROM core.transactions), 0)::bigint AS b",
            )
            .then((x) => ({
              eventId: Number(x.rows[0].e),
              batchId: Number(x.rows[0].b),
            }))),
        }
      : await generateNotifications(client, {
          eventId,
          batchId,
          valuationAt,
          renovationAt,
        });
    await ctx.setWatermark(client, "listing_event_id", String(r.eventId));
    await ctx.setWatermark(client, "transaction_batch_id", String(r.batchId));
    const nextValuationAt =
      ("valuationAt" in r ? r.valuationAt : null) ??
      (await latestValuationAt(client));
    if (nextValuationAt)
      await ctx.setWatermark(client, "valuation_created_at", nextValuationAt);
    const nextRenovationAt =
      ("renovationAt" in r ? r.renovationAt : null) ??
      (await latestRenovationAt(client));
    if (nextRenovationAt)
      await ctx.setWatermark(client, "renovation_at", nextRenovationAt);
    const day = new Date().toISOString().slice(0, 10);
    const daily = await queueDigests(client, "daily", day);
    // Weekly digests on Mondays (Icelandic time = UTC).
    const weekly =
      new Date().getUTCDay() === 1
        ? await queueDigests(client, "weekly", day)
        : 0;
    if (ctx.dryRun) await client.query("ROLLBACK");
    else await client.query("COMMIT");
    ctx.counts.inserted = r.inserted;
    ctx.summary.notifications = {
      ...r,
      first,
      dailyDigests: daily,
      weeklyDigests: weekly,
    };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export const notifyGenerateJob: Job = {
  name: "notifications_generate",
  description:
    "Vöktun: býr til tilkynningar úr auglýsingabreytingum og skráðum sölum og setur tölvupósta í biðröð.",
  source: SOURCE,
  frequency: "every_3h",
  runOrder: 80,
  run: generateJob,
};

export const notifySendJob: Job = {
  name: "notifications_send",
  description:
    "Sendir tölvupósta úr biðröð (í þróun: skrifar í skrá, sendir aldrei).",
  frequency: "every_3h",
  runOrder: 90,
  async run(ctx) {
    if (ctx.dryRun)
      return { status: "skipped", message: "Prufukeyrsla sendir ekki" };
    const setting = await ctx.db.query<{ v: boolean }>(
      "SELECT (value::text = 'true') AS v FROM ops.system_settings WHERE key = 'notifications.email_enabled'",
    );
    const { mailer, live } = notificationMailer();
    const r = await deliverOutbox(ctx.db, mailer, {
      emailEnabled: setting.rows[0]?.v ?? false,
      live,
    });
    ctx.counts.inserted = r.sent;
    ctx.counts.rejected = r.failed;
    ctx.summary.delivery = { ...r, live, mailer: mailer.kind };
  },
};
