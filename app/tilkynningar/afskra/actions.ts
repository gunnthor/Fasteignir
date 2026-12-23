"use server";
// Unsubscribe from notification email with the link in the email (D39). No
// sign-in: the token identifies one account and only turns its email off.
import { redirect } from "next/navigation";
import { unsubscribe } from "@/lib/app/notification-prefs";
import { databaseConfigured, getPool } from "@/lib/db/pool";

export async function unsubscribeAction(form: FormData) {
  const token = String(form.get("token") ?? "");
  const watch = Number(form.get("vakt"));
  const all = form.get("scope") === "all";
  if (!/^[0-9a-f]{64}$/u.test(token) || !databaseConfigured())
    redirect("/tilkynningar/afskra/ogilt");
  if (!all && !(Number.isSafeInteger(watch) && watch > 0))
    redirect(`/tilkynningar/afskra/${token}`);
  const done = await unsubscribe(
    getPool(),
    token,
    all ? "all" : { watchId: watch },
  );
  if (!done) redirect(`/tilkynningar/afskra/${token}`);
  redirect(
    all || !done.watch
      ? `/tilkynningar/afskra/${token}?lokid=allt`
      : `/tilkynningar/afskra/${token}?vakt=${done.watch.id}&lokid=vakt`,
  );
}
