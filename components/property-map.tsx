"use client";
// The property page's map (§19 "Interactive map", "Nágrenni"): the property's
// staðfang, registered sales nearby and, for signed-in users, advertisements
// nearby. Popups link to the other properties' pages.
import { useEffect, useRef, useState } from "react";
import * as maplibregl from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";

export type MapPlace = {
  kind: "sale" | "listing";
  lon: number;
  lat: number;
  title: string;
  detail: string;
  href: string | null;
};

const COLOR = { self: "#173f36", sale: "#2e8a6a", listing: "#d0743c" };

function popup(p: MapPlace) {
  const box = document.createElement("div");
  const head = document.createElement(p.href ? "a" : "strong");
  head.textContent = p.title;
  if (p.href) (head as HTMLAnchorElement).href = p.href;
  const detail = document.createElement("div");
  detail.className = "micro";
  detail.textContent = p.detail;
  box.append(head, detail);
  return box;
}

export default function PropertyMap({
  point,
  label,
  places,
}: {
  point: { lon: number; lat: number };
  label: string;
  places: MapPlace[];
}) {
  const container = useRef<HTMLDivElement>(null);
  const [error, setError] = useState("");

  useEffect(() => {
    if (!container.current) return;
    let m: maplibregl.Map | undefined;
    try {
      maplibregl.setWorkerUrl("/maplibre/maplibre-gl-worker.mjs");
      m = new maplibregl.Map({
        container: container.current,
        center: [point.lon, point.lat],
        zoom: 15,
        minZoom: 9,
        maxZoom: 18,
        cooperativeGestures: true,
        style: process.env.NEXT_PUBLIC_MAP_STYLE_URL || {
          version: 8,
          sources: {
            osm: {
              type: "raster",
              tiles: ["https://tile.openstreetmap.org/{z}/{x}/{y}.png"],
              tileSize: 256,
              attribution:
                '© <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> · HMS',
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
      const map = m;
      map.addControl(
        new maplibregl.AttributionControl({ compact: false }),
        "bottom-left",
      );
      map.addControl(
        new maplibregl.NavigationControl({ showCompass: false }),
        "bottom-right",
      );
      map.on("error", (e) => {
        console.warn("MapLibre:", e.error.message);
        setError("Ekki tókst að hlaða öllum kortagögnum.");
      });
      map.on("load", () => {
        map.addSource("places", {
          type: "geojson",
          data: {
            type: "FeatureCollection",
            features: places.map((p, i) => ({
              type: "Feature",
              id: i,
              properties: { i, kind: p.kind },
              geometry: { type: "Point", coordinates: [p.lon, p.lat] },
            })),
          },
        });
        map.addLayer({
          id: "places",
          type: "circle",
          source: "places",
          paint: {
            "circle-color": [
              "match",
              ["get", "kind"],
              "listing",
              COLOR.listing,
              COLOR.sale,
            ],
            "circle-radius": 7,
            "circle-stroke-width": 2,
            "circle-stroke-color": "#fff",
          },
        });
        map.addSource("self", {
          type: "geojson",
          data: {
            type: "Feature",
            properties: {},
            geometry: { type: "Point", coordinates: [point.lon, point.lat] },
          },
        });
        map.addLayer({
          id: "self",
          type: "circle",
          source: "self",
          paint: {
            "circle-color": COLOR.self,
            "circle-radius": 10,
            "circle-stroke-width": 3,
            "circle-stroke-color": "#fff",
          },
        });
        map.on("mouseenter", "places", () => {
          map.getCanvas().style.cursor = "pointer";
        });
        map.on("mouseleave", "places", () => {
          map.getCanvas().style.cursor = "";
        });
        map.on("click", "places", (e) => {
          const f = e.features?.[0];
          const p = f && places[Number(f.properties?.i)];
          if (!p) return;
          new maplibregl.Popup({ maxWidth: "260px" })
            .setLngLat([p.lon, p.lat])
            .setDOMContent(popup(p))
            .addTo(map);
        });
        map.on("click", "self", () => {
          new maplibregl.Popup({ maxWidth: "260px" })
            .setLngLat([point.lon, point.lat])
            .setDOMContent(
              popup({
                ...point,
                kind: "sale",
                title: label,
                detail: "Þessi eign",
                href: null,
              }),
            )
            .addTo(map);
        });
        if (places.length) {
          const b = new maplibregl.LngLatBounds(
            [point.lon, point.lat],
            [point.lon, point.lat],
          );
          for (const p of places) b.extend([p.lon, p.lat]);
          map.fitBounds(b, { padding: 40, maxZoom: 16, duration: 0 });
        }
        if (container.current) container.current.dataset.ready = "true";
      });
    } catch {
      setError("Vafrinn styður ekki kortabirtingu.");
    }
    return () => m?.remove();
  }, [point, label, places]);

  return (
    <div className="property-map-wrap">
      <div
        ref={container}
        className="property-map"
        data-testid="property-map"
        data-places={places.length}
        role="region"
        aria-label={`Kort: ${label} og nágrenni`}
      />
      {error && <p className="micro">{error}</p>}
    </div>
  );
}
