import { NextResponse } from "next/server";
import { currentUser } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { getConfig } from "@/lib/eignavakt-config";
import { buildListingsResponse, MAX_DB_LISTINGS } from "@/lib/listing-api";
import { cachedSnapshot } from "@/lib/listing-store";
import { cachedDatabaseSnapshot, tilSoluFromDatabase } from "@/lib/til-solu-db";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const config = getConfig();
  try {
    // With a database the advertisements come from listings_sync (D32) and,
    // like /eignaleit and /auglysingar, only signed-in users get them.
    if (tilSoluFromDatabase()) {
      if (!(await currentUser()))
        return NextResponse.json(
          { error: "Innskráning þarf." },
          { status: 401 },
        );
      const snapshot = await cachedDatabaseSnapshot(getPool());
      return NextResponse.json(
        buildListingsResponse(
          snapshot,
          config.enabled,
          new Date().toISOString(),
          MAX_DB_LISTINGS,
        ),
        { headers: { "Cache-Control": "private, no-store" } },
      );
    }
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
  } catch (e) {
    console.error(e);
    return NextResponse.json(
      { error: "Ekki tókst að sækja auglýsingar." },
      { status: 503 },
    );
  }
}
