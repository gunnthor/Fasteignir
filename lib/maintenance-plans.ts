// Saved maintenance worksheets: validation of the stored JSON and helpers
// that turn register data into planner inputs. Pure; no database access.
//
// A plan keeps the user's raw input strings, including unfinished edits, so
// it reopens exactly as it was left. Validation therefore checks shape and
// size only; the numbers are validated by forecast() when the plan is shown.
import {
  MAX_PROJECTS,
  MAX_UNITS,
  allocateKr,
  allocations,
  conditions,
  newBuilding,
  newProject,
  type Building,
  type Project,
  type Scenario,
} from "./maintenance";

export const PLAN_VERSION = 1;
export const MAX_SCENARIOS = 3;
export const MAX_PLANS_PER_USER = 50;

export type PlanInputs = {
  version: typeof PLAN_VERSION;
  building: Building;
  // Unit names from the register ("0101 · Prófunargata 5"), parallel to shares.
  labels: string[];
  scenarios: Scenario[];
};

function fail(message: string): never {
  throw Error(message);
}
const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === "object" && v !== null && !Array.isArray(v);

function str(v: unknown, max: number, what: string) {
  if (v === undefined) return undefined;
  if (typeof v !== "string" || v.length > max) fail(`Ógilt gildi: ${what}.`);
  return v;
}
function strings(v: unknown, max: number, length: number, what: string) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > length) fail(`Ógilt gildi: ${what}.`);
  return v.map((x) => str(x ?? "", max, what) as string);
}
function booleans(v: unknown, length: number, what: string) {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > length) fail(`Ógilt gildi: ${what}.`);
  return v.map((x) => x === true);
}

function parseBuilding(v: unknown): Building {
  if (!isRecord(v)) fail("Upplýsingar um húsið vantar.");
  const b = newBuilding();
  for (const key of ["units", "fund", "monthly", "growth", "reserve"] as const)
    b[key] = str(v[key], 24, key) ?? b[key];
  b.owned = strings(v.owned, 24, MAX_UNITS, "eignarhlutföll");
  b.common = strings(v.common, 24, MAX_UNITS, "hlutföll í sameign");
  return b;
}

function parseProject(v: unknown): Project {
  if (!isRecord(v)) fail("Ógilt verk í áætlun.");
  const p = newProject();
  const out: Record<string, unknown> = { ...p };
  for (const [key, initial] of Object.entries(p)) {
    const value = v[key];
    if (value === undefined) continue;
    if (typeof initial === "boolean") out[key] = value === true;
    else if (typeof initial === "string") out[key] = str(value, 140, key);
    else if (key === "selected")
      out[key] = booleans(value, MAX_UNITS, "valdar íbúðir");
    else if (key === "custom")
      out[key] = strings(value, 24, MAX_UNITS, "sérstök hlutföll");
  }
  if (!(String(out.condition) in conditions)) out.condition = "unknown";
  if (!(String(out.allocation) in allocations)) out.allocation = "equal";
  return out as Project;
}

// Accepts the client's JSON (or a stored row) and returns only known fields.
export function parsePlanInputs(value: unknown): PlanInputs {
  if (!isRecord(value)) fail("Áætlunin er ekki á réttu formi.");
  if (value.version !== PLAN_VERSION) fail("Óþekkt útgáfa áætlunar.");
  const scenarios = value.scenarios;
  if (
    !Array.isArray(scenarios) ||
    scenarios.length < 1 ||
    scenarios.length > MAX_SCENARIOS
  )
    fail(`Áætlun þarf að hafa 1 til ${MAX_SCENARIOS} leiðir.`);
  return {
    version: PLAN_VERSION,
    building: parseBuilding(value.building),
    labels: strings(value.labels, 80, MAX_UNITS, "heiti íbúða"),
    scenarios: scenarios.map((s, i) => {
      if (!isRecord(s)) fail(`Leið ${i + 1} er ógild.`);
      const projects = s.projects;
      if (
        !Array.isArray(projects) ||
        projects.length < 1 ||
        projects.length > MAX_PROJECTS
      )
        fail(`Leið ${i + 1} þarf að hafa 1 til ${MAX_PROJECTS} verk.`);
      return {
        name: str(s.name, 48, "heiti leiðar") ?? "",
        projects: projects.map(parseProject),
      };
    }),
  };
}

export function parsePlanName(raw: string) {
  const name = raw.trim().replace(/\s+/gu, " ");
  if (!name) fail("Gefðu áætluninni heiti.");
  if (name.length > 80) fail("Heiti má vera í mesta lagi 80 stafir.");
  return name;
}

// Register facts handed to the planner (lib/app/maintenance.ts registerFacts).
export type PlannerRegister = {
  builtYear: number | null;
  units: {
    fastnum: string;
    label: string;
    area: number | null;
    type: string | null;
  }[];
  years: {
    component: string;
    year: number;
    source: string;
    verified: boolean;
  }[];
};

// Index value for a month ("YYYY-MM") and the latest month, as planner
// strings with a decimal comma.
export function indexPair(series: [string, number][], month: string) {
  if (!series.length || !/^\d{4}-\d{2}$/u.test(month)) return null;
  const from = series.find(([m]) => m === month);
  const [latestMonth, latest] = series[series.length - 1];
  if (!from || month > latestMonth) return null;
  // The planner accepts at most three decimals.
  const fmt = (v: number) => String(Number(v.toFixed(3))).replace(".", ",");
  return { from: fmt(from[1]), to: fmt(latest), latestMonth };
}

// Ownership shares in proportion to registered floor area, as percentage
// strings with at most four decimals that add up to exactly 100 % (Hamilton's
// method, like the payments). This is an approximation: the legal shares are
// in the building's eignaskiptayfirlýsing, which is not open data.
export function areaShares(areas: number[]): string[] | null {
  if (!areas.length || areas.some((a) => !(a > 0) || !Number.isFinite(a)))
    return null;
  const weights = areas.map((a) => Math.round(a * 100));
  return allocateKr(1_000_000, weights).map((n) => {
    const whole = Math.floor(n / 10_000);
    const fraction = String(n % 10_000)
      .padStart(4, "0")
      .replace(/0+$/u, "");
    return fraction ? `${whole},${fraction}` : String(whole);
  });
}
