// Request plumbing shared by the Eignavakt route handlers.
import { NextResponse, type NextRequest } from "next/server";
import type { Result } from "./eignavakt";
export { alertCtx } from "./eignavakt-config";

export const MAX_BODY = 64 * 1024;

export const disabled = () =>
  NextResponse.json(
    {
      error:
        "Tilkynningar eru ekki virkar enn. Vaktarsvæðin þín eru geymd í þessum vafra þar til þær opna.",
      disabled: true,
    },
    { status: 503 },
  );

// The first address in x-forwarded-for is the client on Vercel.
export const clientIp = (request: NextRequest) =>
  request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() ||
  request.headers.get("x-real-ip") ||
  "unknown";

// JSON bodies only: a cross-site HTML form cannot send application/json
// without a CORS preflight, which these routes never grant.
export async function readJson(
  request: NextRequest,
): Promise<Record<string, unknown> | null> {
  if (!request.headers.get("content-type")?.startsWith("application/json"))
    return null;
  const text = await request.text();
  if (text.length > MAX_BODY) return null;
  try {
    const body = JSON.parse(text);
    return body && typeof body === "object" && !Array.isArray(body)
      ? body
      : null;
  } catch {
    return null;
  }
}

export const badRequest = () =>
  NextResponse.json({ error: "Ógild beiðni." }, { status: 400 });

export function respond<T extends object>(result: Result<T>) {
  if (result.ok) {
    const { ok: _ok, ...rest } = result;
    return NextResponse.json({ ok: true, ...rest }, { headers: NO_STORE });
  }
  return NextResponse.json(
    { error: result.error },
    { status: result.status, headers: NO_STORE },
  );
}

export const NO_STORE = { "Cache-Control": "no-store" };
