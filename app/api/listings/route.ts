import { NextResponse } from "next/server";
import { getConfig } from "@/lib/eignavakt-config";
import { buildListingsResponse } from "@/lib/listing-api";
import { cachedSnapshot } from "@/lib/listing-store";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const config = getConfig();
  try {
    const snapshot = config.store ? await cachedSnapshot(config.store) : null;
    return NextResponse.json(
      buildListingsResponse(snapshot, config.enabled, new Date().toISOString()),
      {
        headers: {
          // Short: freshness warnings must not lag behind a failed sync.
          "Cache-Control": "public, s-maxage=60, stale-while-revalidate=120",
        },
      },
    );
  } catch {
    return NextResponse.json(
      { error: "Ekki tókst að sækja auglýsingar." },
      { status: 503 },
    );
  }
}
