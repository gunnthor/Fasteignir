import type { NextRequest } from "next/server";
import { verifySubscription } from "@/lib/eignavakt";
import {
  alertCtx,
  badRequest,
  disabled,
  readJson,
  respond,
} from "@/lib/eignavakt-server";
export const runtime = "nodejs";

// POST only: mail scanners that follow links with GET cannot confirm anything.
export async function POST(request: NextRequest) {
  const ctx = alertCtx();
  if (!ctx) return disabled();
  const body = await readJson(request);
  if (!body) return badRequest();
  return respond(await verifySubscription(ctx, body.token));
}
