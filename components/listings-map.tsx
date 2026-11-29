"use client";
// Map of advertised listings with monitoring areas. Listings are one clustered
// GeoJSON source (not React markers); price pills and cluster counts are HTML
// markers only for what is rendered, because the raster base style has no
// glyphs for symbol layers. Areas are drawn and edited with plain MapLibre
// events: drag handles disable map panning while held, so editing a circle on a
// phone never moves the map by accident.
import { useEffect, useRef, useState, type RefObject } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import {
  MAX_RADIUS,
  MAX_VERTICES,
  MIN_RADIUS,
  circleRing,
  closedRing,
  destination,
  distance,
  formatDistance,
  validateGeometry,
  bbox as areaBbox,
  type AreaGeometry,
  type Bbox,
  type LngLat,
} from "@/lib/geo";
import type { PublicListing } from "@/lib/listing-api";
import type { WatchArea } from "@/lib/watch";

export type MapApi = {
  center(): LngLat;
  // About a fifth of the visible width, for a default circle radius.
  suggestedRadius(): number;
  fitArea(g: AreaGeometry): void;
  focus(at: LngLat): void;
  finishPolygon(): void;
  undoVertex(): void;
};

type Props = {
  listings: PublicListing[];
  selected: string | null;
  hovered: string | null;
  onSelect: (key: string | null, group?: string[]) => void;
  onBounds: (b: Bbox) => void;
  areas: WatchArea[];
  activeArea: string | null;
  onActivateArea: (id: string) => void;
  drawMode: "circle" | "polygon" | null;
  onDrawn: (g: AreaGeometry) => void;
  onAreaGeometry: (id: string, g: AreaGeometry) => void;
  onDraftVertices: (n: number) => void;
  onMessage: (text: string) => void;
  // Pixels of map covered by floating panels, excluded from the visible bounds.
  cover: { right: number; bottom: number; top: number; left: number };
  apiRef: RefObject<MapApi | null>;
};

const CLUSTER_MAX_ZOOM = 14;
const EMPTY: GeoJSON.FeatureCollection = {
  type: "FeatureCollection",
  features: [],
};
const mkr = (n: number) =>
  `${(n / 1e6).toFixed(n >= 1e8 ? 0 : 1).replace(".", ",")} m.`;

function listingFeatures(listings: PublicListing[]) {
  const groups = new Map<string, string[]>();
  for (const l of listings) {
    if (!l.location) continue;
    const k = l.location.coordinates.join(",");
    groups.set(k, [...(groups.get(k) ?? []), l.key]);
  }
  const features: GeoJSON.Feature[] = [];
  for (const l of listings) {
    if (!l.location) continue;
    const point = l.location.coordinates.join(","),
      group = groups.get(point)!;
    // One feature per address point; the first listing represents the stack.
    if (group[0] !== l.key) continue;
    features.push({
      type: "Feature",
      geometry: { type: "Point", coordinates: l.location.coordinates },
      properties: {
        key: l.key,
        point,
        stack: group.length,
        price: l.price ?? -1,
        approx: l.location.precision === "approximate" ? 1 : 0,
        reserved: l.status === "reserved" ? 1 : 0,
      },
    });
  }
  return {
    collection: {
      type: "FeatureCollection",
      features,
    } as GeoJSON.FeatureCollection,
    groups,
  };
}

function ring(g: AreaGeometry) {
  return g.kind === "circle"
    ? circleRing(g.center, g.radius)
    : closedRing(g.ring);
}

function handles(g: AreaGeometry): GeoJSON.Feature[] {
  const point = (
    coordinates: LngLat,
    role: string,
    index = 0,
  ): GeoJSON.Feature => ({
    type: "Feature",
    geometry: { type: "Point", coordinates },
    properties: { role, index },
  });
  if (g.kind === "circle")
    return [
      point(g.center, "center"),
      point(destination(g.center, 90, g.radius), "edge"),
    ];
  const out = g.ring.map((p, i) => point(p, "vertex", i));
  if (g.ring.length < MAX_VERTICES)
    g.ring.forEach((p, i) => {
      const q = g.ring[(i + 1) % g.ring.length];
      out.push(point([(p[0] + q[0]) / 2, (p[1] + q[1]) / 2], "mid", i));
    });
  return out;
}

export default function ListingsMap(props: Props) {
  const container = useRef<HTMLDivElement>(null),
    map = useRef<maplibregl.Map | null>(null),
    [ready, setReady] = useState(false),
    [error, setError] = useState(""),
    // Latest props for event handlers registered once.
    live = useRef(props),
    groups = useRef(new Map<string, string[]>()),
    // Geometry being dragged (not yet committed to the parent).
    dragging = useRef<{
      id: string;
      geometry: AreaGeometry;
      role: string;
      index: number;
    } | null>(null),
    drawing = useRef<{
      center: LngLat;
      radius: number;
      start: { x: number; y: number };
    } | null>(null),
    draft = useRef<LngLat[]>([]),
    radiusLabel = useRef<maplibregl.Marker | null>(null);
  live.current = props;

  function areaCollection(): GeoJSON.FeatureCollection {
    const { areas, activeArea } = live.current,
      drag = dragging.current;
    return {
      type: "FeatureCollection",
      features: areas.map((a) => ({
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [ring(drag?.id === a.id ? drag.geometry : a.geometry)],
        },
        properties: {
          id: a.id,
          color: a.color,
          enabled: a.enabled ? 1 : 0,
          active: a.id === activeArea ? 1 : 0,
        },
      })),
    };
  }

  function activeGeometry() {
    const { areas, activeArea, drawMode } = live.current;
    if (drawMode) return null;
    const drag = dragging.current;
    if (drag) return drag.geometry;
    return areas.find((a) => a.id === activeArea)?.geometry ?? null;
  }

  function refreshAreas() {
    const m = map.current;
    if (!m?.getSource("ls-areas")) return;
    (m.getSource("ls-areas") as GeoJSONSource).setData(areaCollection());
    const g = activeGeometry();
    (m.getSource("ls-handles") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: g ? handles(g) : [],
    });
    const color =
      live.current.areas.find((a) => a.id === live.current.activeArea)?.color ??
      "#2e715c";
    m.setPaintProperty("ls-handles", "circle-stroke-color", color);
    // Live radius readout for the active circle.
    if (g?.kind === "circle") {
      const at = destination(g.center, 90, g.radius);
      if (!radiusLabel.current) {
        const el = document.createElement("span");
        el.className = "ls-radius-label";
        radiusLabel.current = new maplibregl.Marker({
          element: el,
          offset: [0, -26],
        });
      }
      radiusLabel.current.getElement().textContent = `${formatDistance(g.radius)}`;
      radiusLabel.current.setLngLat(at).addTo(m);
    } else radiusLabel.current?.remove();
  }

  function refreshDraft(cursor?: LngLat) {
    const m = map.current;
    if (!m?.getSource("ls-draft")) return;
    const features: GeoJSON.Feature[] = [];
    const c = drawing.current;
    if (c && c.radius > 0)
      features.push({
        type: "Feature",
        geometry: {
          type: "Polygon",
          coordinates: [circleRing(c.center, c.radius)],
        },
        properties: {},
      });
    const pts = draft.current;
    if (pts.length) {
      const line = cursor ? [...pts, cursor] : pts;
      if (line.length > 1)
        features.push({
          type: "Feature",
          geometry: { type: "LineString", coordinates: line },
          properties: {},
        });
      pts.forEach((p, i) =>
        features.push({
          type: "Feature",
          geometry: { type: "Point", coordinates: p },
          properties: { first: i === 0 ? 1 : 0 },
        }),
      );
    }
    (m.getSource("ls-draft") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features,
    });
  }

  function finishPolygon() {
    const pts = draft.current;
    if (pts.length < 3) {
      live.current.onMessage("Svæði þarf a.m.k. þrjá hornpunkta.");
      return;
    }
    const v = validateGeometry({ kind: "polygon", ring: pts });
    if (!v.ok) {
      live.current.onMessage(v.error);
      return;
    }
    draft.current = [];
    live.current.onDraftVertices(0);
    refreshDraft();
    live.current.onDrawn(v.geometry);
  }

  // Bounds of the part of the map not covered by panels.
  function visibleBounds(m: maplibregl.Map): Bbox {
    const { cover } = live.current,
      canvas = m.getCanvas(),
      w = canvas.clientWidth,
      h = canvas.clientHeight,
      nw = m.unproject([
        Math.min(cover.left, w - 40),
        Math.min(cover.top, h - 40),
      ]),
      se = m.unproject([
        Math.max(w - cover.right, 40),
        Math.max(h - cover.bottom, 40),
      ]);
    return [nw.lng, se.lat, se.lng, nw.lat];
  }

  useEffect(() => {
    if (!container.current) return;
    let m: maplibregl.Map;
    const markers = new Map<string, maplibregl.Marker>(),
      labels = new Map<string, maplibregl.Marker>(),
      coarse = matchMedia("(pointer: coarse)").matches;
    try {
      maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
      m = new maplibregl.Map({
        container: container.current,
        center: [-21.9, 64.125],
        zoom: window.innerWidth < 600 ? 10.3 : 11.2,
        minZoom: 6,
        maxZoom: 18,
        style: process.env.NEXT_PUBLIC_MAP_STYLE_URL || {
          version: 8,
          sources: {
            osm: {
              type: "raster",
              tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
              tileSize: 256,
              attribution:
                '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a>',
            },
          },
          layers: [
            {
              id: "base",
              type: "raster",
              source: "osm",
              paint: { "raster-saturation": -0.85, "raster-opacity": 0.78 },
            },
          ],
        },
        attributionControl: false,
      });
    } catch {
      setError("Vafrinn styður ekki kortabirtingu. Notaðu listann.");
      return;
    }
    map.current = m;
    m.addControl(
      new maplibregl.AttributionControl({ compact: true }),
      "bottom-left",
    );
    m.addControl(
      new maplibregl.NavigationControl({ showCompass: false }),
      "bottom-right",
    );
    m.on("error", (e) => {
      console.warn("MapLibre:", e.error?.message);
      setError(
        "Ekki tókst að hlaða öllum kortagögnum. Listinn er áfram aðgengilegur.",
      );
    });

    // Price pills and cluster counts for rendered features only.
    let pending = 0;
    function updateMarkers() {
      pending = 0;
      if (!m.getSource("ls-listings") || !m.isSourceLoaded("ls-listings"))
        return;
      const seen = new Set<string>(),
        { selected, hovered } = live.current;
      for (const f of m.querySourceFeatures("ls-listings")) {
        const at = (f.geometry as GeoJSON.Point).coordinates as LngLat,
          p = f.properties;
        if (p.point_count) {
          const key = `c:${p.cluster_id}:${p.point_count}:${at.join(",")}`;
          if (seen.has(key)) continue;
          seen.add(key);
          if (!labels.has(key)) {
            const el = document.createElement("span");
            el.className = "cluster-count";
            el.textContent = String(p.point_count);
            labels.set(
              key,
              new maplibregl.Marker({ element: el }).setLngLat(at).addTo(m),
            );
          }
          continue;
        }
        const key = String(p.key);
        if (seen.has(key)) continue;
        seen.add(key);
        let marker = markers.get(key);
        if (!marker) {
          const el = document.createElement("div");
          el.className = "ls-pill";
          el.setAttribute("aria-hidden", "true");
          el.dataset.key = key;
          el.textContent =
            Number(p.stack) > 1
              ? `${p.stack} eignir`
              : Number(p.price) > 0
                ? mkr(Number(p.price))
                : "Án verðs";
          if (Number(p.approx)) {
            el.classList.add("approx");
            el.title = "Staðsetning áætluð";
          }
          if (Number(p.reserved)) el.classList.add("reserved");
          el.addEventListener("click", (e) => {
            e.stopPropagation();
            live.current.onSelect(key, groups.current.get(String(p.point)));
          });
          marker = new maplibregl.Marker({
            element: el,
            anchor: "bottom",
            offset: [0, -6],
          })
            .setLngLat(at)
            .addTo(m);
          markers.set(key, marker);
        }
        const el = marker.getElement(),
          group = groups.current.get(String(p.point)) ?? [key];
        el.classList.toggle("active", group.includes(selected ?? ""));
        el.classList.toggle("hover", group.includes(hovered ?? ""));
      }
      for (const [key, marker] of markers)
        if (!seen.has(key)) {
          marker.remove();
          markers.delete(key);
        }
      for (const [key, marker] of labels)
        if (!seen.has(key)) {
          marker.remove();
          labels.delete(key);
        }
    }
    const schedule = () => {
      if (!pending) pending = window.setTimeout(updateMarkers, 60);
    };
    (m as maplibregl.Map & { __updateMarkers?: () => void }).__updateMarkers =
      updateMarkers;

    m.on("load", () => {
      m.addSource("ls-areas", { type: "geojson", data: EMPTY });
      m.addLayer({
        id: "ls-area-fill",
        type: "fill",
        source: "ls-areas",
        paint: {
          "fill-color": ["get", "color"],
          "fill-opacity": [
            "case",
            ["==", ["get", "enabled"], 0],
            0.03,
            ["==", ["get", "active"], 1],
            0.16,
            0.08,
          ],
        },
      });
      m.addLayer({
        id: "ls-area-line",
        type: "line",
        source: "ls-areas",
        filter: ["==", ["get", "enabled"], 1],
        paint: {
          "line-color": ["get", "color"],
          "line-width": ["case", ["==", ["get", "active"], 1], 3.5, 2.2],
        },
      });
      m.addLayer({
        id: "ls-area-line-off",
        type: "line",
        source: "ls-areas",
        filter: ["==", ["get", "enabled"], 0],
        paint: {
          "line-color": ["get", "color"],
          "line-width": 2,
          "line-dasharray": [2, 2],
          "line-opacity": 0.7,
        },
      });
      // Wide invisible outline: clicking near an edge selects the area.
      m.addLayer({
        id: "ls-area-hit",
        type: "line",
        source: "ls-areas",
        paint: {
          "line-color": "#000",
          "line-width": coarse ? 22 : 14,
          "line-opacity": 0,
        },
      });

      m.addSource("ls-listings", {
        type: "geojson",
        data: EMPTY,
        cluster: true,
        clusterRadius: 48,
        clusterMaxZoom: CLUSTER_MAX_ZOOM,
      });
      m.addLayer({
        id: "ls-clusters",
        type: "circle",
        source: "ls-listings",
        filter: ["has", "point_count"],
        paint: {
          "circle-color": "#235c4e",
          "circle-radius": [
            "step",
            ["get", "point_count"],
            16,
            20,
            21,
            100,
            27,
          ],
          "circle-stroke-width": 3,
          "circle-stroke-color": "#ffffff",
        },
      });
      m.addLayer({
        id: "ls-points",
        type: "circle",
        source: "ls-listings",
        filter: ["!", ["has", "point_count"]],
        paint: {
          "circle-color": [
            "case",
            ["==", ["get", "reserved"], 1],
            "#7d8a84",
            "#235c4e",
          ],
          "circle-radius": 5,
          "circle-stroke-width": 2,
          "circle-stroke-color": "#fff",
        },
      });

      m.addSource("ls-draft", { type: "geojson", data: EMPTY });
      m.addLayer({
        id: "ls-draft-fill",
        type: "fill",
        source: "ls-draft",
        filter: ["==", ["geometry-type"], "Polygon"],
        paint: { "fill-color": "#2e715c", "fill-opacity": 0.12 },
      });
      m.addLayer({
        id: "ls-draft-line",
        type: "line",
        source: "ls-draft",
        filter: ["!=", ["geometry-type"], "Point"],
        paint: {
          "line-color": "#2e715c",
          "line-width": 2.5,
          "line-dasharray": [2, 1],
        },
      });
      m.addLayer({
        id: "ls-draft-points",
        type: "circle",
        source: "ls-draft",
        filter: ["==", ["geometry-type"], "Point"],
        paint: {
          "circle-radius": [
            "case",
            ["==", ["get", "first"], 1],
            coarse ? 11 : 8,
            coarse ? 8 : 6,
          ],
          "circle-color": "#fff",
          "circle-stroke-color": "#2e715c",
          "circle-stroke-width": 3,
        },
      });

      m.addSource("ls-handles", { type: "geojson", data: EMPTY });
      m.addLayer({
        id: "ls-handles",
        type: "circle",
        source: "ls-handles",
        paint: {
          "circle-radius": [
            "case",
            ["==", ["get", "role"], "mid"],
            coarse ? 7 : 5,
            coarse ? 11 : 8,
          ],
          "circle-color": "#fff",
          "circle-opacity": ["case", ["==", ["get", "role"], "mid"], 0.85, 1],
          "circle-stroke-color": "#2e715c",
          "circle-stroke-width": 3,
        },
      });
      // Generous invisible touch targets around each handle.
      m.addLayer({
        id: "ls-handles-hit",
        type: "circle",
        source: "ls-handles",
        paint: { "circle-radius": coarse ? 24 : 13, "circle-opacity": 0 },
      });
      setReady(true);
    });

    m.on("render", schedule);
    m.on("moveend", () => live.current.onBounds(visibleBounds(m)));
    m.on("load", () => live.current.onBounds(visibleBounds(m)));

    // --- Selection ----------------------------------------------------------
    m.on("click", (e) => {
      const p = live.current;
      if (p.drawMode === "polygon") {
        const pts = draft.current,
          px = e.point;
        if (pts.length >= 3) {
          const first = m.project(pts[0]);
          if (Math.hypot(first.x - px.x, first.y - px.y) < (coarse ? 24 : 14)) {
            finishPolygon();
            return;
          }
        }
        draft.current = [...pts, [e.lngLat.lng, e.lngLat.lat]];
        p.onDraftVertices(draft.current.length);
        refreshDraft();
        if (draft.current.length >= MAX_VERTICES) finishPolygon();
        return;
      }
      if (p.drawMode) return;
      const hit = m.queryRenderedFeatures(e.point, {
        layers: ["ls-clusters", "ls-points"],
      })[0];
      if (hit?.properties?.point_count) {
        (m.getSource("ls-listings") as GeoJSONSource)
          .getClusterExpansionZoom(Number(hit.properties.cluster_id))
          .then((zoom) =>
            m.easeTo({
              center: (hit.geometry as GeoJSON.Point).coordinates as LngLat,
              zoom,
            }),
          );
        return;
      }
      if (hit) {
        p.onSelect(
          String(hit.properties.key),
          groups.current.get(String(hit.properties.point)),
        );
        return;
      }
      const area = m.queryRenderedFeatures(e.point, {
        layers: ["ls-area-hit"],
      })[0];
      if (area) {
        p.onActivateArea(String(area.properties.id));
        return;
      }
      p.onSelect(null);
    });
    m.on("dblclick", (e) => {
      if (live.current.drawMode === "polygon") {
        e.preventDefault();
        // The second click of a double click already added a vertex; drop it.
        draft.current = draft.current.slice(0, -1);
        finishPolygon();
      }
    });
    for (const layer of [
      "ls-clusters",
      "ls-points",
      "ls-area-hit",
      "ls-handles-hit",
    ]) {
      m.on("mouseenter", layer, () => {
        if (!live.current.drawMode)
          m.getCanvas().style.cursor =
            layer === "ls-handles-hit" ? "grab" : "pointer";
      });
      m.on("mouseleave", layer, () => {
        if (!live.current.drawMode) m.getCanvas().style.cursor = "";
      });
    }

    // --- Circle drawing and handle dragging ---------------------------------
    type Down = maplibregl.MapMouseEvent | maplibregl.MapTouchEvent;
    const pointerCount = (e: Down) =>
      "points" in e ? (e as maplibregl.MapTouchEvent).points.length : 1;
    function start(e: Down) {
      const p = live.current;
      if (pointerCount(e) !== 1) return;
      if (
        "originalEvent" in e &&
        e.originalEvent instanceof MouseEvent &&
        e.originalEvent.button !== 0
      )
        return;
      if (p.drawMode === "circle") {
        e.preventDefault();
        drawing.current = {
          center: [e.lngLat.lng, e.lngLat.lat],
          radius: 0,
          start: { x: e.point.x, y: e.point.y },
        };
        return;
      }
      if (p.drawMode || !p.activeArea) return;
      const h = m.queryRenderedFeatures(e.point, {
        layers: ["ls-handles-hit"],
      })[0];
      const area = p.areas.find((a) => a.id === p.activeArea);
      if (!h || !area) return;
      e.preventDefault();
      m.dragPan.disable();
      let geometry = area.geometry,
        role = String(h.properties.role),
        index = Number(h.properties.index);
      // Dragging a midpoint inserts a vertex there.
      if (role === "mid" && geometry.kind === "polygon") {
        const ringCopy = [...geometry.ring];
        ringCopy.splice(index + 1, 0, [e.lngLat.lng, e.lngLat.lat]);
        geometry = { kind: "polygon", ring: ringCopy };
        role = "vertex";
        index = index + 1;
      }
      dragging.current = { id: area.id, geometry, role, index };
      m.getCanvas().style.cursor = "grabbing";
      refreshAreas();
    }
    function move(e: Down) {
      const at: LngLat = [e.lngLat.lng, e.lngLat.lat];
      if (drawing.current) {
        e.preventDefault();
        drawing.current.radius = Math.min(
          MAX_RADIUS,
          distance(drawing.current.center, at),
        );
        refreshDraft();
        if (!radiusLabel.current) {
          const el = document.createElement("span");
          el.className = "ls-radius-label";
          radiusLabel.current = new maplibregl.Marker({
            element: el,
            offset: [0, -26],
          });
        }
        radiusLabel.current.getElement().textContent = formatDistance(
          Math.max(MIN_RADIUS, drawing.current.radius),
        );
        radiusLabel.current.setLngLat(at).addTo(m);
        return;
      }
      if (live.current.drawMode === "polygon" && draft.current.length) {
        refreshDraft(at);
        return;
      }
      const d = dragging.current;
      if (!d) return;
      e.preventDefault();
      const g = d.geometry;
      if (g.kind === "circle")
        d.geometry =
          d.role === "center"
            ? { ...g, center: at }
            : {
                ...g,
                radius: Math.min(
                  MAX_RADIUS,
                  Math.max(MIN_RADIUS, distance(g.center, at)),
                ),
              };
      else {
        const ringCopy = [...g.ring];
        ringCopy[d.index] = at;
        d.geometry = { kind: "polygon", ring: ringCopy };
      }
      refreshAreas();
    }
    function end(e: Down) {
      const c = drawing.current;
      if (c) {
        drawing.current = null;
        refreshDraft();
        radiusLabel.current?.remove();
        // A tap (no drag) places a circle sized to the current view.
        const moved =
          Math.hypot(e.point.x - c.start.x, e.point.y - c.start.y) > 12;
        const radius = moved
          ? Math.max(MIN_RADIUS, Math.round(c.radius / 10) * 10)
          : api.suggestedRadius();
        live.current.onDrawn({ kind: "circle", center: c.center, radius });
        return;
      }
      const d = dragging.current;
      if (!d) return;
      dragging.current = null;
      m.dragPan.enable();
      m.getCanvas().style.cursor = "";
      const v = validateGeometry(d.geometry);
      if (v.ok) live.current.onAreaGeometry(d.id, v.geometry);
      else live.current.onMessage(v.error);
      refreshAreas();
    }
    m.on("mousedown", start);
    m.on("touchstart", start);
    m.on("mousemove", move);
    m.on("touchmove", move);
    m.on("mouseup", end);
    m.on("touchend", end);
    // Double-clicking a polygon vertex removes it.
    m.on("dblclick", "ls-handles-hit", (e) => {
      const p = live.current,
        f = e.features?.[0],
        area = p.areas.find((a) => a.id === p.activeArea);
      if (
        !f ||
        !area ||
        area.geometry.kind !== "polygon" ||
        f.properties.role !== "vertex"
      )
        return;
      e.preventDefault();
      if (area.geometry.ring.length <= 3) {
        p.onMessage("Svæði þarf a.m.k. þrjá hornpunkta.");
        return;
      }
      const ringCopy = area.geometry.ring.filter(
        (_, i) => i !== Number(f.properties.index),
      );
      const v = validateGeometry({ kind: "polygon", ring: ringCopy });
      if (v.ok) p.onAreaGeometry(area.id, v.geometry);
      else p.onMessage(v.error);
    });

    const api: MapApi = {
      center: () => {
        const c = m.getCenter();
        return [c.lng, c.lat];
      },
      suggestedRadius: () => {
        const b = visibleBounds(m),
          width = distance(
            [b[0], (b[1] + b[3]) / 2],
            [b[2], (b[1] + b[3]) / 2],
          );
        return Math.min(
          MAX_RADIUS,
          Math.max(300, Math.round(width / 5 / 50) * 50),
        );
      },
      fitArea: (g) => {
        const [w, s, e, n] = areaBbox(g),
          { cover } = live.current;
        m.fitBounds(
          [
            [w, s],
            [e, n],
          ],
          {
            padding: {
              top: cover.top + 40,
              bottom: cover.bottom + 40,
              left: cover.left + 40,
              right: cover.right + 40,
            },
            maxZoom: 15,
            duration: matchMedia("(prefers-reduced-motion: reduce)").matches
              ? 0
              : 500,
          },
        );
      },
      // Brings a listing into the uncovered part of the map, zoomed past the
      // cluster level so its own price pill is shown.
      focus: (at) => {
        const [w, s, e, n] = visibleBounds(m),
          { cover } = live.current;
        if (
          at[0] < w ||
          at[0] > e ||
          at[1] < s ||
          at[1] > n ||
          m.getZoom() < CLUSTER_MAX_ZOOM + 1
        )
          m.easeTo({
            center: at,
            zoom: Math.max(m.getZoom(), CLUSTER_MAX_ZOOM + 1),
            padding: cover,
            duration: matchMedia("(prefers-reduced-motion: reduce)").matches
              ? 0
              : 400,
          });
      },
      finishPolygon,
      undoVertex: () => {
        draft.current = draft.current.slice(0, -1);
        live.current.onDraftVertices(draft.current.length);
        refreshDraft();
      },
    };
    props.apiRef.current = api;

    return () => {
      props.apiRef.current = null;
      for (const mk of [...markers.values(), ...labels.values()]) mk.remove();
      m.remove();
      map.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Listings data.
  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    const { collection, groups: g } = listingFeatures(props.listings);
    groups.current = g;
    (m.getSource("ls-listings") as GeoJSONSource).setData(collection);
  }, [ready, props.listings]);

  // Selection and hover restyle existing pills.
  useEffect(() => {
    const m = map.current as
      (maplibregl.Map & { __updateMarkers?: () => void }) | null;
    if (ready) m?.__updateMarkers?.();
  }, [ready, props.selected, props.hovered]);

  // Areas and handles.
  useEffect(() => {
    if (ready) refreshAreas();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, props.areas, props.activeArea, props.drawMode]);

  // Drawing mode: circles need the map to stay still under the finger.
  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    const canvas = m.getCanvas();
    if (props.drawMode === "circle") m.dragPan.disable();
    else if (!dragging.current) m.dragPan.enable();
    if (props.drawMode === "polygon") m.doubleClickZoom.disable();
    else m.doubleClickZoom.enable();
    canvas.style.cursor = props.drawMode ? "crosshair" : "";
    if (!props.drawMode) {
      draft.current = [];
      drawing.current = null;
      refreshDraft();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, props.drawMode]);

  // Panels opening or closing change the visible part of the map.
  useEffect(() => {
    const m = map.current;
    if (ready && m) props.onBounds(visibleBounds(m));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    ready,
    props.cover.right,
    props.cover.bottom,
    props.cover.left,
    props.cover.top,
  ]);

  return (
    <>
      <div
        ref={container}
        className="ls-map-canvas"
        role="region"
        aria-label="Kort af eignum til sölu og vaktarsvæðum"
        data-ready={ready ? "1" : "0"}
        data-draw={props.drawMode ?? ""}
      />
      {error && (
        <div className="map-error" role="status">
          {error}
        </div>
      )}
    </>
  );
}
