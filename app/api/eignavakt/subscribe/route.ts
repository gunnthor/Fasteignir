import { NextResponse, type NextRequest } from "next/server";
import { requestSubscription } from "@/lib/eignavakt";
import {
  alertCtx,
  badRequest,
  clientIp,
  disabled,
  readJson,
  respond,
} from "@/lib/eignavakt-server";
export const runtime = "nodejs";

export async function POST(request: NextRequest) {
  const ctx = alertCtx();
  if (!ctx) return disabled();
  const body = await readJson(request);
  if (!body) return badRequest();
  // Honeypot field, invisible to people: pretend success to bots.
  if (body.website) return NextResponse.json({ ok: true });
  return respond(
    await requestSubscription(ctx, {
      email: body.email,
      areas: body.areas,
      mode: body.mode,
      ip: clientIp(request),
    }),
  );
}
