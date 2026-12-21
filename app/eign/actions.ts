"use server";
// Renovation history added from the property page (D29). Every action
// requires a signed-in user; claims are re-extracted on the server and saved
// unverified, so nothing a browser sends becomes evidence by itself.
import { refresh } from "next/cache";
import { audit } from "@/lib/auth/accounts";
import { requireUser } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import {
  addManualClaim,
  addTextClaims,
  claimLabel,
  parseSourceDate,
  parseText,
  previewClaims,
  withdrawClaim,
} from "@/lib/app/renovations";

const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const fastnumOf = (f: FormData) => {
  const v = text(f, "fastnum");
  return /^\d{7}$/u.test(v) ? v : null;
};

export type PreviewState =
  | {
      error?: string;
      ok?: string;
      claims?: { index: number; label: string; evidence: string | null }[];
      // Echoed back so the save step re-extracts the same text.
      text?: string;
      sourceDate?: string;
    }
  | undefined;

// Step 1 of "Úr texta": extract and show the claims; nothing is stored.
// Step 2 (intent=save): extract again and store the chosen ones.
export async function renovationTextAction(
  _: PreviewState,
  form: FormData,
): Promise<PreviewState> {
  const fastnum = fastnumOf(form);
  const user = await requireUser(fastnum ? `/eign/${fastnum}` : "/");
  if (!fastnum) return { error: "Ógilt fastanúmer." };
  const raw = String(form.get("text") ?? "");
  const sourceDate = text(form, "date");
  if (text(form, "intent") === "save") {
    const picks = form.getAll("pick").map((v) => Number(v));
    const r = await addTextClaims(getPool(), user.userId, fastnum, {
      text: raw,
      sourceDate,
      source: text(form, "source"),
      label: text(form, "label"),
      picks,
    });
    if (!r.ok) return { error: r.error, text: raw, sourceDate };
    await audit(
      getPool(),
      user.userId,
      "renovation_submitted",
      "property",
      fastnum,
      r.value,
    );
    refresh();
    return {
      ok:
        r.value.added === 0
          ? "Þessar færslur voru þegar skráðar."
          : `${r.value.added} ${r.value.added === 1 ? "færsla skráð" : "færslur skráðar"}; ${r.value.added === 1 ? "hún bíður" : "þær bíða"} staðfestingar kerfisstjóra.`,
    };
  }
  const body = parseText(raw);
  if (!body.ok) return { error: body.error, text: raw, sourceDate };
  const date = parseSourceDate(sourceDate);
  if (!date.ok) return { error: date.error, text: raw, sourceDate };
  const claims = previewClaims(body.value, date.value);
  if (!claims.length)
    return {
      error:
        "Engar framkvæmdir fundust í textanum. Skráðu þær handvirkt ef þú veist um þær.",
      text: raw,
      sourceDate,
    };
  return {
    claims: claims.map((c, index) => ({
      index,
      label: claimLabel(c),
      evidence: c.evidence ?? null,
    })),
    text: raw,
    sourceDate,
  };
}

export type ManualState = { error?: string; ok?: string } | undefined;

export async function renovationManualAction(
  _: ManualState,
  form: FormData,
): Promise<ManualState> {
  const fastnum = fastnumOf(form);
  const user = await requireUser(fastnum ? `/eign/${fastnum}` : "/");
  if (!fastnum) return { error: "Ógilt fastanúmer." };
  const r = await addManualClaim(getPool(), user.userId, fastnum, {
    component: text(form, "component"),
    action: text(form, "action"),
    stage: text(form, "stage"),
    extent: text(form, "extent"),
    scope: text(form, "scope"),
    yearFrom: text(form, "yearFrom"),
    yearTo: text(form, "yearTo"),
    sourceDate: text(form, "date"),
    source: text(form, "source"),
    label: text(form, "label"),
  });
  if (!r.ok) return { error: r.error };
  await audit(
    getPool(),
    user.userId,
    "renovation_submitted",
    "renovation",
    String(r.value),
  );
  refresh();
  return { ok: "Færslan er skráð og bíður staðfestingar kerfisstjóra." };
}

export async function withdrawRenovationAction(form: FormData) {
  const fastnum = fastnumOf(form);
  const user = await requireUser(fastnum ? `/eign/${fastnum}` : "/");
  const id = Number(text(form, "id"));
  if (!Number.isInteger(id) || id <= 0) return;
  if (await withdrawClaim(getPool(), user.userId, id)) {
    await audit(
      getPool(),
      user.userId,
      "renovation_withdrawn",
      "renovation",
      String(id),
    );
    refresh();
  }
}
