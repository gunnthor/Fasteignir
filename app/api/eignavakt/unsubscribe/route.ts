import type { NextRequest } from "next/server";
import { unsubscribe } from "@/lib/eignavakt";
import { alertCtx, disabled, readJson, respond } from "@/lib/eignavakt-server";
export const runtime = "nodejs";

// RFC 8058 one-click unsubscribe: mail clients POST
// "List-Unsubscribe=One-Click" to the URL in the List-Unsubscribe header, which
// carries the (unsubscribe-only) token as ?t=. The /eignavakt/afskra page posts
// JSON { token } instead.
export async function POST(request: NextRequest) {
  const ctx = alertCtx();
  if (!ctx) return disabled();
  const fromQuery = request.nextUrl.searchParams.get("t");
  const token = fromQuery ?? (await readJson(request))?.token;
  return respond(await unsubscribe(ctx, token));
}
