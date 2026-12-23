// RFC 8058 one-click unsubscribe for notification email (§25, D39): mail
// clients POST "List-Unsubscribe=One-Click" to the URL in the
// List-Unsubscribe header, which carries the account's unsubscribe token as
// ?t=. It turns off all notification email of that account; nothing else.
// A GET (a person following the header URL) goes to the confirmation page,
// which changes nothing until a button is pressed.
import { NextResponse, type NextRequest } from "next/server";
import { unsubscribe } from "@/lib/app/notification-prefs";
import { databaseConfigured, getPool } from "@/lib/db/pool";

export const runtime = "nodejs";

const TOKEN = /^[0-9a-f]{64}$/u;
const headers = {
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
};

export async function POST(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("t") ?? "";
  if (!TOKEN.test(token) || !databaseConfigured())
    return new NextResponse("Ógildur hlekkur.", { status: 404, headers });
  const done = await unsubscribe(getPool(), token, "all");
  if (!done)
    return new NextResponse("Ógildur hlekkur.", { status: 404, headers });
  return new NextResponse("Tölvupóstur afþakkaður.", { status: 200, headers });
}

export function GET(request: NextRequest) {
  const token = request.nextUrl.searchParams.get("t") ?? "";
  // A relative Location: the site runs behind a reverse proxy.
  return new NextResponse(null, {
    status: 303,
    headers: {
      ...headers,
      Location: `/tilkynningar/afskra/${TOKEN.test(token) ? token : "ogilt"}`,
    },
  });
}
