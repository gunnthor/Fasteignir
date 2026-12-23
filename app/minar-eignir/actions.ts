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
import {
  parseFrequency,
  setEmailNotifications,
  updateWatch,
  type Frequency,
} from "@/lib/app/notification-prefs";
import { saveValuationInputs } from "@/lib/app/personal-valuation";
import {
  ASSUMPTIONS,
  parseMillions,
  type Assumptions,
} from "@/lib/valuation-inputs";
import {
  addRecord,
  deleteDocument,
  deleteRecord,
  RECORD_KINDS,
  RECORD_STATUS,
  updateCorrections,
  type RecordKind,
  type RecordStatus,
} from "@/lib/app/records";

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
  const frequency = parseFrequency(text(form, "frequency"));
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

// How often one watch notifies and about which changes (D39).
export async function updateWatchAction(
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser("/minar-eignir");
  try {
    await updateWatch(getPool(), user.userId, Number(text(form, "id")), {
      // Validated by updateWatch.
      frequency: text(form, "frequency") as Frequency,
      events: form.getAll("event").map(String),
    });
  } catch (e) {
    return { error: (e as Error).message };
  }
  refresh();
  return { ok: "Vistað." };
}

// Own scenario assumptions of one property, in millions (§8.4, D40).
export async function saveAssumptionsAction(
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = Number(text(form, "property"));
  const user = await requireUser(`/minar-eignir/${id}`);
  const assumptions: Assumptions = {};
  for (const a of ASSUMPTIONS) {
    const v = parseMillions(text(form, a.key));
    if (v === "invalid")
      return {
        error: `Ógilt gildi í „${a.label}“. Notaðu milljónir króna, t.d. 2,5 eða −3.`,
      };
    if (v) assumptions[a.key] = v;
  }
  try {
    await saveValuationInputs(getPool(), user.userId, id, { assumptions });
  } catch (e) {
    return { error: (e as Error).message };
  }
  refresh();
  return { ok: "Forsendur vistaðar." };
}

// Comparables left out of the user's own estimate (§8.4, D40).
export async function saveExclusionsAction(
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = Number(text(form, "property"));
  const user = await requireUser(`/minar-eignir/${id}`);
  try {
    await saveValuationInputs(getPool(), user.userId, id, {
      exclude: form.getAll("exclude").map(String),
    });
  } catch (e) {
    return { error: (e as Error).message };
  }
  refresh();
  return { ok: "Vistað. Matið er reiknað aftur án útilokaðra sala." };
}

// The account-wide email switch (D39).
export async function setEmailAction(
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const user = await requireUser("/minar-eignir");
  const on = form.get("email") === "1";
  await setEmailNotifications(getPool(), user.userId, on, "account");
  refresh();
  return {
    ok: on
      ? "Tilkynningar verða sendar í tölvupósti."
      : "Enginn tölvupóstur verður sendur; tilkynningar birtast áfram hér.",
  };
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

// --- Records, documents and corrections of one property (0015) ---

const RECORD_KIND_KEYS = Object.keys(RECORD_KINDS);
const RECORD_STATUS_KEYS = Object.keys(RECORD_STATUS);

export async function addRecordAction(
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = Number(text(form, "property"));
  const user = await requireUser(`/minar-eignir/${id}`);
  try {
    const kind = text(form, "kind");
    const status = text(form, "status");
    const rawAmount = text(form, "amount");
    const amount = rawAmount ? parseNumber(rawAmount) : null;
    if (rawAmount && amount === null) throw Error("Ógild upphæð.");
    await addRecord(getPool(), user.userId, id, {
      kind: (RECORD_KIND_KEYS.includes(kind) ? kind : "") as RecordKind,
      title: text(form, "title"),
      component: text(form, "component") || null,
      happenedOn: text(form, "happened_on") || null,
      amount: amount === null ? null : Math.round(amount),
      status: RECORD_STATUS_KEYS.includes(status)
        ? (status as RecordStatus)
        : null,
      contractor: text(form, "contractor") || null,
      notes: text(form, "notes") || null,
    });
  } catch (e) {
    return { error: (e as Error).message };
  }
  refresh();
  return { ok: "Færslu bætt við." };
}

export async function deleteRecordAction(form: FormData) {
  const user = await requireUser("/minar-eignir");
  await deleteRecord(getPool(), user.userId, Number(text(form, "id")));
  refresh();
}

export async function deleteDocumentAction(form: FormData) {
  const user = await requireUser("/minar-eignir");
  await deleteDocument(getPool(), user.userId, Number(text(form, "id")));
  refresh();
}

export async function updateCorrectionsAction(
  _: ActionState,
  form: FormData,
): Promise<ActionState> {
  const id = Number(text(form, "property"));
  const user = await requireUser(`/minar-eignir/${id}`);
  try {
    const n = (k: string, label: string) => {
      const raw = text(form, k);
      if (!raw) return undefined;
      const v = parseNumber(raw);
      if (v === null) throw Error(`Ógilt gildi í „${label}“.`);
      return v;
    };
    const type = text(form, "property_type");
    await updateCorrections(getPool(), user.userId, id, {
      area_m2: n("area_m2", "Stærð"),
      rooms: n("rooms", "Herbergi"),
      built_year: n("built_year", "Byggingarár"),
      property_type: type
        ? (type as "apartment" | "house" | "other")
        : undefined,
      note: text(form, "note") || undefined,
    });
  } catch (e) {
    return { error: (e as Error).message };
  }
  refresh();
  return { ok: "Leiðrétting vistuð. Hún breytir engu í opinberum gögnum." };
}
