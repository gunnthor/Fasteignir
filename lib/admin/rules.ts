// Validation rules for the administration pages (Kerfisstillingar,
// Gagnalindir). Pure functions: the server actions and the worker CLI use
// them, and tests/admin-rules.test.ts covers them without a database.
import { numberIS } from "../format";
import { DEFAULT_ASSUMPTIONS } from "../maintenance-assumptions";

// ---------------------------------------------------------- settings ----

// How each ops.system_settings key is read (lib/etl/listings/match.ts,
// lib/etl/listings/sync.ts, lib/notify/jobs.ts): numbers are cast with
// value::text::numeric or ::int, so they must be stored as bare JSON numbers;
// the email switch is compared with value::text = 'true'.
export type SettingSpec =
  | {
      kind: "number" | "integer";
      label: string;
      min: number;
      max: number;
      digits?: number;
      unit?: string;
      readBy: string;
    }
  | { kind: "boolean"; label: string; readBy: string };

export const SETTINGS: Record<string, SettingSpec> = {
  "matching.auto_accept_threshold": {
    kind: "number",
    label: "Lágmarksvissa fyrir sjálfvirka tengingu",
    // Below 0,5 a coin toss would merge listings into properties.
    min: 0.5,
    max: 1,
    digits: 2,
    readBy: "Tenging auglýsinga við eignir (listings_sync, listings_rematch)",
  },
  "listings.removal_grace_hours": {
    kind: "integer",
    label: "Biðtími áður en horfin auglýsing telst tekin úr sölu",
    min: 1,
    max: 720,
    unit: "klst.",
    readBy: "Samstilling auglýsinga (listings_sync)",
  },
  "listings.removal_grace_runs": {
    kind: "integer",
    label: "Heppnaðar keyrslur án auglýsingar áður en hún telst tekin úr sölu",
    min: 1,
    max: 50,
    unit: "keyrslur",
    readBy: "Samstilling auglýsinga (listings_sync)",
  },
  "notifications.max_per_watch_per_run": {
    kind: "integer",
    label: "Hámark tilkynninga á vöktun í hverri keyrslu",
    min: 1,
    max: 500,
    readBy: "Tilkynningar (notifications_generate)",
  },
  "notifications.email_enabled": {
    kind: "boolean",
    label: "Senda tölvupóst í raun",
    readBy:
      "Póstsending (notifications_send); þarf líka NOTIFY_EMAIL_LIVE=1 og póstþjónustu",
  },
};

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

// Icelandic input uses a decimal comma and may group thousands with dots
// ("1.000"); a single dot followed by other than three digits is a decimal.
export function parseNumberIS(raw: string): number | null {
  let s = raw.trim().replace(/\s+/gu, "");
  if (!s) return null;
  if (s.includes(",")) s = s.replace(/\./gu, "").replace(",", ".");
  else if (/^-?\d{1,3}(\.\d{3})+$/u.test(s)) s = s.replace(/\./gu, "");
  if (!/^-?\d+(\.\d+)?$/u.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) ? n : null;
}

// Validates a value typed into the settings form. Unknown keys (added by a
// later migration without a rule here) keep the JSON type they already have.
export function parseSetting(
  key: string,
  raw: string,
  current: unknown,
): Parsed<number | boolean | string> {
  const spec = SETTINGS[key];
  const text = raw.trim();
  if (spec?.kind === "boolean" || (!spec && typeof current === "boolean")) {
    if (["true", "1", "já", "on"].includes(text.toLowerCase()))
      return { ok: true, value: true };
    if (["false", "0", "nei", "off", ""].includes(text.toLowerCase()))
      return { ok: true, value: false };
    return { ok: false, error: "Gildið þarf að vera já eða nei." };
  }
  if (spec || typeof current === "number") {
    const n = parseNumberIS(text);
    if (n === null) return { ok: false, error: "Gildið þarf að vera tala." };
    if (!spec) return { ok: true, value: n };
    if (spec.kind === "integer" && !Number.isInteger(n))
      return { ok: false, error: "Gildið þarf að vera heil tala." };
    if (n < spec.min || n > spec.max)
      return {
        ok: false,
        error: `Gildið þarf að vera á bilinu ${numberIS(spec.min, spec.digits ?? 0)}–${numberIS(spec.max, spec.digits ?? 0)}.`,
      };
    const digits = spec.digits ?? 0;
    const rounded = Number(n.toFixed(digits));
    if (rounded !== n)
      return {
        ok: false,
        error: `Mest ${digits} aukastafir.`,
      };
    return { ok: true, value: n };
  }
  if (typeof current === "string") {
    if (text.length > 500)
      return { ok: false, error: "Gildið má mest vera 500 stafir." };
    return { ok: true, value: text };
  }
  return {
    ok: false,
    error: "Þessari stillingu er ekki hægt að breyta hér.",
  };
}

export function formatSetting(key: string, value: unknown) {
  const spec = SETTINGS[key];
  if (typeof value === "boolean") return value ? "Já" : "Nei";
  if (typeof value === "number") {
    const digits = spec && spec.kind !== "boolean" ? (spec.digits ?? 0) : 4;
    const unit = spec && spec.kind !== "boolean" ? spec.unit : undefined;
    return `${numberIS(value, digits)}${unit ? ` ${unit}` : ""}`;
  }
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

// The value shown in the input: decimal comma, no grouping.
export function inputValue(value: unknown) {
  if (typeof value === "number") return String(value).replace(".", ",");
  if (typeof value === "boolean") return value ? "true" : "false";
  if (typeof value === "string") return value;
  return JSON.stringify(value);
}

// ------------------------------------------------------ job schedules ----

// The worker's systemd timers run these groups (deploy/worker/*.timer);
// on_demand jobs run only when requested.
export const FREQUENCIES = [
  "every_3h",
  "daily",
  "weekly",
  "monthly",
  "on_demand",
] as const;
export type Frequency = (typeof FREQUENCIES)[number];

export type JobEdit = {
  enabled: boolean;
  frequency: Frequency;
  timeoutSeconds: number;
  maxAttempts: number;
};

export const TIMEOUT_MINUTES = { min: 1, max: 1440 };
export const MAX_ATTEMPTS = { min: 1, max: 10 };

export function parseJobEdit(input: {
  enabled: string | null;
  frequency: string;
  timeoutMinutes: string;
  maxAttempts: string;
}): Parsed<JobEdit> {
  if (!(FREQUENCIES as readonly string[]).includes(input.frequency))
    return { ok: false, error: "Óþekkt tíðni." };
  const minutes = parseNumberIS(input.timeoutMinutes);
  if (
    minutes === null ||
    !Number.isInteger(minutes) ||
    minutes < TIMEOUT_MINUTES.min ||
    minutes > TIMEOUT_MINUTES.max
  )
    return {
      ok: false,
      error: `Tímamörk þurfa að vera heil tala á bilinu ${TIMEOUT_MINUTES.min}–${numberIS(TIMEOUT_MINUTES.max)} mínútur.`,
    };
  const attempts = parseNumberIS(input.maxAttempts);
  if (
    attempts === null ||
    !Number.isInteger(attempts) ||
    attempts < MAX_ATTEMPTS.min ||
    attempts > MAX_ATTEMPTS.max
  )
    return {
      ok: false,
      error: `Tilraunir þurfa að vera á bilinu ${MAX_ATTEMPTS.min}–${MAX_ATTEMPTS.max}.`,
    };
  return {
    ok: true,
    value: {
      enabled: input.enabled === "1" || input.enabled === "on",
      frequency: input.frequency as Frequency,
      timeoutSeconds: minutes * 60,
      maxAttempts: attempts,
    },
  };
}

// --------------------------------------------------------- freshness ----

const INTERVAL_HOURS: Record<string, number> = {
  every_3h: 3,
  daily: 24,
  weekly: 24 * 7,
  monthly: 24 * 31,
};

export type Freshness = {
  state: "fresh" | "stale" | "never" | "unscheduled";
  ageHours: number | null;
};

// A source is fresh when it was checked within twice its shortest scheduled
// interval (one missed run is tolerated, two are not).
export function freshness(
  lastCheckedAt: string | null,
  frequencies: string[],
  now = new Date(),
): Freshness {
  const ageHours = lastCheckedAt
    ? Math.max(0, (now.getTime() - Date.parse(lastCheckedAt)) / 3_600_000)
    : null;
  const intervals = frequencies
    .map((f) => INTERVAL_HOURS[f])
    .filter((h): h is number => h !== undefined);
  if (!intervals.length) return { state: "unscheduled", ageHours };
  if (ageHours === null) return { state: "never", ageHours };
  return {
    state: ageHours <= 2 * Math.min(...intervals) ? "fresh" : "stale",
    ageHours,
  };
}

export const FRESHNESS_LABEL: Record<Freshness["state"], string> = {
  fresh: "Ferskt",
  stale: "Úrelt",
  never: "Aldrei sótt",
  unscheduled: "Ekki á áætlun",
};

export function age(hours: number | null) {
  if (hours === null) return "—";
  if (hours < 1) return "innan klukkustundar";
  if (hours < 48) return `fyrir ${numberIS(Math.floor(hours))} klst.`;
  return `fyrir ${numberIS(Math.floor(hours / 24))} dögum`;
}

// ------------------------------------------------------- data sources ----

// Sources classified unavailable or restricted are never fetched
// (docs/DATA_SOURCES.md), so the dashboard refuses to enable them.
export const ENABLE_BLOCKED = ["restricted", "unavailable"];
export function enableProblem(classification: string, enabled: boolean) {
  return enabled && ENABLE_BLOCKED.includes(classification)
    ? "Ekki má virkja gagnalind sem er flokkuð takmörkuð eða ekki aðgengileg."
    : null;
}

// Maintenance service-life overrides. Components must be ones with a
// default (the admin page lists those); a "verified" basis requires a named source.
export type AssumptionEdit = {
  component: string;
  min: number;
  typical: number;
  max: number;
  basis: "assumption" | "verified";
  source: string;
  note: string | null;
};
export function parseAssumption(input: {
  component: string;
  min: string;
  typical: string;
  max: string;
  basis: string;
  source: string;
  note: string;
}): Parsed<AssumptionEdit> {
  const known = new Set(DEFAULT_ASSUMPTIONS.map((a) => a.component));
  if (!known.has(input.component))
    return { ok: false, error: "Óþekktur byggingarhluti." };
  const years = [input.min, input.typical, input.max].map((v) =>
    /^\d{1,3}$/u.test(v.trim()) ? Number(v.trim()) : NaN,
  );
  if (years.some((y) => !(y >= 1 && y <= 200)))
    return {
      ok: false,
      error: "Ending þarf að vera heil tala frá 1 til 200 ára.",
    };
  const [min, typical, max] = years;
  if (!(min <= typical && typical <= max))
    return { ok: false, error: "Minnsta ≤ dæmigerð ≤ mesta ending." };
  const basis = input.basis === "verified" ? "verified" : "assumption";
  const source = input.source.trim();
  if (!source || source.length > 200)
    return { ok: false, error: "Tilgreindu heimild (mest 200 stafir)." };
  const note = input.note.trim();
  if (note.length > 500)
    return { ok: false, error: "Athugasemd má mest vera 500 stafir." };
  return {
    ok: true,
    value: {
      component: input.component,
      min,
      typical,
      max,
      basis,
      source,
      note: note || null,
    },
  };
}
