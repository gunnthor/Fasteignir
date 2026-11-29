import { test } from "node:test";
import assert from "node:assert/strict";
import {
  MAX_VERTICES,
  bbox,
  circleRing,
  contains,
  destination,
  distance,
  formatArea,
  formatDistance,
  ringArea,
  selfIntersects,
  validateGeometry,
  type AreaGeometry,
  type LngLat,
} from "../lib/geo";

const HAGATORG: LngLat = [-21.9566, 64.1453];

test("haversine distance matches known Reykjavík distances", () => {
  // Hallgrímskirkja to Perlan is about 1.3 km.
  const d = distance([-21.9266, 64.1417], [-21.9184, 64.1293]);
  assert.ok(d > 1350 && d < 1500, String(d));
  assert.equal(distance(HAGATORG, HAGATORG), 0);
});

test("destination is the inverse of distance and respects lng/lat order", () => {
  const east = destination(HAGATORG, 90, 1500),
    north = destination(HAGATORG, 0, 1500);
  assert.ok(Math.abs(distance(HAGATORG, east) - 1500) < 0.001);
  assert.ok(east[0] > HAGATORG[0] && Math.abs(east[1] - HAGATORG[1]) < 0.001);
  assert.ok(north[1] > HAGATORG[1] && Math.abs(north[0] - HAGATORG[0]) < 1e-9);
});

test("a point exactly on a circle boundary is inside; just outside is not", () => {
  const circle: AreaGeometry = {
    kind: "circle",
    center: HAGATORG,
    radius: 1500,
  };
  for (const bearing of [0, 45, 90, 180, 270, 333])
    assert.ok(
      contains(circle, destination(HAGATORG, bearing, 1500)),
      String(bearing),
    );
  assert.equal(contains(circle, destination(HAGATORG, 90, 1500.5)), false);
  assert.equal(contains(circle, destination(HAGATORG, 0, 1501)), false);
  assert.ok(contains(circle, HAGATORG));
});

test("circle matching uses geodesic distance, not degrees", () => {
  // At 64°N one degree of longitude is about 48.8 km, one of latitude 111 km.
  const circle: AreaGeometry = {
    kind: "circle",
    center: HAGATORG,
    radius: 2000,
  };
  const pointEast: LngLat = [HAGATORG[0] + 0.04, HAGATORG[1]]; // ~1.95 km
  const pointNorth: LngLat = [HAGATORG[0], HAGATORG[1] + 0.02]; // ~2.22 km
  assert.ok(contains(circle, pointEast));
  assert.equal(contains(circle, pointNorth), false);
});

test("the circle bounding box never excludes a point inside the circle", () => {
  const circle = { kind: "circle" as const, center: HAGATORG, radius: 5000 };
  const [w, s, e, n] = bbox(circle);
  for (let b = 0; b < 360; b += 15) {
    const p = destination(HAGATORG, b, 4999.99);
    assert.ok(p[0] >= w && p[0] <= e && p[1] >= s && p[1] <= n, String(b));
  }
  const ring = circleRing(HAGATORG, 5000, 36);
  assert.equal(ring.length, 37);
  assert.deepEqual(ring[0], ring[36]);
});

test("polygon with many vertices: inside, outside, concave notch and edge", () => {
  // A concave "U" around central Reykjavík (lng, lat).
  const ring: LngLat[] = [
    [-21.96, 64.13],
    [-21.9, 64.13],
    [-21.9, 64.15],
    [-21.915, 64.15],
    [-21.915, 64.138],
    [-21.945, 64.138],
    [-21.945, 64.15],
    [-21.96, 64.15],
  ];
  const area: AreaGeometry = { kind: "polygon", ring };
  assert.ok(contains(area, [-21.93, 64.133])); // bottom of the U
  assert.ok(contains(area, [-21.955, 64.145])); // left arm
  assert.equal(contains(area, [-21.93, 64.145]), false); // inside the notch
  assert.equal(contains(area, [-21.97, 64.14]), false); // outside
  assert.ok(contains(area, [-21.93, 64.13])); // on the bottom edge
  assert.ok(contains(area, [-21.9, 64.13])); // on a vertex
});

test("geometry validation normalizes and rejects invalid shapes", () => {
  const ok = validateGeometry({
    kind: "polygon",
    ring: [
      [-21.96, 64.13],
      [-21.96, 64.13],
      [-21.9, 64.13],
      [-21.9, 64.15],
      [-21.96, 64.13],
    ],
  });
  assert.ok(ok.ok);
  if (ok.ok) assert.equal((ok.geometry as { ring: LngLat[] }).ring.length, 3);
  // Self-intersecting bow tie.
  const bow = validateGeometry({
    kind: "polygon",
    ring: [
      [-21.96, 64.13],
      [-21.9, 64.15],
      [-21.9, 64.13],
      [-21.96, 64.15],
    ],
  });
  assert.equal(bow.ok, false);
  assert.match((bow as { error: string }).error, /skerast/);
  // Too few, too many, outside Iceland, wrong coordinate order.
  assert.equal(
    validateGeometry({
      kind: "polygon",
      ring: [
        [-21.9, 64.1],
        [-21.8, 64.1],
      ],
    }).ok,
    false,
  );
  const many = Array.from({ length: MAX_VERTICES + 5 }, (_, i) =>
    destination(HAGATORG, (360 * i) / (MAX_VERTICES + 5), 800),
  );
  assert.equal(validateGeometry({ kind: "polygon", ring: many }).ok, false);
  assert.equal(
    validateGeometry({ kind: "circle", center: [12.5, 55.7], radius: 1000 }).ok,
    false,
  );
  assert.equal(
    validateGeometry({ kind: "circle", center: [64.14, -21.95], radius: 1000 })
      .ok,
    false,
  );
  assert.equal(
    validateGeometry({ kind: "circle", center: HAGATORG, radius: 50 }).ok,
    false,
  );
  assert.equal(
    validateGeometry({ kind: "circle", center: HAGATORG, radius: 50_000 }).ok,
    false,
  );
  assert.equal(
    validateGeometry({ kind: "circle", center: [NaN, 64], radius: 900 }).ok,
    false,
  );
  assert.equal(validateGeometry({ kind: "square" }).ok, false);
  assert.equal(validateGeometry(null).ok, false);
  const c = validateGeometry({
    kind: "circle",
    center: [-21.95660049, 64.14531111],
    radius: 1499.6,
  });
  assert.deepEqual(c, {
    ok: true,
    geometry: { kind: "circle", center: [-21.9566, 64.145311], radius: 1500 },
  });
});

test("self-intersection and area helpers", () => {
  const square: LngLat[] = [
    [-21.9, 64.1],
    [-21.8, 64.1],
    [-21.8, 64.2],
    [-21.9, 64.2],
  ];
  assert.equal(selfIntersects(square), false);
  // ~4.87 km × 11.1 km ≈ 54 km².
  const a = ringArea(square) / 1e6;
  assert.ok(a > 50 && a < 58, String(a));
  assert.equal(formatDistance(850), "850 m");
  assert.equal(formatDistance(1500), "1,5 km");
  assert.equal(formatDistance(2000), "2 km");
  assert.equal(formatDistance(12_400), "12 km");
  assert.equal(formatArea(4_500), "4.500 m²");
  assert.equal(formatArea(7_068_583), "7,1 km²");
});
