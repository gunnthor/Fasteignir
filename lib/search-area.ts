// Search areas in URLs (/auglysingar `svaedi`, saved searches): pure and
// isomorphic, so the map can build the same parameter the server parses.
import { validateGeometry, type AreaGeometry, type LngLat } from "./geo";

// Search areas travel in the URL as "c:lng,lat,radius" or
// "p:lng,lat;lng,lat;…" (5 decimals, about 1 m). Polygons in a search have
// at most MAX_SEARCH_VERTICES corners so a saved search stays short.
export const MAX_SEARCH_VERTICES = 40;
const r5 = (n: number) => String(Math.round(n * 1e5) / 1e5);
export function areaParam(g: AreaGeometry) {
  return g.kind === "circle"
    ? `c:${r5(g.center[0])},${r5(g.center[1])},${g.radius}`
    : `p:${g.ring.map(([x, y]) => `${r5(x)},${r5(y)}`).join(";")}`;
}
export function parseAreaParam(raw: string): AreaGeometry | null {
  const nums = (s: string) => s.split(",").map((x) => Number(x));
  let g: unknown = null;
  if (/^c:-?[\d.]+,-?[\d.]+,\d+$/u.test(raw)) {
    const [x, y, r] = nums(raw.slice(2));
    g = { kind: "circle", center: [x, y], radius: r };
  } else if (/^p:(-?[\d.]+,-?[\d.]+;){2,}-?[\d.]+,-?[\d.]+$/u.test(raw)) {
    const ring = raw
      .slice(2)
      .split(";")
      .map((pt) => nums(pt) as LngLat);
    if (ring.length > MAX_SEARCH_VERTICES) return null;
    g = { kind: "polygon", ring };
  }
  const v = validateGeometry(g);
  if (!v.ok) return null;
  // Round as the URL does, so parsing a serialized area gives the same key.
  const back = parseLoose(areaParam(v.geometry));
  return back;
}
// The serialized form parsed without further rounding.
function parseLoose(raw: string): AreaGeometry {
  const nums = (s: string) => s.split(",").map((x) => Number(x));
  if (raw.startsWith("c:")) {
    const [x, y, r] = nums(raw.slice(2));
    return { kind: "circle", center: [x, y], radius: r };
  }
  return {
    kind: "polygon",
    ring: raw
      .slice(2)
      .split(";")
      .map((pt) => nums(pt) as LngLat),
  };
}
