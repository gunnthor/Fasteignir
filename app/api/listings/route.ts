import { NextResponse } from "next/server";
import { getListings, getSnapshot } from "@/lib/server";
import { median } from "@/lib/data";
import { currentUser } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";
import { cachedDatabaseListings } from "@/lib/listing-map-feed";
export const runtime = "nodejs";
// Per request: a build without DATABASE_URL must not freeze the snapshot answer.
export const dynamic = "force-dynamic";

// Median registered kr/m² per postcode and type over the last 12 months, so each
// asking price can be put next to what similar homes nearby actually sold for.
let medians: { version: string; value: Record<string, number> } | undefined;
async function areaMedians() {
  const { rows, version } = await getSnapshot();
  if (medians?.version === version) return medians.value;
  const since = new Date(Date.now() - 365 * 864e5).toISOString().slice(0, 10),
    groups = new Map<string, number[]>();
  for (const s of rows) {
    if (!s.usable || !s.residential || s.date < since || !s.ppm) continue;
    const key = `${s.postcode}|${s.type}`;
    const list = groups.get(key) ?? [];
    list.push(s.ppm);
    groups.set(key, list);
  }
  const value: Record<string, number> = {};
  for (const [k, v] of groups)
    if (v.length >= 5) value[k] = Math.round(median(v)!);
  medians = { version, value };
  return value;
}

// With a database the listings come from listings_sync (D28) and, like
// /auglysingar, only signed-in users see them: the source is the unlicensed
// Vísir public search (D18, D27). Without one, the snapshot file as before.
async function fromDatabase() {
  if (!(await currentUser()))
    return NextResponse.json({ error: "Innskráning þarf." }, { status: 401 });
  const [{ listings, scrapedAt }, sold] = await Promise.all([
    cachedDatabaseListings(getPool()),
    areaMedians().catch(() => ({})),
  ]);
  return NextResponse.json(
    { scrapedAt, partial: false, medians: sold, listings },
    { headers: { "Cache-Control": "private, no-store" } },
  );
}

export async function GET() {
  try {
    if (databaseConfigured()) return await fromDatabase();
    const [{ listings, report }, sold] = await Promise.all([
      getListings(),
      areaMedians().catch(() => ({})),
    ]);
    return NextResponse.json({
      scrapedAt: report?.scrapedAt ?? null,
      partial: report?.partial ?? false,
      medians: sold,
      listings: listings.map((l) => ({
        id: l.id,
        address: l.address,
        postcode: l.postcode,
        town: l.town,
        category: l.category,
        type: l.type,
        size: l.size,
        rooms: l.rooms,
        bedrooms: l.bedrooms,
        price: l.price,
        image: l.image,
        coordinates: l.coordinates,
        firstSeen: l.firstSeen,
      })),
    });
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: "Gögn eru ekki tiltæk." },
      { status: 503 },
    );
  }
}
