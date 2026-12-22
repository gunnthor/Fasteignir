# Fasteignir til sölu and Eignavakt

A map of properties currently advertised for sale (`/til-solu`), user-drawn
monitoring areas, and email alerts when a newly advertised property matching an
area's filters appears (`/eignavakt`).

**Status (2026-12-22): on the server /til-solu shows the Vísir advertisements
from the database to signed-in users (D32); email alerts need a store and a
mailer, which are not provisioned there.** Earlier status (2026-10-18): built
and tested; real listings enabled locally only.
No licensed listing source exists. On 2026-10-18 the owner chose to use the
unlicensed public search endpoint behind fasteignir.visir.is
(`visirProvider`, section 1a), accepting the legal and terms-of-service risk.
It is on in local development (`LISTINGS_VISIR=1` in `.env.local`) and refused
on a production deployment unless `LISTINGS_VISIR_PRODUCTION=1` is also set.
The store and email provider are not provisioned.

## 1. Listing sources (investigation, 2026-10-18)

| Source                                                     | What exists                                                                                                                                                                                                                                                                                                              | Permission to display, cache, alert                                                                                                                                                                                         | Coordinates / status                                                                                                                                                                               | Decision                                                                                                                                            |
| ---------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Fasteignir.is** (Sýn hf., served at fasteignir.visir.is) | Partner API documented at `api-beta.fasteignir.is/doc` ("© 2013 Hugsandi Menn / Think Software"). HTTP Basic authentication; resources Companies, Properties, PropertyPictures, Units, Image Gallery; GET/POST/PUT/DELETE examples, so it is the API agencies use to publish listings. Credentials are issued privately. | None published. The site footer says "Allur réttur áskilinn" and the terms link redirects to the front page. A public search endpoint is reachable but undocumented; reachability is not permission, so **it is not used**. | Properties have optional `latitude`/`longitude`, price, size, rooms, bedrooms, open house fields, `updated_at`. **No status field** (sold/reserved) is documented. Update frequency is not stated. | Adapter skeleton (`fasteignirProvider`) maps the documented fields; enabled only with credentials **and** `FASTEIGNIR_API_LICENSED=1`.              |
| **mbl.is/fasteignir** (Árvakur hf.)                        | No published API or feed. Automated requests get HTTP 403.                                                                                                                                                                                                                                                               | No reuse terms found.                                                                                                                                                                                                       | Unknown.                                                                                                                                                                                           | Contact Árvakur for a licensed feed.                                                                                                                |
| **Fasteignaleitin** and other aggregators                  | No public developer documentation found.                                                                                                                                                                                                                                                                                 | Unknown.                                                                                                                                                                                                                    | Unknown.                                                                                                                                                                                           | Not used.                                                                                                                                           |
| **Real-estate agencies**                                   | Agencies hold their own listings and publish them via portal APIs. Several could provide a direct feed under agreement.                                                                                                                                                                                                  | Per agreement.                                                                                                                                                                                                              | Per agency.                                                                                                                                                                                        | Generic adapter (`jsonFeedProvider`) for a licensed feed in the normalized format, enabled with `LISTINGS_FEED_URL` and `LISTINGS_FEED_LICENSED=1`. |
| **HMS Kaupskrá**                                           | Registered historical transactions.                                                                                                                                                                                                                                                                                      | Open reuse with attribution.                                                                                                                                                                                                | —                                                                                                                                                                                                  | **Never used for the listings map**; only for the clearly separated "Til samanburðar" section.                                                      |

**Launch blocker:** a written licence with Sýn (fasteignir.is), Árvakur
(mbl.is) or agencies, covering: display of listing fields and links, caching
and storage between syncs, use for automated alerts, whether images may be
hotlinked, attribution wording, the meaning of presence in the feed (does it
mean "currently advertised"?), any status fields, and update frequency.

### 1a. fasteignir.visir.is public search (`visirProvider`)

- Endpoint: `GET https://fasteignir.visir.is/api/search?onpage=500&page=N`,
  JSON array (served as `text/html`). Undocumented; no licence. `robots.txt`
  (2026-10-18) does not exclude `/api/`.
- Requests send `User-Agent: Fasteign/0.1 (+https://fasteign.gunnthor.is)`,
  pause 1.5 s between pages, stop at a short page or a page of repeated ids, and
  give up (rejecting the sync) beyond 20 pages. One run every two hours.
- Mapping (from a 21-listing sample of postcode 103): `sale_or_rent` `"1"` is
  kept (other values skipped as rentals); `price` `"0"` (price on request) or
  under 1 m.kr. becomes empty; `size` uses a decimal comma, `"0"` becomes empty;
  `rooms`/`bedrooms` `"0"` become empty; `latitude`/`longitude` (agency-entered,
  missing for about 1 in 7) are treated as exact; `zip.town` fills the place
  name; categories map Fjölbýlishús/Hæð → fjölbýli, Einbýlishús → einbýli,
  Parhús/Raðhús → rað-/parhús, anything else → annað. Ad link:
  `https://fasteignir.visir.is/property/<id>/`.
- Not used from the search: the agent's name, and build year (absent), so the
  HMS model estimate is usually unavailable for these listings while
  comparables links still work. Since 2026-12-21 (D31, owner's decision for
  the invite-only family site) the cover photo is hotlinked and the
  `listing_details` worker job reads each advertisement page (photos,
  description, fastanúmer, features); shown to signed-in users only.
- No status field: presence in the public for-sale search is treated as
  "Auglýst til sölu". Reserved or sold is never shown; disappearance follows the
  normal unavailable → withdrawn rules.
- Before any production use: the text on `/eignavakt`, `/um-gognin` and the
  "no listings" card states that only licensed sources are shown; it must be
  rewritten, and the decision should be revisited with a licence request.

Images are never downloaded, cached or proxied. The schema has an `image` field
that an adapter may set only when hotlinking is allowed (a licence, or for
Vísir the owner's decision D31); it is rendered with
`referrerPolicy="no-referrer"`.

## 2. Architecture

```
provider adapters ──► validate ──► reconcile (state machine) ──► snapshot (store)
 (lib/listing-providers)  (listing-validate)  (listing-reconcile)      │
                                                   │ "new" events      ▼
 verified subscribers ──► geo + filter match ──► matches ──► deliver (mailer)
 (store, lib/eignavakt)      (lib/watch, geo)     (seen keys)   (idempotency keys)

/api/til-solu ── cached snapshot ──► map + list (filters in the browser)
```

- **One code path**: `runCycle` (`lib/listing-cycle.ts`) fetches every configured
  provider, reconciles, matches and delivers. `/api/eignavakt/cron` runs it
  (Bearer `CRON_SECRET`), as does `npm run listings:sync` locally. A store lock
  prevents overlapping runs.
- **One durable store**: Upstash Redis via its REST API (no SDK), holding
  subscribers, verification tokens, matches, deliveries, rate-limit counters and
  the gzip-compressed listing snapshot (about 150 kB for 3,000 listings).
  Completed-sale data stays in the existing in-memory snapshot; the two datasets
  never mix.
- **Email**: Resend's REST API with an `Idempotency-Key` per message.
- **Scheduling**: `.github/workflows/listings.yml` calls the cron endpoint every
  two hours when `EIGNAVAKT_CRON_URL` and `CRON_SECRET` are set as repository
  secrets (a Vercel Cron entry also works but Hobby allows one run a day). Alert
  latency is therefore up to two hours plus the provider's own delay; the
  interface says "við hverja samstillingu", never "instantly".

### Normalized schema (`lib/listing-types.ts`)

`key` (`provider:providerId`), `canonical` (same property across providers:
`fn:<fasteignanúmer>`, else `ad:<postcode>|<street number>|<unit>`, else
provider-scoped), status, provider status text, address, location with
precision (`exact` / `approximate`), asking price, type, size, rooms, bedrooms,
build year, open house, licensed image URL, first seen, last seen, last
verified, missing-run counter, asking-price history (12 entries), `fixture`.
Missing values stay `null`; filters never treat them as zero.

### Status reconciliation (`lib/listing-reconcile.ts`)

| Situation                                                                                                                                          | Result                                                                                                             |
| -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Fetch fails, feed is empty while listings existed, more than 20% of records are invalid, or more than half the listings vanish at once (from ≥ 20) | Sync **rejected**: no listing changes, no events, provider marked failing. An outage can never withdraw inventory. |
| First accepted sync of a provider                                                                                                                  | Baseline: listings stored, **no "new" events**, so no alert flood.                                                 |
| Listing appears                                                                                                                                    | `new` event (alertable only if the provider says active).                                                          |
| Listing missing from an accepted sync                                                                                                              | `unavailable` (hidden from the map).                                                                               |
| Missing from 3 consecutive accepted syncs spanning ≥ 48 h                                                                                          | `withdrawn` ("Ekki lengur auglýst"); pruned after 30 days.                                                         |
| Provider explicitly reports sold / reserved                                                                                                        | `sold` / `reserved`. **Disappearance never means sold.**                                                           |
| Returns after absence                                                                                                                              | `reappeared` (keeps its original first-seen time; no alert).                                                       |
| Price changes                                                                                                                                      | `price` event and price history.                                                                                   |

Freshness: a provider is **stale** when it has not synced successfully for
twice its expected interval (at least 6 hours). Stale data shows a red banner
on the map, and pending alerts for its listings wait for fresh data.

### Geography (`lib/geo.ts`, `lib/watch.ts`)

- Coordinates are GeoJSON `[lng, lat]`, WGS84.
- Circles are stored as exact centre and radius (metres); matching uses haversine
  distance (sphere of radius 6,371,008.8 m; under 0.5% error at these
  distances). Boundary points count as inside (1 cm tolerance).
- Polygons are open rings, matched with Turf `booleanPointInPolygon`, boundary
  inclusive, after a bounding-box prefilter.
- Validation rejects geometry outside Iceland, radius outside 100 m–30 km,
  polygons with fewer than 3 or more than 100 vertices, wider than 60 km,
  self-intersecting or smaller than 2,000 m². Coordinates are rounded to
  6 decimals. At most 10 areas per subscriber; request bodies are capped at 64 kB.
- Only listings with an **exact** location can match. Approximate or missing
  locations are shown with a note and never trigger alerts.

### Alert pipeline

1. A `new` event from an accepted, non-baseline sync with status `active`.
2. For each verified subscriber, `alertingAreas`: area enabled, `activeSince` ≤
   the listing's first-seen time (existing inventory never alerts), exact point
   inside the geometry, filters match.
3. `SET NX ev:seen:<subscriber>:<canonical>`: one alert per property per
   subscriber, whatever the provider or number of matching areas. This happens
   before the snapshot is saved, so a crash re-detects the listing and the NX
   key stops a duplicate.
4. Delivery: "strax" mode sends at each run; "daglegt yfirlit" sends on the
   first run after 07:00 (Iceland, UTC) at least 20 hours after the previous
   digest. Listings withdrawn or areas paused before sending are dropped.
5. The batch id (hash of subscriber and listing keys) is written to the matches
   **before** sending and used as the idempotency key; an interrupted or
   timed-out send is retried unchanged, so the provider suppresses a second copy.
   Failed sends retry up to 5 times. At most 100 emails per run.

Editing an area's geometry or filters restarts its monitoring (`activeSince`
= now); renaming or recolouring does not. The server always sets
`activeSince`; client values are ignored.

## 3. Subscriptions and security (`lib/eignavakt.ts`)

- **Nothing is stored before verification.** A request creates a one-time
  verification token (32 random bytes; stored only as SHA-256, 48 h TTL) that
  carries the areas. Clicking the link creates the subscriber, or adds the
  areas to an existing one; a stranger cannot attach areas to someone else's
  address.
- **Management links** are `subscriberId.HMAC(secret, "manage:" id version)`; an
  **unsubscribe link** uses a different purpose and can only unsubscribe. No
  link token is stored. Requesting a new link bumps the version, revoking every
  earlier link. Links carry the token in the URL **fragment** (`#t=…`), which
  is never sent to servers, logs or Referer headers; pages move it into a POST
  body and remove it from the address bar. Pages using tokens are `noindex` and
  `Referrer-Policy: no-referrer`.
- Email addresses are indexed by HMAC, not plain text. The address itself is
  stored because mail must be sent to it.
- **Unsubscribe** (page, management page or RFC 8058 one-click
  `List-Unsubscribe-Post`) deletes the address, areas, matches and delivery log.
- **No enumeration**: "send me a new link" answers identically whether or not
  the address is subscribed.
- **Rate limits** (store counters, identities HMAC-hashed): 10 subscription or
  link requests per IP per hour, 3 verification emails per address per day,
  3 link emails per address per day, 300 management calls per IP per hour. A
  honeypot field drops naive bots.
- POST endpoints accept only `application/json` (no cross-site form posts); the
  cron endpoint compares its secret in constant time.
- Verification and unsubscribe are POST actions behind a button, so mail
  scanners that follow links cannot confirm or cancel anything.

Rotating `EIGNAVAKT_SECRET` revokes every management link and changes the email
index; existing subscribers then need new links (verifying again creates a new
record). Rotate only after a suspected leak.

## 4. Local development and tests

```sh
# .env.local (created 2026-10-18)
EIGNAVAKT_DEV=1        # file store and outbox in .eignavakt-dev/
LISTINGS_VISIR=1       # real listings from fasteignir.visir.is (section 1a)
# LISTINGS_FIXTURES=1  # or: 180 synthetic listings instead
EIGNAVAKT_SITE_URL=http://localhost:3000

npm run listings:sync  # one cycle (reads .env.local; baseline on first run)
npm run dev            # then open /til-solu
```

Verification and alert emails land in `.eignavakt-dev/outbox.json`
(`EIGNAVAKT_DEV_DIR` changes the directory).
`fixture-feed.json` in that directory changes the fixture feed between runs:
`{"add": [...], "remove": ["fx-0003"], "prices": {"fx-0004": 59900000},
"fail": true, "empty": true}`. Both development switches are refused when
`VERCEL_ENV=production` or `FASTEIGN_ENV=production` (the Hetzner server), and
every fixture record is flagged and labelled.

- Unit tests: `tests/geo.test.ts`, `tests/listing-pipeline.test.ts`,
  `tests/eignavakt.test.ts` (full pipeline with memory store and mailer).
- Browser tests: `tests/browser/eignavakt.spec.ts`. They reset their own state
  directory and skip unless the server runs with fixtures only, in that directory
  (CI starts it this way). Locally, override `.env.local`:
  `LISTINGS_VISIR=0 EIGNAVAKT_DEV=1 LISTINGS_FIXTURES=1 EIGNAVAKT_DEV_DIR=.eignavakt-test npx next start --port 3001`.

## 5. Costs

| Service        | Plan                                        | Expected cost                                                                                                                                         |
| -------------- | ------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| Upstash Redis  | Free: 500k commands/month, 256 MB           | A run costs about 10 + 3 × subscribers commands; 12 runs/day with 300 subscribers ≈ 330k/month. Pay-as-you-go beyond that is $0.20 per 100k commands. |
| Resend         | Free: 3,000 emails/month, 100/day           | Paid plan ($20/month, 50k emails) needed past ~100 alerts a day.                                                                                      |
| GitHub Actions | Scheduled `curl`, under 10 s per run        | Negligible.                                                                                                                                           |
| Vercel         | Existing project; one function call per run | Negligible.                                                                                                                                           |

Free-tier limits and prices as last published by the providers (2025); confirm
them before provisioning.
**Nothing has been provisioned.** Both free tiers need an account, which is the
owner's decision.

## 6. Activation

1. Obtain a written licence and credentials from a listing provider (section 1).
   Confirm whether presence in the feed means "currently advertised"; set
   `FASTEIGNIR_API_PRESENCE_MEANS_ACTIVE=1` only if it does (otherwise every
   listing is "Staða óstaðfest" and nothing alerts). Verify the adapter mapping
   against real responses (price units, category names, listing URL format).
2. Create an Upstash Redis database (EU region) through the Vercel Marketplace;
   it sets `KV_REST_API_URL` and `KV_REST_API_TOKEN`.
3. Create a Resend account, verify `fasteign.gunnthor.is` (SPF, DKIM and DMARC
   DNS records) and set `RESEND_API_KEY` and
   `EIGNAVAKT_FROM="Fasteign <vakt@fasteign.gunnthor.is>"`.
4. Set `EIGNAVAKT_SECRET` (`openssl rand -base64 48`), `CRON_SECRET` and
   `EIGNAVAKT_SITE_URL=https://fasteign.gunnthor.is`. Since 29 November 2026 the
   site runs on the Hetzner server: settings (including those of steps 2 and 3)
   go in `/opt/fasteign/.env.local` (owner `fasteign`, mode 600), then
   `deploy/push.sh` (docs/DEPLOY.md). The Upstash database can be created
   directly at upstash.com instead of through the Vercel Marketplace.
5. Add repository secrets `EIGNAVAKT_CRON_URL`
   (`https://fasteign.gunnthor.is/api/eignavakt/cron`) and `CRON_SECRET`.
6. Run the workflow once by hand: the first sync is a baseline. Check
   `/api/til-solu` and the map, then subscribe with a test address and confirm
   the verification, welcome and (after a later sync) alert emails.
7. Add the processing of email addresses to the site's privacy statement.

## 7. Known limitations

- Listing coverage, update frequency and status semantics depend entirely on the
  licensed source, which is not yet known.
- Alerts are checked at each sync (every two hours by default), not in real time.
- The fasteignir.is adapter is built from documentation only and must be
  verified against real responses.
- The canonical identity merges providers only by fasteignanúmer or a full
  address with unit; listings without those stay separate.
- The browser loads all listed properties at once (bounded at 5,000, about
  100 kB gzip at Iceland's typical 2,000–3,500 listings) and filters locally.
  Larger inventories would need viewport queries.
