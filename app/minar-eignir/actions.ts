"use server";
import { refresh } from "next/cache";
import { requireUser } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { parseNumber } from "@/lib/listing-search";
import {
  addProperty,
  addWatch,
  markRead,
  removeProperty,
  removeWatch,
  updatePropertyDetails,
  type Relation,
  type WatchType,
} from "@/lib/app/user-data";

export type ActionState = { error?: string; ok?: string } | undefined;
const text = (f: FormData, k: string) => String(f.get(k) ?? "").trim();
const RELATIONS = ["owner", "buying", "following", "comparing"];

export async function addPropertyAction(
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser("/minar-eignir");
  const relation = RELATIONS.includes(text(form, "relation"))
    ? (text(form, "relation") as Relation)
    : "following";
  try {
    await addProperty(
      getPool(),
      user.userId,
      text(form, "fastnum"),
      relation,
      text(form, "label") || null,
    );
    if (form.get("watch") === "1")
      await addWatch(
        getPool(),
        user.userId,
        "property",
        text(form, "fastnum"),
        text(form, "label") || null,
        "daily",
      );
  } catch (e) {
    return { error: (e as Error).message };
  }
  refresh();
  return { ok: "Eign bætt við." };
}

export async function removePropertyAction(form: FormData) {
  const user = await requireUser("/minar-eignir");
  await removeProperty(getPool(), user.userId, Number(text(form, "id")));
  refresh();
}

export async function addWatchAction(
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser("/minar-eignir");
  const type = text(form, "type") as WatchType;
  const frequency = (
    ["instant", "daily", "weekly"].includes(text(form, "frequency"))
      ? text(form, "frequency")
      : "daily"
  ) as "instant" | "daily" | "weekly";
  let key = text(form, "key");
  if (type === "street")
    key = `${key.split("|")[0].trim().toLocaleLowerCase("is")}|${text(form, "postcode")}`;
  if (type === "area") key = text(form, "postcode");
  try {
    await addWatch(
      getPool(),
      user.userId,
      type,
      key,
      text(form, "label") || null,
      frequency,
    );
  } catch (e) {
    return { error: (e as Error).message };
  }
  refresh();
  return { ok: "Vöktun skráð." };
}

export async function removeWatchAction(form: FormData) {
  const user = await requireUser("/minar-eignir");
  await removeWatch(getPool(), user.userId, Number(text(form, "id")));
  refresh();
}

export async function markReadAction() {
  const user = await requireUser("/minar-eignir");
  await markRead(getPool(), user.userId);
  refresh();
}

// Follow from a property page.
export async function followProperty(form: FormData) {
  const fastnum = text(form, "fastnum");
  const user = await requireUser(`/eign/${fastnum}`);
  await addProperty(getPool(), user.userId, fastnum, "following", null);
  await addWatch(getPool(), user.userId, "property", fastnum, null, "daily");
  refresh();
}

// Purchase price, date, ownership share and private notes of one property.
export async function updatePropertyDetailsAction(
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser("/minar-eignir");
  const optional = (k: string, label: string) => {
    const raw = text(form, k);
    if (!raw) return null;
    const n = parseNumber(raw);
    if (n === null) throw Error(`Ógilt gildi í „${label}“.`);
    return n;
  };
  try {
    const price = optional("purchase_price", "Kaupverð");
    await updatePropertyDetails(
      getPool(),
      user.userId,
      Number(text(form, "id")),
      {
        purchasePrice: price === null ? null : Math.round(price),
        purchaseDate: text(form, "purchase_date") || null,
        ownershipPct: optional("ownership_pct", "Eignarhlutur"),
        notes: text(form, "notes") || null,
      },
    );
  } catch (e) {
    return { error: (e as Error).message };
  }
  refresh();
  return { ok: "Vistað." };
}
