"use server";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { deleteComparison, saveComparison } from "@/lib/app/property-compare";
import { parseCompareIds } from "@/lib/property-compare";

export type SaveState = { error?: string; ok?: string } | undefined;
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();

export async function saveComparisonAction(
  _: SaveState,
  form: FormData,
): Promise<SaveState> {
  const user = await requireUser("/samanburdur/eignir");
  const parsed = parseCompareIds(text(form, "fastnums"));
  if ("error" in parsed) return { error: parsed.error };
  const rawId = text(form, "id");
  const asNew = form.get("asNew") === "1";
  let inputs: unknown = {};
  try {
    inputs = JSON.parse(text(form, "inputs") || "{}");
  } catch {
    return { error: "Ógild gögn í forsendum." };
  }
  let id: number;
  try {
    id = await saveComparison(getPool(), user.userId, {
      id: !asNew && /^\d{1,12}$/u.test(rawId) ? Number(rawId) : null,
      name: text(form, "name"),
      fastnums: parsed.ids,
      inputs,
    });
  } catch (e) {
    return { error: (e as Error).message };
  }
  redirect(`/samanburdur/eignir?c=${id}`);
}

export async function deleteComparisonAction(form: FormData) {
  const user = await requireUser("/samanburdur/eignir");
  const id = text(form, "id");
  if (/^\d{1,12}$/u.test(id))
    await deleteComparison(getPool(), user.userId, Number(id));
  redirect("/samanburdur/eignir");
}
