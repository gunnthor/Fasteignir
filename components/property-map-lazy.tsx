"use client";
// MapLibre needs the browser: the property page's map loads on the client.
import dynamic from "next/dynamic";

export const PropertyMapLazy = dynamic(() => import("./property-map"), {
  ssr: false,
  loading: () => <div className="property-map map-loading">Hleð korti…</div>,
});
