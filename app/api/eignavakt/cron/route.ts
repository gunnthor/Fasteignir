import { timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { getConfig } from "@/lib/eignavakt-config";
import { alertCtx } from "@/lib/eignavakt-server";
import { runCycle } from "@/lib/listing-cycle";
import { configuredProviders } from "@/lib/listing-providers";
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

// Scheduled sync: Vercel Cron (GET) or the GitHub workflow (POST), both with
// "Authorization: Bearer $CRON_SECRET".
async function handle(request: NextRequest) {
  const config = getConfig(),
    given = Buffer.from(request.headers.get("authorization") ?? ""),
    expected = Buffer.from(`Bearer ${config.cronSecret ?? ""}`);
  if (
    !config.cronSecret ||
    given.length !== expected.length ||
    !timingSafeEqual(given, expected)
  )
    return NextResponse.json({ error: "Óheimilt." }, { status: 401 });
  if (!config.store)
    return NextResponse.json(
      { error: "Gagnageymsla er ekki stillt.", missing: config.missing },
      { status: 503 },
    );
  const report = await runCycle({
    store: config.store,
    providers: configuredProviders(),
    alerts: alertCtx(),
  });
  // Report counts only; never subscriber data.
  return NextResponse.json(
    { ...report, missing: config.missing },
    { headers: { "Cache-Control": "no-store" } },
  );
}
export const GET = handle;
export const POST = handle;
