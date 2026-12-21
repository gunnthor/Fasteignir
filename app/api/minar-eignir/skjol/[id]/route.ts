// Download of one of the user's own documents. Another user's id answers 404,
// like a missing one. Always an attachment with nosniff, so an uploaded file
// is never rendered as a page of this site.
import { NextResponse, type NextRequest } from "next/server";
import { getDocument } from "@/lib/app/records";
import { currentUser } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";

export async function GET(
  _req: NextRequest,
  ctx: { params: Promise<{ id: string }> },
) {
  const id = (await ctx.params).id;
  if (!databaseConfigured() || !/^\d{1,12}$/u.test(id))
    return new NextResponse("Ekki fundið", { status: 404 });
  const user = await currentUser();
  if (!user) return new NextResponse("Skráðu þig inn", { status: 401 });
  const doc = await getDocument(getPool(), user.userId, Number(id));
  if (!doc) return new NextResponse("Ekki fundið", { status: 404 });
  const ascii = doc.file_name.replace(/[^\x20-\x7e]/gu, "_").replace(/"/gu, "");
  return new NextResponse(new Uint8Array(doc.content), {
    headers: {
      "Content-Type": doc.content_type,
      "Content-Disposition": `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(doc.file_name)}`,
      "Content-Length": String(doc.content.length),
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": "private, no-store",
      "Content-Security-Policy": "default-src 'none'; sandbox",
      ETag: `"${doc.sha256}"`,
    },
  });
}
