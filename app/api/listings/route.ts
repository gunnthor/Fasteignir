import { NextResponse } from "next/server";
import { getListings, getSnapshot } from "@/lib/server";
import { median } from "@/lib/data";
export const runtime = "nodejs";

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

export async function GET() {
  try {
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
