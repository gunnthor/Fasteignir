// Geodesic helpers for monitoring areas (Eignavakt). Isomorphic and shared by the
// map, the API validation and the alert matcher, so a point that is drawn inside
// an area is matched by exactly the same rule on the server.
//
// Coordinates are GeoJSON order: [longitude, latitude] in WGS84 degrees.
// Distances use the haversine formula on a sphere of the IUGG mean radius; over
// the few kilometres of a monitoring circle in Iceland its error against the
// WGS84 ellipsoid is well under 0.5%, far below address-point accuracy.
import booleanPointInPolygon from "@turf/boolean-point-in-polygon";

export type LngLat = [number, number];
export type CircleArea = { kind: "circle"; center: LngLat; radius: number };
// An open ring: the first vertex is not repeated at the end.
export type PolygonArea = { kind: "polygon"; ring: LngLat[] };
export type AreaGeometry = CircleArea | PolygonArea;
export type Bbox = [west: number, south: number, east: number, north: number];

export const EARTH_RADIUS = 6371008.8;
// Iceland with its coastal waters; anything outside is rejected.
export const ICELAND: Bbox = [-25, 63, -12.5, 67];
export const MIN_RADIUS = 100;
export const MAX_RADIUS = 30_000;
export const MAX_VERTICES = 100;
// Largest allowed distance between any vertex and the polygon's first vertex.
export const MAX_POLYGON_EXTENT = 60_000;
// Boundary points count as inside; this absorbs floating-point noise (1 cm).
export const BOUNDARY_TOLERANCE = 0.01;

const rad = (d: number) => (d * Math.PI) / 180,
  deg = (r: number) => (r * 180) / Math.PI;

export function distance(a: LngLat, b: LngLat) {
  const dLat = rad(b[1] - a[1]),
    dLng = rad(b[0] - a[0]),
    h =
      Math.sin(dLat / 2) ** 2 +
      Math.cos(rad(a[1])) * Math.cos(rad(b[1])) * Math.sin(dLng / 2) ** 2;
  return 2 * EARTH_RADIUS * Math.asin(Math.min(1, Math.sqrt(h)));
}

// The point reached from `origin` after `meters` along the initial bearing.
export function destination(
  origin: LngLat,
  bearing: number,
  meters: number,
): LngLat {
  const d = meters / EARTH_RADIUS,
    b = rad(bearing),
    lat1 = rad(origin[1]),
    lng1 = rad(origin[0]),
    lat2 = Math.asin(
      Math.sin(lat1) * Math.cos(d) + Math.cos(lat1) * Math.sin(d) * Math.cos(b),
    ),
    lng2 =
      lng1 +
      Math.atan2(
        Math.sin(b) * Math.sin(d) * Math.cos(lat1),
        Math.cos(d) - Math.sin(lat1) * Math.sin(lat2),
      );
  return [deg(lng2), deg(lat2)];
}

// A closed ring approximating the geodesic circle, for drawing only; matching
// always uses the exact centre and radius.
export function circleRing(center: LngLat, radius: number, steps = 72) {
  const ring: LngLat[] = [];
  for (let i = 0; i < steps; i++)
    ring.push(destination(center, (360 * i) / steps, radius));
  ring.push(ring[0]);
  return ring;
}

export function closedRing(ring: LngLat[]): LngLat[] {
  return ring.length ? [...ring, ring[0]] : [];
}

export function bbox(area: AreaGeometry): Bbox {
  if (area.kind === "circle") {
    const [lng, lat] = area.center,
      dLat = deg(area.radius / EARTH_RADIUS),
      dLng = dLat / Math.max(0.01, Math.cos(rad(lat)));
    // A hair larger than the circle so the prefilter never excludes a match.
    return [
      lng - dLng * 1.001,
      lat - dLat * 1.001,
      lng + dLng * 1.001,
      lat + dLat * 1.001,
    ];
  }
  let w = Infinity,
    s = Infinity,
    e = -Infinity,
    n = -Infinity;
  for (const [x, y] of area.ring) {
    w = Math.min(w, x);
    s = Math.min(s, y);
    e = Math.max(e, x);
    n = Math.max(n, y);
  }
  return [w, s, e, n];
}

export const inBbox = (p: LngLat, [w, s, e, n]: Bbox) =>
  p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n;

// Whether a point lies inside (or on the edge of) a monitoring area.
export function contains(area: AreaGeometry, point: LngLat) {
  if (!inBbox(point, bbox(area))) return false;
  if (area.kind === "circle")
    return distance(area.center, point) <= area.radius + BOUNDARY_TOLERANCE;
  return booleanPointInPolygon(point, {
    type: "Polygon",
    coordinates: [closedRing(area.ring)],
  });
}

// Spherical polygon area in square metres (for display and sanity limits).
export function ringArea(ring: LngLat[]) {
  if (ring.length < 3) return 0;
  let total = 0;
  for (let i = 0; i < ring.length; i++) {
    const [x1, y1] = ring[i],
      [x2, y2] = ring[(i + 1) % ring.length];
    total += rad(x2 - x1) * (2 + Math.sin(rad(y1)) + Math.sin(rad(y2)));
  }
  return Math.abs((total * EARTH_RADIUS * EARTH_RADIUS) / 2);
}

export function areaSize(area: AreaGeometry) {
  return area.kind === "circle"
    ? Math.PI * area.radius ** 2
    : ringArea(area.ring);
}

// Proper intersection of segments ab and cd (shared endpoints do not count).
function crosses(a: LngLat, b: LngLat, c: LngLat, d: LngLat) {
  const o = (p: LngLat, q: LngLat, r: LngLat) =>
    Math.sign((q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]));
  const o1 = o(a, b, c),
    o2 = o(a, b, d),
    o3 = o(c, d, a),
    o4 = o(c, d, b);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

export function selfIntersects(ring: LngLat[]) {
  const n = ring.length;
  for (let i = 0; i < n; i++)
    for (let j = i + 2; j < n; j++) {
      // Adjacent edges (including last–first) share a vertex.
      if (i === 0 && j === n - 1) continue;
      if (crosses(ring[i], ring[(i + 1) % n], ring[j], ring[(j + 1) % n]))
        return true;
    }
  return false;
}

const round6 = (n: number) => Math.round(n * 1e6) / 1e6;
const isCoord = (v: unknown): v is LngLat =>
  Array.isArray(v) &&
  v.length === 2 &&
  v.every((n) => typeof n === "number" && Number.isFinite(n));

export type GeometryResult =
  { ok: true; geometry: AreaGeometry } | { ok: false; error: string };

// Validates untrusted geometry (from the browser or storage) and returns a
// normalized copy: coordinates rounded to 6 decimals (about 10 cm), polygon
// rings opened and stripped of repeated vertices.
export function validateGeometry(raw: unknown): GeometryResult {
  if (!raw || typeof raw !== "object")
    return { ok: false, error: "Svæði vantar." };
  const g = raw as Record<string, unknown>;
  const inIceland = (p: LngLat) => inBbox(p, ICELAND);
  if (g.kind === "circle") {
    if (!isCoord(g.center) || typeof g.radius !== "number")
      return { ok: false, error: "Hringinn vantar miðju eða radíus." };
    const center: LngLat = [round6(g.center[0]), round6(g.center[1])],
      radius = Math.round(g.radius);
    if (!inIceland(center))
      return { ok: false, error: "Miðja hringsins er utan Íslands." };
    if (!(radius >= MIN_RADIUS && radius <= MAX_RADIUS))
      return {
        ok: false,
        error: `Radíus þarf að vera á bilinu ${MIN_RADIUS} m til ${MAX_RADIUS / 1000} km.`,
      };
    return { ok: true, geometry: { kind: "circle", center, radius } };
  }
  if (g.kind === "polygon") {
    if (!Array.isArray(g.ring) || g.ring.length > MAX_VERTICES + 1)
      return {
        ok: false,
        error: `Svæði má mest hafa ${MAX_VERTICES} hornpunkta.`,
      };
    if (!g.ring.every(isCoord))
      return { ok: false, error: "Ógild hnit í svæði." };
    let ring = (g.ring as LngLat[]).map(
      ([x, y]) => [round6(x), round6(y)] as LngLat,
    );
    ring = ring.filter(
      (p, i) => i === 0 || p[0] !== ring[i - 1][0] || p[1] !== ring[i - 1][1],
    );
    if (
      ring.length > 1 &&
      ring[0][0] === ring.at(-1)![0] &&
      ring[0][1] === ring.at(-1)![1]
    )
      ring.pop();
    if (ring.length < 3)
      return { ok: false, error: "Svæði þarf a.m.k. þrjá hornpunkta." };
    if (ring.length > MAX_VERTICES)
      return {
        ok: false,
        error: `Svæði má mest hafa ${MAX_VERTICES} hornpunkta.`,
      };
    if (!ring.every(inIceland))
      return { ok: false, error: "Svæðið nær út fyrir Ísland." };
    if (ring.some((p) => distance(ring[0], p) > MAX_POLYGON_EXTENT))
      return {
        ok: false,
        error: `Svæðið er of stórt (mest ${MAX_POLYGON_EXTENT / 1000} km á breidd).`,
      };
    if (selfIntersects(ring))
      return {
        ok: false,
        error: "Línur svæðisins mega ekki skerast. Færðu hornpunktana.",
      };
    if (ringArea(ring) < 2_000)
      return { ok: false, error: "Svæðið er of lítið." };
    return { ok: true, geometry: { kind: "polygon", ring } };
  }
  return { ok: false, error: "Óþekkt tegund svæðis." };
}

// "850 m", "1,5 km", "12 km".
export function formatDistance(meters: number) {
  if (meters < 1000) return `${Math.round(meters / 10) * 10} m`;
  const km = meters / 1000;
  return `${(km < 10 ? km.toFixed(1) : String(Math.round(km))).replace(".", ",").replace(",0", "")} km`;
}

// "0,6 km²", "12 km²", "4.500 m²".
export function formatArea(m2: number) {
  if (m2 < 100_000)
    return `${String(Math.round(m2 / 100) * 100).replace(/\B(?=(\d{3})+(?!\d))/g, ".")} m²`;
  const km2 = m2 / 1e6;
  return `${(km2 < 10 ? km2.toFixed(1) : String(Math.round(km2))).replace(".", ",").replace(",0", "")} km²`;
}
