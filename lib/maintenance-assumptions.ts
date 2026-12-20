// Service-life assumptions for the maintenance planner (Viðhaldsskuld).
//
// These ranges are GENERAL ASSUMPTIONS, not verified Icelandic figures: no
// open Icelandic service-life table was found (docs/MAINTENANCE_MODEL.md). They
// are deliberately wide, are shown with their basis next to every use, and only
// fill empty fields when the user asks. An administrator can replace any of
// them (core.maintenance_assumptions), e.g. with a figure from a named source.
// Costs are never assumed: the user enters prices or quotes.
import type { Component } from "./listing-renovations";

export type Assumption = {
  component: string;
  min: number;
  typical: number;
  max: number;
  basis: "assumption" | "verified";
  source: string;
  note?: string;
};

export const DEFAULT_SOURCE =
  "Almenn forsenda Fasteignar, ekki staðfest íslensk heimild";

// [component, min, typical, max, note?]
const DEFAULTS: [string, number, number, number, string?][] = [
  [
    "Þakklæðning",
    30,
    40,
    60,
    "Bárujárn; ending ræðst af málningu og festingum",
  ],
  ["Þakvirki", 50, 70, 100],
  ["Þakpappi", 20, 30, 40],
  ["Þakeinangrun", 30, 40, 60],
  ["Þakrennur", 20, 30, 40],
  ["Niðurföll", 20, 30, 40],
  ["Flasningar", 20, 30, 40],
  ["Þakkantar", 20, 30, 40],
  ["Sprungur", 8, 12, 20, "Sprunguviðgerðir endast skemur á veðurhlið"],
  ["Plötuskil", 10, 15, 25],
  ["Steypuviðgerðir", 10, 15, 25],
  ["Múrhúð", 30, 40, 60],
  ["Málun utanhúss", 6, 10, 15, "Styttri ending við sjávarsíðu og á veðurhlið"],
  ["Utanhússklæðning", 30, 40, 60],
  ["Dren", 30, 40, 60],
  ["Gluggakarmar", 30, 40, 60, "Timburgluggar; viðhald hefur mikil áhrif"],
  ["Gler", 20, 25, 35, "Einangrunargler; móða milli glerja bendir til leka"],
  ["Gluggaþéttingar", 10, 15, 20],
  ["Útihurðir", 25, 30, 40],
  ["Svalahurðir", 25, 30, 40],
  ["Vatnsvörn svala", 15, 20, 30],
  ["Svalagólf", 15, 20, 30],
  ["Svalahandrið", 25, 35, 50],
  [
    "Kaldavatnslagnir",
    30,
    40,
    60,
    "Galvaniseruð rör; plastlagnir endast lengur",
  ],
  ["Heitavatnslagnir", 30, 40, 60],
  ["Skolplagnir", 40, 50, 70],
  ["Frárennslislagnir", 40, 50, 70],
  ["Hitalagnir", 40, 50, 70],
  ["Ofnar", 40, 50, 70],
  ["Raflagnir", 40, 50, 70],
  ["Rafmagnstöflur", 25, 35, 50],
  ["Lýsing í sameign", 15, 20, 30],
  ["Baðherbergi", 20, 30, 40],
  ["Eldhús", 20, 25, 35],
  ["Gólfefni", 15, 25, 35],
  ["Innihurðir", 25, 35, 50],
  ["Loftræsting", 20, 25, 35],
  ["Stigagangur", 10, 15, 20, "Málun og gólfefni í sameign"],
  ["Lyfta", 20, 30, 40],
];

export const DEFAULT_ASSUMPTIONS: Assumption[] = DEFAULTS.map(
  ([component, min, typical, max, note]) => ({
    component,
    min,
    typical,
    max,
    basis: "assumption",
    source: DEFAULT_SOURCE,
    ...(note ? { note } : {}),
  }),
);

// Overrides (from the database) replace defaults one component at a time.
export function mergeAssumptions(overrides: Assumption[]): Assumption[] {
  const byName = new Map(DEFAULT_ASSUMPTIONS.map((a) => [a.component, a]));
  for (const o of overrides) {
    if (!(o.min <= o.typical && o.typical <= o.max && o.min >= 1)) continue;
    byName.set(o.component, o);
  }
  return [...byName.values()];
}

// Which renovation-history components tell us when a planner component was
// last replaced. Only exact correspondences: "Gler" never fills window
// frames, painting never fills a roof covering (docs/RENOVATION_EXTRACTION.md).
export const RENOVATION_TO_PLANNER: Partial<Record<Component, string[]>> = {
  covering: ["Þakklæðning"],
  glass: ["Gler"],
  windows: ["Gluggakarmar", "Gler"],
  supply: ["Kaldavatnslagnir", "Heitavatnslagnir"],
  sewer: ["Skolplagnir", "Frárennslislagnir"],
  drainage: ["Dren"],
  rendering: ["Múrhúð"],
  cracks: ["Sprungur"],
  balconies: ["Vatnsvörn svala"],
  wiring: ["Raflagnir"],
  kitchen: ["Eldhús"],
  bathroom: ["Baðherbergi"],
  radiators: ["Ofnar"],
  heating: ["Hitalagnir"],
};
