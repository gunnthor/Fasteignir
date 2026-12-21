"use client";
// Map view of /auglysingar results, reusing the /eignaleit map component,
// with a custom search area (§15): draw a polygon by clicking corners, then
// the search reloads with that area as a filter (and can be saved like any
// other search). The area is validated again on the server.
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { validateGeometry, type AreaGeometry, type LngLat } from "@/lib/geo";
import { areaParam, MAX_SEARCH_VERTICES } from "@/lib/search-area";
import type { ListingPoint } from "./listings-map";

const ListingsMap = dynamic(() => import("./listings-map"), {
  ssr: false,
  loading: () => <div className="map-loading">Hleð korti…</div>,
});

const noBounds = () => {};

export function ListingSearchMap({
  points,
  area = null,
  baseQuery = "",
}: {
  points: ListingPoint[];
  area?: AreaGeometry | null;
  // The current search without its area, page or view.
  baseQuery?: string;
}) {
  const router = useRouter();
  const [draft, setDraft] = useState<LngLat[] | null>(null);
  const [error, setError] = useState("");
  const go = (svaedi: string | null) => {
    const q = new URLSearchParams(baseQuery);
    q.set("synd", "kort");
    if (svaedi) q.set("svaedi", svaedi);
    router.push(`/auglysingar?${q}`);
  };
  const finish = () => {
    if (!draft) return;
    const v = validateGeometry({ kind: "polygon", ring: draft });
    if (!v.ok) return setError(v.error);
    setDraft(null);
    setError("");
    go(areaParam(v.geometry));
  };
  return (
    <>
      <div className="map-tools" data-testid="area-tools">
        {draft ? (
          <>
            <span role="status">
              Smelltu á kortið til að setja hornpunkta ({draft.length}
              {draft.length >= MAX_SEARCH_VERTICES ? `, hámark` : ""}).
            </span>
            <button
              type="button"
              onClick={finish}
              disabled={draft.length < 3}
              data-testid="area-finish"
            >
              Leita á svæðinu
            </button>
            <button
              type="button"
              onClick={() => setDraft((d) => (d?.length ? d.slice(0, -1) : d))}
              disabled={!draft.length}
            >
              Afturkalla punkt
            </button>
            <button
              type="button"
              onClick={() => {
                setDraft(null);
                setError("");
              }}
            >
              Hætta við
            </button>
          </>
        ) : (
          <>
            <button
              type="button"
              onClick={() => setDraft([])}
              data-testid="area-draw"
            >
              {area ? "Teikna nýtt svæði" : "Teikna leitarsvæði"}
            </button>
            {area && (
              <button
                type="button"
                onClick={() => go(null)}
                data-testid="area-clear"
              >
                Fjarlægja svæði
              </button>
            )}
          </>
        )}
        {error && (
          <span className="map-tools-error" role="alert">
            {error}
          </span>
        )}
      </div>
      <ListingsMap
        points={points}
        highlighted=""
        fitKey=""
        onBounds={noBounds}
        area={area}
        draft={draft}
        onMapClick={
          draft
            ? (p) =>
                setDraft((d) =>
                  d && d.length < MAX_SEARCH_VERTICES ? [...d, p] : d,
                )
            : undefined
        }
      />
    </>
  );
}
