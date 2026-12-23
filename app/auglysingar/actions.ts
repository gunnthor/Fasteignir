"use server";
import { addWatch } from "@/lib/app/user-data";
import { parseFrequency } from "@/lib/app/notification-prefs";
import { requireUser } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";
import { describeSearch, parseSavedSearch } from "@/lib/listing-search";

export type SaveSearchState = { error?: string; ok?: string } | undefined;

// Groups of listing events offered on the form (app.watchlist_items.events).
const EVENT_GROUPS: Record<string, string[]> = {
  ny: ["listed", "relisted"],
  verd: ["price_changed"],
  lok: ["removed", "sold_reported", "sold_confirmed"],
};

export async function saveSearchAction(
  _: SaveSearchState,
  form: FormData,
): Promise<SaveSearchState> {
  const key = String(form.get("key") ?? "");
  const user = await requireUser(`/auglysingar?${key}`);
  const filters = parseSavedSearch(key);
  if (!filters)
    return {
      error:
        "Veldu minnst eina síu (t.d. póstnúmer eða verðbil) áður en leitin er vistuð.",
    };
  const frequency = String(form.get("frequency") ?? "daily");
  const events = Object.entries(EVENT_GROUPS)
    .filter(([group]) => form.get(group) === "1")
    .flatMap(([, e]) => e);
  const label =
    String(form.get("label") ?? "").trim() || describeSearch(filters);
  try {
    await addWatch(
      getPool(),
      user.userId,
      "search",
      key,
      label,
      parseFrequency(frequency),
      events,
    );
  } catch (e) {
    return { error: (e as Error).message };
  }
  return {
    ok: "Leitin er vistuð. Tilkynningar birtast á Mínum eignum þegar nýjar auglýsingar passa við hana.",
  };
}
