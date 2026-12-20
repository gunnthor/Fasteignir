// Formatting for administration pages: Icelandic dates with time (UTC = Icelandic time).
import { numberIS } from "../format";

const MONTHS = [
  "janúar",
  "febrúar",
  "mars",
  "apríl",
  "maí",
  "júní",
  "júlí",
  "ágúst",
  "september",
  "október",
  "nóvember",
  "desember",
];

export function dateTime(v: string | Date | null | undefined) {
  if (!v) return "—";
  const d = new Date(v);
  if (!Number.isFinite(+d)) return "—";
  const hh = String(d.getUTCHours()).padStart(2, "0"),
    mm = String(d.getUTCMinutes()).padStart(2, "0");
  return `${d.getUTCDate()}. ${MONTHS[d.getUTCMonth()]} ${d.getUTCFullYear()} kl. ${hh}:${mm}`;
}

export function duration(ms: number | null | undefined) {
  if (ms == null) return "—";
  if (ms < 1000) return `${ms} ms`;
  const s = ms / 1000;
  return s < 120 ? `${numberIS(s, 1)} s` : `${numberIS(s / 60, 1)} mín.`;
}

export const STATUS_LABEL: Record<string, string> = {
  succeeded: "Tókst",
  failed: "Mistókst",
  running: "Í gangi",
  skipped: "Sleppt",
  cancelled: "Hætt við",
  locked: "Læst",
  pending: "Í biðröð",
  started: "Hafin",
  done: "Lokið",
};
export const FREQUENCY_LABEL: Record<string, string> = {
  every_3h: "Á 3 klst. fresti",
  daily: "Daglega",
  weekly: "Vikulega",
  monthly: "Mánaðarlega",
  on_demand: "Eftir þörfum",
};
export const CLASSIFICATION_LABEL: Record<string, string> = {
  verified_working: "Staðfest og virkar",
  registration: "Krefst skráningar",
  api_key: "Krefst lykils",
  paid: "Gjaldskyld",
  further_investigation: "Þarf frekari athugun",
  unavailable: "Ekki aðgengileg",
  restricted: "Takmörkuð",
};
