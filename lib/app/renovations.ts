// Renovation history entered on the website (MASTER_PROMPT §11; D29,
// migration 0017). Signed-in users add claims about a property, extracted
// from a pasted text or entered by hand; they stay unverified (and out of
// filters, maintenance and notifications) until an administrator verifies
// them. Administrators verify, reject or flag claims, add facts from records
// directly and correct a claim by superseding it; nothing is overwritten.
//
// Only the claims and a short evidence excerpt are stored, never the pasted
// text. Every value reaches SQL as a bind parameter.
import { createHash } from "node:crypto";
import type pg from "pg";
import {
  ACTION,
  COMPONENT,
  extractRenovations,
  SCOPE,
  STAGE,
  type Claim,
} from "../listing-renovations";
import { CONFLICT_SQL } from "../renovation-filters";

type Db = pg.Pool | pg.ClientBase;

export const TEXT_MAX = 8000;
export const LABEL_MAX = 80;
export const NOTE_MAX = 300;
export const DAILY_LIMIT = 200; // claims one user may add in 24 hours

// What the pasted or entered information came from.
export const USER_SOURCES = {
  auglysing: "Söluauglýsing",
  astandsskyrsla: "Ástandsskýrsla",
  husfelag: "Fundargerð eða upplýsingar húsfélags",
  eigandi: "Upplýsingar eiganda",
  annad: "Annað",
} as const;
export type UserSource = keyof typeof USER_SOURCES;

// Kinds an administrator records directly (core.renovation_events.source_kind).
export const ADMIN_SOURCES = {
  manual: "Handskráð",
  permit: "Byggingarleyfi",
  inspection: "Ástandsskýrsla",
  historical: "Söguleg heimild",
} as const;
export type AdminSource = keyof typeof ADMIN_SOURCES;

export const REVIEW_STATUS = {
  unverified: "Óstaðfest",
  verified: "Staðfest",
  rejected: "Hafnað",
  conflicting: "Ósamræmi",
} as const;
export type ReviewStatus = keyof typeof REVIEW_STATUS;

export type Result<T> = { ok: true; value: T } | { ok: false; error: string };

const has = <T extends object>(
  m: T,
  k: string,
): k is Extract<keyof T, string> => Object.hasOwn(m, k);

// "2023", "2023-05-14" or "14.5.2023" → ISO date (yyyy-mm-dd) not after
// today; empty → null.
export function parseSourceDate(
  raw: string,
  today = new Date(),
): Result<string | null> {
  const s = raw.trim();
  if (!s) return { ok: true, value: null };
  let y: number, m: number, d: number;
  let r: RegExpExecArray | null;
  if ((r = /^(\d{4})$/u.exec(s))) [y, m, d] = [Number(r[1]), 7, 1];
  else if ((r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/u.exec(s)))
    [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})\.\s?(\d{1,2})\.\s?(\d{4})$/u.exec(s)))
    [y, m, d] = [Number(r[3]), Number(r[2]), Number(r[1])];
  else return { ok: false, error: "Dagsetning heimildar skildist ekki." };
  const date = new Date(Date.UTC(y, m - 1, d));
  if (
    date.getUTCFullYear() !== y ||
    date.getUTCMonth() !== m - 1 ||
    date.getUTCDate() !== d ||
    y < 1900
  )
    return { ok: false, error: "Dagsetning heimildar er ekki gild." };
  if (date.getTime() > today.getTime())
    return {
      ok: false,
      error: "Dagsetning heimildar má ekki vera í framtíðinni.",
    };
  return { ok: true, value: date.toISOString().slice(0, 10) };
}

export function parseText(raw: string): Result<string> {
  const text = raw.normalize("NFC").trim();
  if (text.length < 10)
    return {
      ok: false,
      error: "Settu inn texta, að minnsta kosti eina setningu.",
    };
  if (text.length > TEXT_MAX)
    return {
      ok: false,
      error: `Textinn má vera að hámarki ${TEXT_MAX.toLocaleString("is")} stafir.`,
    };
  return { ok: true, value: text };
}

// Claims worth offering from a text: unconfirmed and cancelled statements are
// kept out (they say nothing usable about the property).
export function previewClaims(text: string, sourceDate: string | null) {
  return extractRenovations(text, sourceDate).filter(
    (c) => c.stage !== "unconfirmed" && c.stage !== "cancelled",
  );
}

export function claimLabel(c: {
  component: string;
  action: string;
  stage: string;
  extent: string;
  scope: string;
  from?: number | null;
  to?: number | null;
  estimated?: boolean;
}) {
  const years =
    c.from && c.to && c.to !== c.from
      ? `${c.from}–${c.to}`
      : (c.to ?? c.from ?? null);
  return [
    `${COMPONENT[c.component as keyof typeof COMPONENT] ?? c.component}: ${ACTION[c.action as keyof typeof ACTION] ?? c.action}`,
    c.extent === "partial" ? "að hluta" : null,
    `(${SCOPE[c.scope as keyof typeof SCOPE] ?? c.scope})`,
    `· ${STAGE[c.stage as keyof typeof STAGE] ?? c.stage}`,
    years ? `· ${years}${c.estimated ? " (áætlað)" : ""}` : null,
  ]
    .filter(Boolean)
    .join(" ");
}

export type ManualInput = {
  component: string;
  action: string;
  stage: string;
  extent: string;
  scope: string;
  yearFrom: string;
  yearTo: string;
};
export type ManualClaim = Omit<Claim, "verified" | "evidence">;

// A hand-entered claim; completed work needs a year no later than this year,
// planned work a year no earlier than ten years ago.
export function parseManualClaim(
  input: ManualInput,
  thisYear = new Date().getUTCFullYear(),
): Result<ManualClaim> {
  const pick = <T extends object>(m: T, v: string, what: string) =>
    has(m, v) ? null : `Veldu ${what}.`;
  const allowedStages = [
    "completed",
    "underway",
    "planned",
    "required",
    "recommended",
    "negated",
  ];
  const problem =
    pick(COMPONENT, input.component, "byggingarhluta") ??
    pick(ACTION, input.action, "tegund verks") ??
    (allowedStages.includes(input.stage) ? null : "Veldu stöðu verks.") ??
    (["full", "partial", "unknown"].includes(input.extent)
      ? null
      : "Veldu umfang.") ??
    pick(SCOPE, input.scope, "hvar verkið var unnið");
  if (problem) return { ok: false, error: problem };
  const year = (s: string): number | null | "bad" => {
    const t = s.trim();
    if (!t) return null;
    if (!/^\d{4}$/u.test(t)) return "bad";
    const n = Number(t);
    return n >= 1850 && n <= thisYear + 10 ? n : "bad";
  };
  let from = year(input.yearFrom),
    to = year(input.yearTo);
  if (from === "bad" || to === "bad")
    return {
      ok: false,
      error: "Ár verður að vera fjórir tölustafir, 1850 eða síðar.",
    };
  if (from === null && to !== null) [from, to] = [to, null];
  if (from !== null && to !== null && to < from) [from, to] = [to, from];
  if (to === from) to = null;
  const last = to ?? from;
  if (input.stage === "completed" && last !== null && last > thisYear)
    return {
      ok: false,
      error: "Lokið verk getur ekki verið dagsett í framtíðinni.",
    };
  if (input.stage === "planned" && last !== null && last < thisYear - 10)
    return { ok: false, error: "Fyrirhugað verk getur ekki verið svo gamalt." };
  return {
    ok: true,
    value: {
      component: input.component as Claim["component"],
      action: input.action as Claim["action"],
      stage: input.stage as Claim["stage"],
      extent: input.extent as Claim["extent"],
      scope: input.scope as Claim["scope"],
      from,
      to,
      estimated: false,
      confidence: "high",
    },
  };
}

export function sourceLabel(kind: string, label: string) {
  const name =
    (USER_SOURCES as Record<string, string>)[kind] ??
    (ADMIN_SOURCES as Record<string, string>)[kind] ??
    "Annað";
  const extra = label.replace(/\s+/gu, " ").trim().slice(0, LABEL_MAX);
  return extra ? `${name}: ${extra}` : name;
}

export type Target = {
  fastnum: string;
  heinum: string | null;
  buildingId: number | null;
  address: string | null;
};

export async function propertyTarget(
  db: Db,
  fastnum: string,
): Promise<Target | null> {
  if (!/^\d{7}$/u.test(fastnum)) return null;
  const r = await db.query<{
    fastnum: string;
    heinum: string | null;
    building_id: number | null;
    address_text: string | null;
  }>(
    "SELECT fastnum, heinum, building_id, address_text FROM core.property_units WHERE fastnum = $1",
    [fastnum],
  );
  const x = r.rows[0];
  return x
    ? {
        fastnum: x.fastnum,
        heinum: x.heinum,
        buildingId: x.building_id === null ? null : Number(x.building_id),
        address: x.address_text,
      }
    : null;
}

async function addedToday(db: Db, userId: number) {
  const r = await db.query<{ n: number }>(
    "SELECT count(*)::int AS n FROM core.renovation_events WHERE submitted_by = $1 AND discovered_at > now() - interval '24 hours'",
    [userId],
  );
  return r.rows[0].n;
}

type Insert = {
  sourceKind: "user" | AdminSource;
  sourceRef: string;
  target: Target;
  claim: ManualClaim & { evidence?: string };
  publishedAt: string | null;
  label: string;
  submittedBy: number;
  verifiedBy: string | null; // set for administrator entries
  supersedes?: number | null;
};

async function insertClaim(db: Db, x: Insert) {
  const c = x.claim;
  const r = await db.query<{ renovation_id: number }>(
    `INSERT INTO core.renovation_events (source_kind, source_ref, fastnum, heinum, building_id, component, action, scope,
       stage, extent, year_from, year_to, estimated, confidence, evidence, published_at, verification_status,
       verified_by, verified_at, submitted_by, source_label, supersedes)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16,
       CASE WHEN $17::text IS NULL THEN 'unverified' ELSE 'verified' END, $17,
       CASE WHEN $17::text IS NULL THEN NULL ELSE now() END, $18, $19, $20)
     ON CONFLICT DO NOTHING RETURNING renovation_id`,
    [
      x.sourceKind,
      x.sourceRef,
      x.target.fastnum,
      x.target.heinum,
      x.target.buildingId,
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
      x.publishedAt,
      x.verifiedBy,
      x.submittedBy,
      x.label,
      x.supersedes ?? null,
    ],
  );
  return r.rows[0]?.renovation_id ?? null;
}

const digest = (s: string) =>
  createHash("sha256").update(s).digest("hex").slice(0, 16);

// Saves the chosen claims of a pasted text (indexes into previewClaims of the
// same text and date, which the server recomputes: the browser's copy of the
// claims is never trusted).
export async function addTextClaims(
  db: Db,
  userId: number,
  fastnum: string,
  input: {
    text: string;
    sourceDate: string;
    source: string;
    label: string;
    picks: number[];
  },
): Promise<Result<{ added: number; skipped: number }>> {
  const target = await propertyTarget(db, fastnum);
  if (!target)
    return { ok: false, error: "Eignin fannst ekki í fasteignaskrá." };
  if (!has(USER_SOURCES, input.source))
    return { ok: false, error: "Veldu hvaðan textinn er." };
  const text = parseText(input.text);
  if (!text.ok) return text;
  const date = parseSourceDate(input.sourceDate);
  if (!date.ok) return date;
  const claims = previewClaims(text.value, date.value);
  const picks = [...new Set(input.picks)].filter(
    (i) => Number.isInteger(i) && i >= 0 && i < claims.length,
  );
  if (!picks.length)
    return { ok: false, error: "Veldu að minnsta kosti eina færslu." };
  if ((await addedToday(db, userId)) + picks.length > DAILY_LIMIT)
    return {
      ok: false,
      error: "Of margar færslur á einum sólarhring; reyndu aftur síðar.",
    };
  const ref = `user:${userId}:text:${digest(text.value)}`;
  let added = 0;
  for (const i of picks) {
    const id = await insertClaim(db, {
      sourceKind: "user",
      sourceRef: ref,
      target,
      claim: claims[i],
      publishedAt: date.value,
      label: sourceLabel(input.source, input.label),
      submittedBy: userId,
      verifiedBy: null,
    });
    if (id !== null) added++;
  }
  return { ok: true, value: { added, skipped: picks.length - added } };
}

export async function addManualClaim(
  db: Db,
  userId: number,
  fastnum: string,
  input: ManualInput & { sourceDate: string; source: string; label: string },
): Promise<Result<number>> {
  const target = await propertyTarget(db, fastnum);
  if (!target)
    return { ok: false, error: "Eignin fannst ekki í fasteignaskrá." };
  if (!has(USER_SOURCES, input.source))
    return { ok: false, error: "Veldu hvaðan upplýsingarnar eru." };
  const claim = parseManualClaim(input);
  if (!claim.ok) return claim;
  const date = parseSourceDate(input.sourceDate);
  if (!date.ok) return date;
  if ((await addedToday(db, userId)) + 1 > DAILY_LIMIT)
    return {
      ok: false,
      error: "Of margar færslur á einum sólarhring; reyndu aftur síðar.",
    };
  const id = await insertClaim(db, {
    sourceKind: "user",
    sourceRef: `user:${userId}:manual:${fastnum}`,
    target,
    claim: claim.value,
    publishedAt: date.value,
    label: sourceLabel(input.source, input.label),
    submittedBy: userId,
    verifiedBy: null,
  });
  return id === null
    ? { ok: false, error: "Þessi færsla er þegar skráð." }
    : { ok: true, value: id };
}

// A user withdraws their own claim while it is unverified.
export async function withdrawClaim(db: Db, userId: number, id: number) {
  const r = await db.query(
    `UPDATE core.renovation_events SET verification_status = 'rejected', verified_by = $3, verified_at = now(),
       review_note = 'Dregið til baka af þeim sem skráði'
     WHERE renovation_id = $1 AND submitted_by = $2 AND source_kind = 'user' AND verification_status = 'unverified'`,
    [id, userId, `user:${userId}`],
  );
  return Boolean(r.rowCount);
}

// ------------------------------------------------------------ administrators

export async function reviewClaim(
  db: Db,
  adminId: number,
  id: number,
  status: string,
  note: string,
): Promise<Result<null>> {
  if (!Number.isInteger(id) || id <= 0)
    return { ok: false, error: "Ógild færsla." };
  if (!has(REVIEW_STATUS, status)) return { ok: false, error: "Óþekkt staða." };
  const r = await db.query(
    `UPDATE core.renovation_events SET verification_status = $2,
       verified_by = CASE WHEN $2 = 'unverified' THEN NULL ELSE $3 END,
       verified_at = CASE WHEN $2 = 'unverified' THEN NULL ELSE now() END,
       review_note = coalesce(nullif($4, ''), review_note)
     WHERE renovation_id = $1`,
    [id, status, `user:${adminId}`, note.trim().slice(0, NOTE_MAX)],
  );
  return r.rowCount
    ? { ok: true, value: null }
    : { ok: false, error: "Færslan fannst ekki." };
}

// An administrator records a fact from a building permit, inspection report
// or other record (verified at once). With `supersedes` it corrects an
// existing claim, which is kept as rejected with a pointer to the correction.
export async function adminAddClaim(
  db: pg.Pool,
  adminId: number,
  fastnum: string,
  input: ManualInput & {
    sourceDate: string;
    source: string;
    label: string;
    supersedes: number | null;
  },
): Promise<Result<number>> {
  const target = await propertyTarget(db, fastnum);
  if (!target)
    return { ok: false, error: "Eignin fannst ekki í fasteignaskrá." };
  if (!has(ADMIN_SOURCES, input.source))
    return { ok: false, error: "Veldu tegund heimildar." };
  const claim = parseManualClaim(input);
  if (!claim.ok) return claim;
  const date = parseSourceDate(input.sourceDate);
  if (!date.ok) return date;
  const client = await db.connect();
  try {
    await client.query("BEGIN");
    if (input.supersedes !== null) {
      const old = await client.query(
        "SELECT 1 FROM core.renovation_events WHERE renovation_id = $1 FOR UPDATE",
        [input.supersedes],
      );
      if (!old.rowCount) {
        await client.query("ROLLBACK");
        return { ok: false, error: "Færslan sem á að leiðrétta fannst ekki." };
      }
    }
    const id = await insertClaim(client, {
      sourceKind: input.source,
      sourceRef: `admin:${fastnum}:${input.supersedes ?? "new"}`,
      target,
      claim: claim.value,
      publishedAt: date.value,
      label: sourceLabel(input.source, input.label),
      submittedBy: adminId,
      verifiedBy: `user:${adminId}`,
      supersedes: input.supersedes,
    });
    if (id === null) {
      await client.query("ROLLBACK");
      return { ok: false, error: "Þessi færsla er þegar skráð." };
    }
    if (input.supersedes !== null)
      await client.query(
        `UPDATE core.renovation_events SET verification_status = 'rejected', verified_by = $2, verified_at = now(),
           review_note = left('Leiðrétt með færslu #' || $3 || coalesce('. ' || review_note, ''), 300)
         WHERE renovation_id = $1`,
        [input.supersedes, `user:${adminId}`, id],
      );
    await client.query("COMMIT");
    return { ok: true, value: id };
  } catch (e) {
    await client.query("ROLLBACK").catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

export type ClaimRow = {
  renovation_id: number;
  source_kind: string;
  source_label: string | null;
  fastnum: string | null;
  address: string | null;
  listing_id: number | null;
  component: string;
  action: string;
  scope: string;
  stage: string;
  extent: string;
  year_from: number | null;
  year_to: number | null;
  estimated: boolean;
  confidence: string;
  evidence: string | null;
  published_at: string | null;
  discovered_at: string;
  verification_status: ReviewStatus;
  verified_by: string | null;
  review_note: string | null;
  supersedes: number | null;
  submitted_email: string | null;
};

export async function claimQueue(
  db: Db,
  opts: {
    status: string;
    source: string;
    limit?: number;
    offset?: number;
    id?: number;
  },
): Promise<ClaimRow[]> {
  const r = await db.query<ClaimRow>(
    `SELECT r.renovation_id, r.source_kind, r.source_label, coalesce(r.fastnum, l.fastnum) AS fastnum,
       coalesce(u.address_text, l.address_text) AS address, r.listing_id, r.component, r.action, r.scope, r.stage,
       r.extent, r.year_from, r.year_to, r.estimated, r.confidence, r.evidence, r.published_at::text,
       r.discovered_at::text, r.verification_status, r.verified_by, r.review_note, r.supersedes, us.email AS submitted_email
     FROM core.renovation_events r
     LEFT JOIN core.listings l ON l.listing_id = r.listing_id
     LEFT JOIN core.property_units u ON u.fastnum = coalesce(r.fastnum, l.fastnum)
     LEFT JOIN app.users us ON us.user_id = r.submitted_by
     WHERE ($1 = 'all' OR r.verification_status = $1) AND ($2 = 'all' OR r.source_kind = $2)
       AND (r.listing_id IS NULL OR NOT l.fixture) AND ($5::bigint IS NULL OR r.renovation_id = $5)
     ORDER BY r.discovered_at DESC, r.renovation_id DESC
     LIMIT $3 OFFSET $4`,
    [
      opts.status,
      opts.source,
      Math.min(opts.limit ?? 50, 200),
      Math.max(0, opts.offset ?? 0),
      opts.id ?? null,
    ],
  );
  return r.rows;
}

export async function claimCounts(db: Db) {
  const r = await db.query<{ status: string; source_kind: string; n: number }>(
    `SELECT verification_status AS status, source_kind, count(*)::int AS n
     FROM core.renovation_events GROUP BY 1, 2`,
  );
  return r.rows;
}

export async function conflicts(db: Db, limit = 100) {
  const r = await db.query<{
    target: string;
    component: string;
    fastnum: string | null;
    ids: number[];
    denied: boolean;
  }>(`${CONFLICT_SQL} ORDER BY target, component LIMIT $1`, [limit]);
  return r.rows;
}
