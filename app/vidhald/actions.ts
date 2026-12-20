"use server";
import { refresh } from "next/cache";
import { requireUser } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { deletePlan, savePlan } from "@/lib/app/maintenance";

export type SaveResult = { ok: true; planId: number } | { error: string };

// The worksheet arrives as JSON from the planner; savePlan validates its
// shape and size and always writes under the session user's id.
export async function savePlanAction(input: {
  planId: number | null;
  name: string;
  fastnum: string | null;
  inputs: string;
}): Promise<SaveResult> {
  const user = await requireUser("/vidhald");
  try {
    if (typeof input?.inputs !== "string" || input.inputs.length > 262_144)
      return { error: "Áætlunin er of stór til að vista." };
    const planId = await savePlan(getPool(), user.userId, {
      planId:
        Number.isSafeInteger(input.planId) && Number(input.planId) > 0
          ? input.planId
          : null,
      name: String(input.name ?? ""),
      fastnum: typeof input.fastnum === "string" ? input.fastnum : null,
      inputs: JSON.parse(input.inputs),
    });
    refresh();
    return { ok: true, planId };
  } catch (e) {
    if (e instanceof SyntaxError)
      return { error: "Áætlunin er ekki á réttu formi." };
    // Database errors carry a code; their text is not for the browser.
    if ((e as { code?: string }).code) {
      console.error(
        JSON.stringify({
          level: "error",
          msg: "savePlan",
          error: (e as Error).message,
        }),
      );
      return { error: "Ekki tókst að vista áætlunina. Reyndu aftur." };
    }
    return { error: (e as Error).message };
  }
}

export async function deletePlanAction(form: FormData) {
  const user = await requireUser("/vidhald");
  await deletePlan(getPool(), user.userId, Number(form.get("id")));
  refresh();
}
