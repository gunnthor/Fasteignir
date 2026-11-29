// Browser-side persistence for monitoring areas and the link to a verified
// Eignavakt. Drafts live only in this browser until the user saves and verifies
// an email address; alerts never depend on this storage.
//
// localStorage keys:
//   fasteign.watchDrafts  { v: 1, areas: WatchArea[] }
//   fasteign.eignavakt    { v: 1, token, email }  (management link for this device)
import { MAX_AREAS, validateArea, type WatchArea } from "./watch";

export const DRAFTS_KEY = "fasteign.watchDrafts";
export const LINK_KEY = "fasteign.eignavakt";

const read = (key: string) => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
};
const write = (key: string, value: unknown) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {}
};

// Invalid entries are dropped rather than breaking the page.
export function parseDrafts(raw: unknown, now: string): WatchArea[] {
  if (!raw || typeof raw !== "object" || (raw as { v?: unknown }).v !== 1)
    return [];
  const areas = (raw as { areas?: unknown }).areas;
  if (!Array.isArray(areas)) return [];
  const out: WatchArea[] = [];
  for (const a of areas.slice(0, MAX_AREAS)) {
    const r = validateArea(a, now);
    if (r.ok && !out.some((o) => o.id === r.area.id)) out.push(r.area);
  }
  return out;
}

export const loadDrafts = () =>
  parseDrafts(read(DRAFTS_KEY), new Date().toISOString());
export const saveDrafts = (areas: WatchArea[]) =>
  write(DRAFTS_KEY, areas.length ? { v: 1, areas } : null);

export type DeviceLink = { token: string; email: string };
export function loadLink(): DeviceLink | null {
  const raw = read(LINK_KEY);
  return raw?.v === 1 &&
    typeof raw.token === "string" &&
    typeof raw.email === "string"
    ? { token: raw.token, email: raw.email }
    : null;
}
export const saveLink = (link: DeviceLink | null) =>
  write(LINK_KEY, link ? { v: 1, ...link } : null);
