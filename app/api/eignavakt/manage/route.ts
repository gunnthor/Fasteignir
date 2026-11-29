import type { NextRequest } from "next/server";
import { getManaged, unsubscribe, updateManaged } from "@/lib/eignavakt";
import {
  alertCtx,
  badRequest,
  clientIp,
  disabled,
  readJson,
  respond,
} from "@/lib/eignavakt-server";
export const runtime = "nodejs";

// The management token travels in the request body, never in a URL.
export async function POST(request: NextRequest) {
  const ctx = alertCtx();
  if (!ctx) return disabled();
  const body = await readJson(request);
  if (!body) return badRequest();
  const ip = clientIp(request);
  switch (body.action) {
    case "get":
      return respond(await getManaged(ctx, body.token, ip));
    case "update":
      return respond(
        await updateManaged(
          ctx,
          body.token,
          { areas: body.areas, mode: body.mode },
          ip,
        ),
      );
    case "delete":
      return respond(await unsubscribe(ctx, body.token));
    default:
      return badRequest();
  }
}
