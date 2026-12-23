// Notification preferences (§9, §25; D39, migration 0022): how often each
// watch notifies (immediately, daily or weekly by email, or on the website
// only), which changes it notifies about, an account-wide email switch, and
// the unsubscribe link every notification email carries.
//
// Signed-in functions take the user id from the verified session and filter
// by it. The unsubscribe functions take only the token from the email link:
// it identifies one account and can do nothing but turn its email off.
import type pg from "pg";
import { WATCH_EVENTS, type WatchType } from "./user-data";

export const FREQUENCIES = ["instant", "daily", "weekly", "web"] as const;
export type Frequency = (typeof FREQUENCIES)[number];
export const FREQUENCY_LABEL: Record<Frequency, string> = {
  instant: "Strax í tölvupósti",
  daily: "Daglegt yfirlit",
  weekly: "Vikulegt yfirlit",
  web: "Aðeins á vefnum",
};
export const parseFrequency = (v: unknown, fallback: Frequency = "daily") =>
  FREQUENCIES.includes(v as Frequency) ? (v as Frequency) : fallback;

export const EVENT_LABEL: Record<string, string> = {
  listed: "Ný auglýsing",
  price_changed: "Verðbreyting",
  removed: "Tekin úr auglýsingu",
  relisted: "Auglýst aftur",
  sold_reported: "Seld skv. auglýsanda",
  sold_confirmed: "Sala staðfest í kaupskrá",
  registered_sale: "Nýr þinglýstur kaupsamningur",
  valuation_changed: "Marktæk breyting á áætluðu verði",
  renovation_found: "Nýjar upplýsingar um framkvæmdir",
};

const LISTING_ONLY = [
  "listed",
  "price_changed",
  "removed",
  "relisted",
  "sold_reported",
  "sold_confirmed",
];

// The changes each kind of watch can notify about (lib/notify/jobs.ts).
export function eventsFor(type: WatchType): string[] {
  switch (type) {
    case "property":
      return WATCH_EVENTS;
    case "address":
      return WATCH_EVENTS.filter((e) => e !== "valuation_changed");
    case "search":
    case "listing":
      return LISTING_ONLY;
    default:
      return WATCH_EVENTS.filter(
        (e) => e !== "valuation_changed" && e !== "renovation_found",
      );
  }
}

export async function updateWatch(
  db: pg.Pool,
  userId: number,
  watchId: number,
  change: { frequency: Frequency; events?: string[] },
) {
  if (!FREQUENCIES.includes(change.frequency))
    throw Error("Ógild tíðni tilkynninga.");
  const w = await db.query<{ target_type: WatchType }>(
    "SELECT target_type FROM app.watchlist_items WHERE watch_id = $1 AND user_id = $2",
    [watchId, userId],
  );
  if (!w.rowCount) throw Error("Vöktunin fannst ekki.");
  let events: string[] | null = null;
  if (change.events) {
    const allowed = eventsFor(w.rows[0].target_type);
    if (!change.events.every((e) => allowed.includes(e)))
      throw Error("Óþekkt tegund tilkynningar.");
    if (!change.events.length) throw Error("Veldu minnst eina breytingu.");
    events = allowed.filter((e) => change.events!.includes(e));
  }
  await db.query(
    `UPDATE app.watchlist_items SET frequency = $3, events = coalesce($4::text[], events)
     WHERE watch_id = $1 AND user_id = $2`,
    [watchId, userId, change.frequency, events],
  );
}

export type EmailPreference = {
  email: string;
  emailNotifications: boolean;
  changedAt: string | null;
  changedBy: "account" | "link" | null;
};

export async function emailPreference(
  db: pg.Pool,
  userId: number,
): Promise<EmailPreference | null> {
  const r = await db.query<{
    email: string;
    email_notifications: boolean;
    changed_at: string | null;
    changed_by: "account" | "link" | null;
  }>(
    `SELECT email, email_notifications, email_notifications_changed_at::text AS changed_at,
       email_notifications_changed_by AS changed_by FROM app.users WHERE user_id = $1`,
    [userId],
  );
  const u = r.rows[0];
  return u
    ? {
        email: u.email,
        emailNotifications: u.email_notifications,
        changedAt: u.changed_at,
        changedBy: u.changed_by,
      }
    : null;
}

// Turning email back on starts the digests from now, so the first one does
// not carry everything that piled up while email was off (it stays on the
// website).
export async function setEmailNotifications(
  db: pg.Pool | pg.ClientBase,
  userId: number,
  on: boolean,
  by: "account" | "link",
) {
  const r = await db.query(
    `UPDATE app.users SET email_notifications = $2, email_notifications_changed_at = now(),
       email_notifications_changed_by = $3
     WHERE user_id = $1 AND email_notifications IS DISTINCT FROM $2`,
    [userId, on, by],
  );
  if (on && r.rowCount)
    await db.query(
      `INSERT INTO app.notification_cursors (user_id, last_digest_at) VALUES ($1, now())
       ON CONFLICT (user_id) DO UPDATE SET last_digest_at = greatest(app.notification_cursors.last_digest_at, now())`,
      [userId],
    );
}

// --- Unsubscribe links (no sign-in) ---

const TOKEN = /^[0-9a-f]{64}$/u;

export type UnsubscribeTarget = {
  userId: number;
  // Shown masked: the page is reachable by anyone holding the link.
  maskedEmail: string;
  emailNotifications: boolean;
  watch: { id: number; label: string; frequency: Frequency } | null;
};

export function maskEmail(email: string) {
  const [name, domain = ""] = email.split("@");
  return `${name.slice(0, 1)}${"•".repeat(Math.max(2, Math.min(6, name.length - 1)))}@${domain}`;
}

const WATCH_KIND: Record<WatchType, string> = {
  property: "Eign",
  address: "Staðfang",
  street: "Gata",
  area: "Póstnúmer",
  listing: "Auglýsing",
  search: "Vistuð leit",
};

export async function unsubscribeTarget(
  db: pg.Pool,
  token: string,
  watchId: number | null,
): Promise<UnsubscribeTarget | null> {
  if (!TOKEN.test(token)) return null;
  const u = await db.query<{
    user_id: number;
    email: string;
    email_notifications: boolean;
  }>(
    "SELECT user_id, email, email_notifications FROM app.users WHERE unsubscribe_token = $1 AND status = 'active'",
    [token],
  );
  if (!u.rowCount) return null;
  const user = u.rows[0];
  let watch: UnsubscribeTarget["watch"] = null;
  if (watchId !== null && Number.isSafeInteger(watchId)) {
    // Only a watch of the token's own account.
    const w = await db.query<{
      watch_id: number;
      target_type: WatchType;
      target_key: string;
      label: string | null;
      frequency: Frequency;
    }>(
      "SELECT watch_id, target_type, target_key, label, frequency FROM app.watchlist_items WHERE watch_id = $1 AND user_id = $2",
      [watchId, user.user_id],
    );
    const x = w.rows[0];
    if (x)
      watch = {
        id: Number(x.watch_id),
        label: `${WATCH_KIND[x.target_type]}: ${x.label ?? x.target_key.replace("|", ", ")}`,
        frequency: x.frequency,
      };
  }
  return {
    userId: user.user_id,
    maskedEmail: maskEmail(user.email),
    emailNotifications: user.email_notifications,
    watch,
  };
}

// "watch": that watch keeps notifying on the website only; "all": no
// notification email for the account until it is turned on again on Mínar
// eignir. Returns null for an unknown token.
export async function unsubscribe(
  db: pg.Pool,
  token: string,
  scope: { watchId: number } | "all",
) {
  const target = await unsubscribeTarget(
    db,
    token,
    scope === "all" ? null : scope.watchId,
  );
  if (!target) return null;
  if (scope !== "all") {
    if (!target.watch) return null;
    await db.query(
      "UPDATE app.watchlist_items SET frequency = 'web' WHERE watch_id = $1 AND user_id = $2",
      [target.watch.id, target.userId],
    );
    return { ...target, watch: { ...target.watch, frequency: "web" as const } };
  }
  await setEmailNotifications(db, target.userId, false, "link");
  return { ...target, emailNotifications: false };
}
