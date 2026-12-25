"use client";
import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import type { GeoJSONSource } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import { money, num, ppm, percent } from "@/lib/format";
import {
  bbox as areaBbox,
  circleRing,
  closedRing,
  type AreaGeometry,
  type LngLat,
} from "@/lib/geo";
import { LISTING_SOURCE } from "@/lib/listings";

export type Bounds = [west: number, south: number, east: number, north: number];
export type ListingPoint = GeoJSON.Feature<
  GeoJSON.Point,
  {
    id: string;
    address: string;
    place: string;
    category: string;
    price: number | null;
    size: number | null;
    rooms: number | null;
    ppm: number | null;
    vsMedian: number | null;
    image: string | null;
    // Our own page for the property (/eign/…) when the listing is matched to
    // a registered unit; otherwise the popup links to the advertisement.
    href?: string | null;
  }
>;

// Points coloured by asking kr/m² against the area's registered median.
export const comparisonColors = {
  below: "#2457d6",
  near: "#7d8592",
  above: "#d0743c",
  unknown: "#b7bcc4",
};

export default function ListingsMap({
  points,
  highlighted,
  fitKey,
  onBounds,
  area = null,
  draft = null,
  onMapClick,
}: {
  points: ListingPoint[];
  highlighted: string;
  fitKey: string;
  onBounds: (b: Bounds) => void;
  // A search area to outline (/auglysingar), and a polygon being drawn:
  // while onMapClick is set, clicks add corners instead of opening popups.
  area?: AreaGeometry | null;
  draft?: LngLat[] | null;
  onMapClick?: (p: LngLat) => void;
}) {
  const container = useRef<HTMLDivElement>(null),
    map = useRef<maplibregl.Map | null>(null),
    [ready, setReady] = useState(false),
    [error, setError] = useState(""),
    boundsCb = useRef(onBounds),
    clickCb = useRef(onMapClick);
  boundsCb.current = onBounds;
  clickCb.current = onMapClick;

  useEffect(() => {
    if (!container.current) return;
    let m: maplibregl.Map;
    try {
      maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
      m = new maplibregl.Map({
        container: container.current,
        center: [-21.89, 64.12],
        zoom: window.innerWidth < 600 ? 9.5 : 10.5,
        minZoom: 4.5,
        maxZoom: 18,
        style: process.env.NEXT_PUBLIC_MAP_STYLE_URL || {
          version: 8,
          sources: {
            osm: {
              type: "raster",
              tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
              tileSize: 256,
              attribution:
                '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> | Eignir: fasteignir.visir.is · Staðsetning: Staðfangaskrá HMS',
            },
          },
          layers: [
            {
              id: "base",
              type: "raster",
              source: "osm",
              paint: { "raster-saturation": -0.9, "raster-opacity": 0.72 },
            },
          ],
        },
        attributionControl: false,
      });
      map.current = m;
      m.addControl(
        new maplibregl.AttributionControl({ compact: false }),
        "bottom-left",
      );
      m.addControl(
        new maplibregl.NavigationControl({ showCompass: false }),
        "bottom-right",
      );
      m.on("error", (e) => {
        console.warn("MapLibre:", e.error.message);
        setError("Ekki tókst að hlaða öllum kortagögnum.");
      });
      const emitBounds = () => {
        const b = m.getBounds();
        boundsCb.current([
          b.getWest(),
          b.getSouth(),
          b.getEast(),
          b.getNorth(),
        ]);
      };
      m.on("moveend", emitBounds);
      // Drawing a search area (before "load", which waits for tiles).
      m.on("click", (e) => {
        clickCb.current?.([e.lngLat.lng, e.lngLat.lat]);
      });
      m.on("load", () => {
        const empty = {
          type: "FeatureCollection" as const,
          features: [],
        };
        m.addSource("search-area", { type: "geojson", data: empty });
        m.addLayer({
          id: "search-area-fill",
          type: "fill",
          source: "search-area",
          paint: { "fill-color": "#2457d6", "fill-opacity": 0.08 },
        });
        m.addLayer({
          id: "search-area-line",
          type: "line",
          source: "search-area",
          paint: { "line-color": "#2457d6", "line-width": 2 },
        });
        m.addSource("draft-area", { type: "geojson", data: empty });
        m.addLayer({
          id: "draft-line",
          type: "line",
          source: "draft-area",
          paint: {
            "line-color": "#c9560c",
            "line-width": 2,
            "line-dasharray": [2, 1],
          },
        });
        m.addLayer({
          id: "draft-points",
          type: "circle",
          source: "draft-area",
          filter: ["==", ["geometry-type"], "Point"],
          paint: {
            "circle-radius": 5,
            "circle-color": "#c9560c",
            "circle-stroke-width": 2,
            "circle-stroke-color": "#fff",
          },
        });
        m.addSource("listings", {
          type: "geojson",
          data: { type: "FeatureCollection", features: [] },
          cluster: true,
          clusterRadius: 42,
          clusterMaxZoom: 14,
          promoteId: "id",
        });
        m.addLayer({
          id: "clusters",
          type: "circle",
          source: "listings",
          filter: ["has", "point_count"],
          paint: {
            "circle-color": "#2457d6",
            "circle-radius": [
              "step",
              ["get", "point_count"],
              15,
              25,
              21,
              150,
              28,
            ],
            "circle-stroke-width": 3,
            "circle-stroke-color": "#ffffff",
          },
        });
        m.addLayer({
          id: "listing-points",
          type: "circle",
          source: "listings",
          filter: ["!", ["has", "point_count"]],
          paint: {
            "circle-color": [
              "case",
              ["==", ["get", "vsMedian"], null],
              comparisonColors.unknown,
              ["<", ["get", "vsMedian"], -7.5],
              comparisonColors.below,
              [">", ["get", "vsMedian"], 7.5],
              comparisonColors.above,
              comparisonColors.near,
            ],
            "circle-radius": 7,
            "circle-stroke-width": 2,
            "circle-stroke-color": "#fff",
          },
        });
        m.addLayer({
          id: "listing-highlight",
          type: "circle",
          source: "listings",
          filter: ["==", ["get", "id"], ""],
          paint: {
            "circle-color": "transparent",
            "circle-radius": 12,
            "circle-stroke-width": 3,
            "circle-stroke-color": "#16191f",
          },
        });
        for (const layer of ["clusters", "listing-points"]) {
          m.on(
            "mouseenter",
            layer,
            () => (m.getCanvas().style.cursor = "pointer"),
          );
          m.on("mouseleave", layer, () => (m.getCanvas().style.cursor = ""));
        }
        m.on("click", "clusters", async (e) => {
          const f = e.features?.[0];
          if (!f || clickCb.current) return;
          const zoom = await (
            m.getSource("listings") as GeoJSONSource
          ).getClusterExpansionZoom(Number(f.properties?.cluster_id));
          m.easeTo({
            center: (f.geometry as GeoJSON.Point).coordinates as [
              number,
              number,
            ],
            zoom,
          });
        });
        m.on("click", "listing-points", (e) => {
          const f = e.features?.[0];
          if (!f || clickCb.current) return;
          // Several listings in one building share a point: list them all.
          const here = m
            .queryRenderedFeatures(e.point, { layers: ["listing-points"] })
            .map((x) => x.properties as ListingPoint["properties"]);
          new maplibregl.Popup({ maxWidth: "300px" })
            .setLngLat(
              (f.geometry as GeoJSON.Point).coordinates as [number, number],
            )
            .setDOMContent(popupContent(here))
            .addTo(m);
        });
        // Cluster counts as HTML labels: the raster basemap has no glyphs for
        // symbol layers. Labels ignore pointer events so clicks reach the circle.
        const labels = new Map<string, maplibregl.Marker>();
        m.on("render", () => {
          if (!m.isSourceLoaded("listings")) return;
          const seen = new Set<string>();
          for (const f of m.querySourceFeatures("listings")) {
            const p = f.properties;
            if (!p?.cluster) continue;
            const at = (f.geometry as GeoJSON.Point).coordinates as [
                number,
                number,
              ],
              id = `${p.cluster_id}|${p.point_count}|${at}`;
            if (seen.has(id)) continue;
            seen.add(id);
            if (!labels.has(id)) {
              const el = document.createElement("div");
              el.className = "cluster-label";
              el.textContent = String(p.point_count_abbreviated);
              labels.set(
                id,
                new maplibregl.Marker({ element: el }).setLngLat(at).addTo(m),
              );
            }
          }
          for (const [id, marker] of labels)
            if (!seen.has(id)) {
              marker.remove();
              labels.delete(id);
            }
        });
        setReady(true);
        emitBounds();
      });
    } catch {
      setError("Vafrinn styður ekki kortabirtingu.");
    }
    return () => {
      m?.remove();
      map.current = null;
    };
  }, []);

  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    (m.getSource("listings") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: points,
    });
    if (container.current)
      container.current.dataset.points = String(points.length);
  }, [ready, points]);

  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    m.setFilter("listing-highlight", ["==", ["get", "id"], highlighted]);
  }, [ready, highlighted]);

  // The search area: outlined, and the map fitted to it once per area.
  const areaKey = area ? JSON.stringify(area) : "";
  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    const ring = !area
      ? null
      : area.kind === "circle"
        ? circleRing(area.center, area.radius)
        : closedRing(area.ring);
    (m.getSource("search-area") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: ring
        ? [
            {
              type: "Feature",
              properties: {},
              geometry: { type: "Polygon", coordinates: [ring] },
            },
          ]
        : [],
    });
    if (area) {
      const [w, s, e, n] = areaBbox(area);
      m.fitBounds(
        [
          [w, s],
          [e, n],
        ],
        { padding: 40, maxZoom: 16, duration: 0 },
      );
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, areaKey]);

  useEffect(() => {
    const m = map.current;
    if (!ready || !m) return;
    const pts = draft ?? [];
    (m.getSource("draft-area") as GeoJSONSource).setData({
      type: "FeatureCollection",
      features: [
        ...(pts.length > 1
          ? [
              {
                type: "Feature" as const,
                properties: {},
                geometry: {
                  type: "LineString" as const,
                  coordinates: pts.length > 2 ? [...pts, pts[0]] : pts,
                },
              },
            ]
          : []),
        ...pts.map((p) => ({
          type: "Feature" as const,
          properties: {},
          geometry: { type: "Point" as const, coordinates: p },
        })),
      ],
    });
    m.getCanvas().style.cursor = onMapClick ? "crosshair" : "";
  }, [ready, draft, onMapClick]);

  // Fit to the results when the search text or area changes (not on every filter).
  useEffect(() => {
    const m = map.current;
    if (!ready || !m || !fitKey || !points.length) return;
    const bounds = new maplibregl.LngLatBounds();
    for (const p of points)
      bounds.extend(p.geometry.coordinates as [number, number]);
    const mobile = window.innerWidth <= 900;
    m.fitBounds(bounds, {
      padding: mobile
        ? { left: 25, right: 25, top: 80, bottom: 60 }
        : { left: 330, right: 420, top: 100, bottom: 80 },
      maxZoom: 15,
      duration: matchMedia("(prefers-reduced-motion: reduce)").matches
        ? 0
        : 600,
    });
  }, [ready, fitKey]);

  return (
    <>
      <div
        ref={container}
        className="map-canvas"
        data-points="0"
        role="region"
        aria-label="Kort af eignum til sölu"
      />
      {error && (
        <div className="map-error" role="status">
          {error}
        </div>
      )}
    </>
  );
}

function popupContent(items: ListingPoint["properties"][]) {
  const root = document.createElement("div");
  root.className = "sale-popup listing-popup";
  for (const p of items.slice(0, 6)) {
    const a = document.createElement("a");
    if (p.href) a.href = p.href;
    else {
      a.href = `${LISTING_SOURCE}/property/${p.id}`;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
    a.className = "listing-popup-item";
    if (p.image && items.length === 1) {
      const img = document.createElement("img");
      img.src = p.image;
      img.referrerPolicy = "no-referrer";
      img.alt = "";
      img.loading = "lazy";
      a.append(img);
    }
    const title = document.createElement("strong");
    title.textContent = p.address;
    a.append(title);
    for (const line of [
      p.place,
      `${p.price ? money(p.price) : "Tilboð"} · ${p.size ? `${num(p.size)} m²` : "—"}${p.rooms ? ` · ${p.rooms} herb.` : ""}`,
      `${p.category}${p.ppm ? ` · ${ppm(p.ppm)}` : ""}`,
      p.vsMedian != null
        ? `${percent(p.vsMedian)} miðað við seldar eignir í póstnr.`
        : "",
    ]) {
      if (!line) continue;
      const div = document.createElement("div");
      div.textContent = line;
      a.append(div);
    }
    root.append(a);
  }
  if (items.length > 6) {
    const more = document.createElement("div");
    more.className = "micro";
    more.textContent = `+ ${items.length - 6} til viðbótar — þysjaðu nær`;
    root.append(more);
  }
  const link = document.createElement("small");
  const ads = items.every((p) => p.href?.startsWith("/auglysingar/"));
  link.textContent = ads
    ? "Opnast á síðu auglýsingarinnar"
    : items.every((p) => p.href)
      ? "Opnast á síðu eignarinnar"
      : items.some((p) => p.href)
        ? "Tengdar eignir opnast á síðu eignarinnar, aðrar á fasteignir.visir.is"
        : "Opnast á fasteignir.visir.is";
  root.append(link);
  return root;
}
