// The listing snapshot in the Eignavakt store: gzip-compressed JSON under one
// key (about 150 kB for 3,000 listings), written only by the sync cycle. Web
// requests read it through a short in-process cache.
import { gunzipSync, gzipSync } from "node:zlib";
import type { Store } from "./eignavakt-store";
import type { ListingSnapshot } from "./listing-types";

export const SNAPSHOT_KEY = "listings:snapshot";
const CACHE_MS = 30_000;

export async function loadSnapshot(
  store: Store,
): Promise<ListingSnapshot | null> {
  const packed = await store.get<string>(SNAPSHOT_KEY);
  if (!packed) return null;
  const parsed = JSON.parse(
    gunzipSync(Buffer.from(packed, "base64")).toString(),
  ) as ListingSnapshot;
  return parsed.version === 1 ? parsed : null;
}

export async function saveSnapshot(store: Store, snapshot: ListingSnapshot) {
  await store.set(
    SNAPSHOT_KEY,
    gzipSync(JSON.stringify(snapshot)).toString("base64"),
  );
  cache = undefined;
}

let cache: { at: number; value: Promise<ListingSnapshot | null> } | undefined;
export function cachedSnapshot(store: Store) {
  if (!cache || Date.now() - cache.at > CACHE_MS) {
    const value = loadSnapshot(store).catch((e) => {
      cache = undefined;
      throw e;
    });
    cache = { at: Date.now(), value };
  }
  return cache.value;
}
