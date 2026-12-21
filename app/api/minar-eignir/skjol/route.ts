// Upload of a private document to one of the user's properties (§18, D23).
// Authorization comes before the body is read; the session cookie is
// SameSite=Lax and the Origin must be this site, so another site cannot post
// here on the user's behalf. Size and type are checked again in addDocument.
import { NextResponse, type NextRequest } from "next/server";
import { addDocument, MAX_DOCUMENT_BYTES } from "@/lib/app/records";
import { currentUser } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";

const fail = (status: number, error: string) =>
  NextResponse.json({ error }, { status });

export async function POST(req: NextRequest) {
  if (!databaseConfigured()) return fail(404, "Ekki í boði.");
  const origin = req.headers.get("origin");
  if (!origin || new URL(origin).host !== req.headers.get("host"))
    return fail(403, "Óleyfilegur uppruni beiðnar.");
  const user = await currentUser();
  if (!user) return fail(401, "Skráðu þig inn.");
  const length = Number(req.headers.get("content-length") ?? NaN);
  // Multipart overhead is small; anything beyond the file limit plus 64 kB is refused unread.
  if (!Number.isFinite(length) || length > MAX_DOCUMENT_BYTES + 65_536)
    return fail(413, "Skrá má vera í mesta lagi 10 MB.");
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return fail(400, "Gat ekki lesið skrána.");
  }
  const file = form.get("file");
  if (!(file instanceof File)) return fail(400, "Engin skrá valin.");
  const record = String(form.get("record") ?? "");
  try {
    const id = await addDocument(
      getPool(),
      user.userId,
      Number(form.get("property")),
      {
        name: file.name,
        bytes: new Uint8Array(await file.arrayBuffer()),
        description: String(form.get("description") ?? "") || null,
        recordId: /^\d+$/u.test(record) ? Number(record) : null,
      },
    );
    return NextResponse.json({ id });
  } catch (e) {
    return fail(400, (e as Error).message);
  }
}
