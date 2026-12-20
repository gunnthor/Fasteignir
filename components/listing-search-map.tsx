"use client";
// Map view of /auglysingar results, reusing the /eignaleit map component.
import dynamic from "next/dynamic";
import type { ListingPoint } from "./listings-map";

const ListingsMap = dynamic(() => import("./listings-map"), {
  ssr: false,
  loading: () => <div className="map-loading">Hleð korti…</div>,
});

const noBounds = () => {};

export function ListingSearchMap({ points }: { points: ListingPoint[] }) {
  return (
    <ListingsMap points={points} highlighted="" fitKey="" onBounds={noBounds} />
  );
}
