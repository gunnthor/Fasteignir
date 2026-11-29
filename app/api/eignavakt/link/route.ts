import type { NextRequest } from "next/server";
import { requestManageLink } from "@/lib/eignavakt";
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
  return respond(
    await requestManageLink(ctx, { email: body.email, ip: clientIp(request) }),
  );
}
