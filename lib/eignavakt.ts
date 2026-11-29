// Eignavakt subscriptions: passwordless, email-verified monitoring of drawn
// areas. All storage goes through a Store and all mail through a Mailer, both
// injected, so the whole flow runs in unit tests.
//
// Security model (docs/EIGNAVAKT.md):
// - Nothing is stored until the address is verified. A subscription request is
//   kept only as a one-time verification token (stored hashed, 48 h expiry), so a
//   stranger cannot attach areas to someone else's address.
// - Management and unsubscribe links are HMAC-derived from the subscriber id and
//   a per-subscriber version (no token is stored; bumping the version revokes
//   every earlier link). Links carry the token in the URL fragment, which
//   browsers never send to servers or in Referer headers.
// - Email addresses are indexed by an HMAC, not plain text. Unsubscribing deletes
//   the address, areas, matches and delivery log.
// - Responses never reveal whether an address is subscribed.
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { Store } from "./eignavakt-store";
import type { Mailer } from "./mailer";
import { manageLinkEmail, verificationEmail } from "./eignavakt-email";
import {
  MAX_AREAS,
  substantiveChange,
  validateAreas,
  type WatchArea,
} from "./watch";

export type Ctx = {
  store: Store;
  mailer: Mailer;
  secret: string;
  siteUrl: string;
  now: () => Date;
};

export type Mode = "instant" | "daily";
export type Subscriber = {
  id: string;
  email: string;
  mode: Mode;
  areas: WatchArea[];
  created: string;
  updated: string;
  verifiedAt: string;
  // Bumped to revoke management and unsubscribe links.
  linkVersion: number;
};
type PendingVerification = {
  email: string;
  areas: WatchArea[];
  mode: Mode;
  created: string;
};
export type Match = {
  listingKey: string;
  canonical: string;
  areaIds: string[];
  at: string;
  notifiedAt: string | null;
  deliveryId: string | null;
  attempts: number;
  // Set when delivery was abandoned (listing withdrawn, repeated failures).
  skipped: string | null;
};
export type Delivery = {
  id: string;
  at: string;
  kind: "alert" | "digest";
  listingKeys: string[];
  status: "sent" | "failed";
  messageId: string | null;
  error: string | null;
};
export type DeliveryState = { lastDigestAt: string | null };

export const VERIFY_TTL = 48 * 3600;
export const MAX_MATCHES = 100;
export const MAX_DELIVERIES = 50;
export const SEEN_TTL = 120 * 86_400;
export const LIMITS = {
  subscribeIp: { max: 10, window: 3600 },
  subscribeEmail: { max: 3, window: 86_400 },
  linkEmail: { max: 3, window: 86_400 },
  manageIp: { max: 300, window: 3600 },
};

export const K = {
  sub: (id: string) => `ev:sub:${id}`,
  email: (hash: string) => `ev:email:${hash}`,
  verify: (hash: string) => `ev:verify:${hash}`,
  subs: "ev:subs",
  matches: (id: string) => `ev:match:${id}`,
  deliveries: (id: string) => `ev:delivery:${id}`,
  state: (id: string) => `ev:state:${id}`,
  seen: (id: string, canonical: string) => `ev:seen:${id}:${canonical}`,
  limit: (scope: string, hash: string) => `ev:rl:${scope}:${hash}`,
  lock: "ev:lock:cycle",
};

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const hmac = (secret: string, s: string) =>
  createHmac("sha256", secret).update(s).digest("base64url");
export const emailHash = (ctx: Pick<Ctx, "secret">, email: string) =>
  hmac(ctx.secret, `email:${email}`).slice(0, 32);

export function normalizeEmail(raw: unknown) {
  if (typeof raw !== "string") return null;
  const email = raw.trim().toLowerCase();
  return email.length <= 254 &&
    /^[^\s@<>()[\]\\,;:"]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(email) &&
    !email.includes("..")
    ? email
    : null;
}

// ---------------------------------------------------------------------------
// Link tokens: "<subscriber id>.<hmac>". Purpose separates a management token
// (full control) from an unsubscribe token (can only unsubscribe).
export type Purpose = "manage" | "unsubscribe";
export function linkToken(
  ctx: Pick<Ctx, "secret">,
  sub: Subscriber,
  purpose: Purpose,
) {
  return `${sub.id}.${hmac(ctx.secret, `${purpose}:${sub.id}:${sub.linkVersion}`)}`;
}
export function links(ctx: Pick<Ctx, "secret" | "siteUrl">, sub: Subscriber) {
  const manage = linkToken(ctx, sub, "manage"),
    unsub = linkToken(ctx, sub, "unsubscribe");
  return {
    manage: `${ctx.siteUrl}/eignavakt/stjorna#t=${manage}`,
    unsubscribe: `${ctx.siteUrl}/eignavakt/afskra#t=${unsub}`,
    // RFC 8058 one-click target; mail clients POST to it.
    oneClick: `${ctx.siteUrl}/api/eignavakt/unsubscribe?t=${unsub}`,
  };
}

async function fromToken(
  ctx: Ctx,
  token: unknown,
  purposes: Purpose[],
): Promise<Subscriber | null> {
  if (typeof token !== "string" || token.length > 120) return null;
  const [id, mac] = token.split(".");
  if (!id || !mac || !/^s[\w-]{10,40}$/.test(id)) return null;
  const sub = await ctx.store.get<Subscriber>(K.sub(id));
  if (!sub) return null;
  for (const purpose of purposes) {
    const expected = Buffer.from(
        hmac(ctx.secret, `${purpose}:${sub.id}:${sub.linkVersion}`),
      ),
      given = Buffer.from(mac);
    if (expected.length === given.length && timingSafeEqual(expected, given))
      return sub;
  }
  return null;
}

async function limited(ctx: Ctx, scope: keyof typeof LIMITS, identity: string) {
  const { max, window } = LIMITS[scope];
  const n = await ctx.store.incr(
    K.limit(scope, hmac(ctx.secret, `rl:${identity}`).slice(0, 24)),
    window,
  );
  return n > max;
}

export type Result<T = object> =
  ({ ok: true } & T) | { ok: false; status: number; error: string };
const fail = (status: number, error: string) =>
  ({ ok: false, status, error }) as const;

// ---------------------------------------------------------------------------
export async function requestSubscription(
  ctx: Ctx,
  input: { email: unknown; areas: unknown; mode: unknown; ip: string },
): Promise<Result> {
  const now = ctx.now().toISOString(),
    email = normalizeEmail(input.email);
  if (!email) return fail(400, "Athugaðu netfangið.");
  const areas = validateAreas(input.areas, now);
  if (!areas.ok) return fail(400, areas.error);
  if (!areas.areas.length)
    return fail(400, "Teiknaðu a.m.k. eitt vaktarsvæði.");
  if (await limited(ctx, "subscribeIp", input.ip))
    return fail(429, "Of margar beiðnir. Reyndu aftur eftir klukkustund.");
  if (await limited(ctx, "subscribeEmail", email))
    return fail(
      429,
      "Við höfum þegar sent staðfestingarpóst á þetta netfang í dag. Athugaðu pósthólfið (og ruslpóst).",
    );
  const token = randomBytes(32).toString("base64url"),
    pending: PendingVerification = {
      email,
      // Monitoring starts at verification, never earlier.
      areas: areas.areas.map((a) => ({ ...a, activeSince: null })),
      mode: input.mode === "daily" ? "daily" : "instant",
      created: now,
    };
  await ctx.store.set(K.verify(sha256(token)), pending, { ttl: VERIFY_TTL });
  const mail = verificationEmail(
    `${ctx.siteUrl}/eignavakt/stadfesta#t=${token}`,
    pending.areas,
  );
  const sent = await ctx.mailer.send({
    to: email,
    ...mail,
    idempotencyKey: `verify-${sha256(token).slice(0, 32)}`,
  });
  if (!sent.ok) {
    await ctx.store.del(K.verify(sha256(token)));
    return fail(
      502,
      "Ekki tókst að senda staðfestingarpóst. Reyndu aftur síðar.",
    );
  }
  return { ok: true };
}

const newSubscriberId = () => `s${randomBytes(12).toString("base64url")}`;

export async function verifySubscription(
  ctx: Ctx,
  token: unknown,
): Promise<
  Result<{
    manageToken: string;
    email: string;
    areaIds: string[];
    added: number;
    dropped: number;
  }>
> {
  if (typeof token !== "string" || !/^[\w-]{20,80}$/.test(token))
    return fail(400, "Ógildur hlekkur.");
  const key = K.verify(sha256(token)),
    pending = await ctx.store.get<PendingVerification>(key);
  if (!pending)
    return fail(
      410,
      "Hlekkurinn er útrunninn eða hefur þegar verið notaður. Vistaðu eignavaktina aftur til að fá nýjan.",
    );
  // One-time: delete first so a double click cannot apply it twice.
  await ctx.store.del(key);
  const now = ctx.now().toISOString(),
    hash = emailHash(ctx, pending.email),
    existingId = await ctx.store.get<string>(K.email(hash)),
    existing = existingId
      ? await ctx.store.get<Subscriber>(K.sub(existingId))
      : null;
  const fresh = pending.areas.map((a) => ({
    ...a,
    activeSince: a.enabled ? now : null,
  }));
  let sub: Subscriber, added: number, dropped: number;
  if (existing) {
    // Verified from another device: add the new areas to the existing watch.
    const ids = new Set(existing.areas.map((a) => a.id)),
      incoming = fresh.filter((a) => !ids.has(a.id)),
      room = Math.max(0, MAX_AREAS - existing.areas.length);
    added = Math.min(room, incoming.length);
    dropped = incoming.length - added;
    sub = {
      ...existing,
      mode: pending.mode,
      areas: [...existing.areas, ...incoming.slice(0, room)],
      updated: now,
      linkVersion: existing.linkVersion + 1,
    };
  } else {
    added = fresh.length;
    dropped = 0;
    sub = {
      id: newSubscriberId(),
      email: pending.email,
      mode: pending.mode,
      areas: fresh,
      created: now,
      updated: now,
      verifiedAt: now,
      linkVersion: 1,
    };
    await ctx.store.set(K.email(hash), sub.id);
  }
  await ctx.store.set(K.sub(sub.id), sub);
  await ctx.store.sadd(K.subs, sub.id);
  const l = links(ctx, sub),
    mail = manageLinkEmail(l.manage, true);
  // The management link is also emailed; the page shows it immediately.
  await ctx.mailer.send({
    to: sub.email,
    ...mail,
    headers: unsubscribeHeaders(l.oneClick),
    idempotencyKey: `welcome-${sub.id}-${sub.linkVersion}`,
  });
  return {
    ok: true,
    manageToken: linkToken(ctx, sub, "manage"),
    email: sub.email,
    areaIds: pending.areas.map((a) => a.id),
    added,
    dropped,
  };
}

export const unsubscribeHeaders = (oneClick: string) => ({
  "List-Unsubscribe": `<${oneClick}>`,
  "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
});

export type ManagedView = {
  email: string;
  mode: Mode;
  areas: WatchArea[];
  created: string;
  matches: Match[];
  deliveries: Delivery[];
};

export async function getManaged(
  ctx: Ctx,
  token: unknown,
  ip: string,
): Promise<Result<{ view: ManagedView }>> {
  if (await limited(ctx, "manageIp", ip))
    return fail(429, "Of margar beiðnir. Reyndu aftur síðar.");
  const sub = await fromToken(ctx, token, ["manage"]);
  if (!sub)
    return fail(
      404,
      "Hlekkurinn er ógildur eða hefur verið endurnýjaður. Biddu um nýjan hlekk.",
    );
  return { ok: true, view: await viewOf(ctx, sub) };
}

async function viewOf(ctx: Ctx, sub: Subscriber): Promise<ManagedView> {
  const [matches, deliveries] = await Promise.all([
    ctx.store.get<Match[]>(K.matches(sub.id)),
    ctx.store.get<Delivery[]>(K.deliveries(sub.id)),
  ]);
  return {
    email: sub.email,
    mode: sub.mode,
    areas: sub.areas,
    created: sub.created,
    matches: matches ?? [],
    deliveries: deliveries ?? [],
  };
}

export async function updateManaged(
  ctx: Ctx,
  token: unknown,
  input: { areas?: unknown; mode?: unknown },
  ip: string,
): Promise<Result<{ view: ManagedView }>> {
  if (await limited(ctx, "manageIp", ip))
    return fail(429, "Of margar beiðnir. Reyndu aftur síðar.");
  const sub = await fromToken(ctx, token, ["manage"]);
  if (!sub) return fail(404, "Hlekkurinn er ógildur. Biddu um nýjan hlekk.");
  const now = ctx.now().toISOString();
  let areas = sub.areas;
  if (input.areas !== undefined) {
    const v = validateAreas(input.areas, now);
    if (!v.ok) return fail(400, v.error);
    const before = new Map(sub.areas.map((a) => [a.id, a]));
    // The server decides when monitoring of each area version starts.
    areas = v.areas.map((a) => {
      const old = before.get(a.id);
      const restart = !old || substantiveChange(old, a);
      return {
        ...a,
        created: old?.created ?? now,
        updated:
          restart || old.name !== a.name || old.color !== a.color
            ? now
            : old.updated,
        activeSince: !a.enabled
          ? null
          : restart
            ? now
            : (old.activeSince ?? now),
      };
    });
  }
  const next: Subscriber = {
    ...sub,
    areas,
    mode:
      input.mode === "daily" || input.mode === "instant"
        ? input.mode
        : sub.mode,
    updated: now,
  };
  await ctx.store.set(K.sub(sub.id), next);
  return { ok: true, view: await viewOf(ctx, next) };
}

// Deletes the subscriber and everything stored about them.
async function erase(ctx: Ctx, sub: Subscriber) {
  await ctx.store.srem(K.subs, sub.id);
  await Promise.all([
    ctx.store.del(K.sub(sub.id)),
    ctx.store.del(K.email(emailHash(ctx, sub.email))),
    ctx.store.del(K.matches(sub.id)),
    ctx.store.del(K.deliveries(sub.id)),
    ctx.store.del(K.state(sub.id)),
  ]);
}

export async function unsubscribe(ctx: Ctx, token: unknown): Promise<Result> {
  const sub = await fromToken(ctx, token, ["unsubscribe", "manage"]);
  // Already gone counts as success: a repeated one-click POST is harmless.
  if (sub) await erase(ctx, sub);
  return { ok: true };
}

export async function requestManageLink(
  ctx: Ctx,
  input: { email: unknown; ip: string },
): Promise<Result> {
  const email = normalizeEmail(input.email);
  if (!email) return fail(400, "Athugaðu netfangið.");
  if (await limited(ctx, "subscribeIp", input.ip))
    return fail(429, "Of margar beiðnir. Reyndu aftur eftir klukkustund.");
  const id = await ctx.store.get<string>(K.email(emailHash(ctx, email))),
    sub = id ? await ctx.store.get<Subscriber>(K.sub(id)) : null;
  // Same response whether or not the address is subscribed.
  if (!sub || (await limited(ctx, "linkEmail", email))) return { ok: true };
  const next = { ...sub, linkVersion: sub.linkVersion + 1 };
  await ctx.store.set(K.sub(sub.id), next);
  const l = links(ctx, next),
    mail = manageLinkEmail(l.manage, false);
  await ctx.mailer.send({
    to: sub.email,
    ...mail,
    headers: unsubscribeHeaders(l.oneClick),
    idempotencyKey: `link-${sub.id}-${next.linkVersion}`,
  });
  return { ok: true };
}
