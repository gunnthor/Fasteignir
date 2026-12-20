"use server";
import { redirect } from "next/navigation";
import {
  acceptInvitation,
  authenticate,
  completePasswordReset,
} from "@/lib/auth/accounts";
import { beginSession, signOut } from "@/lib/auth/session";
import { databaseConfigured, getPool } from "@/lib/db/pool";

export type FormState = { error?: string } | undefined;

// Only same-site paths: never redirect to another origin.
const safeNext = (v: FormDataEntryValue | null) => {
  const s = typeof v === "string" ? v : "";
  return s.startsWith("/") && !s.startsWith("//") && !s.startsWith("/\\")
    ? s
    : "/minar-eignir";
};

export async function login(_: FormState, form: FormData): Promise<FormState> {
  if (!databaseConfigured())
    return { error: "Innskráning er ekki virk á þessari uppsetningu." };
  const email = String(form.get("email") ?? "");
  const password = String(form.get("password") ?? "");
  if (!email || !password) return { error: "Sláðu inn netfang og lykilorð." };
  const user = await authenticate(getPool(), email, password);
  if (user === "locked")
    return {
      error: "Of margar misheppnaðar tilraunir. Reyndu aftur eftir 15 mínútur.",
    };
  if (!user) return { error: "Netfang eða lykilorð er rangt." };
  await beginSession(user.userId);
  redirect(safeNext(form.get("next")));
}

export async function acceptInvite(
  _: FormState,
  form: FormData,
): Promise<FormState> {
  if (!databaseConfigured())
    return { error: "Innskráning er ekki virk á þessari uppsetningu." };
  const token = String(form.get("token") ?? "");
  const password = String(form.get("password") ?? "");
  if (password !== String(form.get("confirm") ?? ""))
    return { error: "Lykilorðin eru ekki eins." };
  let userId: number;
  try {
    userId = (
      await acceptInvitation(
        getPool(),
        token,
        password,
        String(form.get("name") ?? "") || null,
      )
    ).userId;
  } catch (e) {
    return { error: (e as Error).message };
  }
  await beginSession(userId);
  redirect("/minar-eignir");
}

// Public: the single-use token is the credential. Every session of the user
// ends; the new password signs them in here.
export async function resetPassword(
  _: FormState,
  form: FormData,
): Promise<FormState> {
  if (!databaseConfigured())
    return { error: "Innskráning er ekki virk á þessari uppsetningu." };
  const password = String(form.get("password") ?? "");
  if (password !== String(form.get("confirm") ?? ""))
    return { error: "Lykilorðin eru ekki eins." };
  let userId: number;
  try {
    userId = (
      await completePasswordReset(
        getPool(),
        String(form.get("token") ?? ""),
        password,
      )
    ).userId;
  } catch (e) {
    return { error: (e as Error).message };
  }
  await beginSession(userId);
  redirect("/minar-eignir");
}

export async function logout() {
  await signOut();
  redirect("/");
}
