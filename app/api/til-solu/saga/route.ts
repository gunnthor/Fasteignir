import type { NextRequest } from "next/server";
import { getConfig } from "@/lib/eignavakt-config";
import { lookupHistory } from "@/lib/history-lookup";
import { publicListing, type ArchivedListing } from "@/lib/listing-api";
import { confirmedSale } from "@/lib/listing-history";
import { configuredProviders } from "@/lib/listing-providers";
import { cachedSnapshot } from "@/lib/listing-store";
import { currentUser } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { databaseHistory, tilSoluFromDatabase } from "@/lib/til-solu-db";

export const runtime = "nodejs";

export async function GET(request: NextRequest) {
  const params = request.nextUrl.searchParams;
  const key = params.get("eign"), fastnum = params.get("fastnum");
  const json = (data:unknown, status = 200) => Response.json(data, {
    status, headers: { "Cache-Control":"private, no-store" },
  });
  if ((key === null) === (fastnum === null) ||
      (fastnum !== null && !/^\d{7}$/.test(fastnum)) ||
      (key !== null && !/^[\w.-]{1,38}:[\w.:-]{1,100}$/.test(key)))
    return json({error:"Tilgreindu auðkenni auglýsingar eða sjö stafa fastanúmer."},400);
  try {
    // From the database (D32): every advertisement listings_sync has seen,
    // for signed-in users only.
    if (tilSoluFromDatabase()) {
      if (!(await currentUser()))
        return json({ error: "Innskráning þarf." }, 401);
      const { listings, truncated } = await databaseHistory(
        getPool(),
        key !== null ? { key } : { fastnum: fastnum! },
      );
      const items: ArchivedListing[] = listings.map((l) => ({
        listing: publicListing(l),
        sourceName: "Fasteignir.is",
        syncedAt: l.lastSeen,
        sale: null,
      }));
      return json({ items, truncated });
    }
    // History permission is separate from current-inventory access. Recheck
    // current configuration even if a previously enabled feed is still cached.
    const allowed = new Map(configuredProviders().filter(p => p.info.retainHistory === true)
      .map(p => [p.info.id, p.info]));
    const {store} = getConfig();
    const snapshot = store && allowed.size ? await cachedSnapshot(store) : null;
    const records = (snapshot?.listings ?? []).filter(l =>
      allowed.get(l.provider)?.fixture === l.fixture &&
      (key ? l.key === key : l.fastnum === fastnum)
    ).sort((a,b)=>b.firstSeen.localeCompare(a.firstSeen));
    const rows = records.slice(0,50);
    const candidate = rows.find(l => l.contractId && !l.fixture && l.fastnum);
    const h = candidate?.fastnum ? await lookupHistory(candidate.fastnum) : null;
    const items: ArchivedListing[] = rows.map(l=>({
      listing: publicListing(l),
      sourceName: allowed.get(l.provider)!.attribution,
      syncedAt: snapshot?.providers.find(p=>p.provider === l.provider)?.lastSuccess ?? null,
      sale: confirmedSale(l,h),
    }));
    return json({items, truncated: records.length > rows.length});
  } catch {
    return json({error:"Ekki tókst að sækja auglýsingasögu."},503);
  }
}
