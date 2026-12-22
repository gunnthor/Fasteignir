// Cover photos of advertisements (hotlinked source URLs, D31): the first
// photo read from the advertisement page, else the search's cover photo.
import type { Queryable } from "./db/pool";

// Cover photo and photo count of each advertisement, for lists and maps.
export async function adCovers(db: Queryable, ids: number[]) {
  const out = new Map<number, { thumb: string; count: number }>();
  if (!ids.length) return out;
  const r = await db.query<{
    listing_id: string;
    thumb: string | null;
    count: number;
  }>(
    `SELECT l.listing_id, coalesce(d.thumbnails[1], l.image_url) AS thumb,
       greatest(coalesce(array_length(d.images, 1), 0), CASE WHEN l.image_url IS NULL THEN 0 ELSE 1 END) AS count
     FROM core.listings l LEFT JOIN core.listing_details d USING (listing_id)
     WHERE l.listing_id = ANY($1::bigint[])`,
    [ids],
  );
  for (const x of r.rows)
    if (x.thumb)
      out.set(Number(x.listing_id), { thumb: x.thumb, count: Number(x.count) });
  return out;
}
