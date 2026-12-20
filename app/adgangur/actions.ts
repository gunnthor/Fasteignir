"use server";
// The signed-in user's own account. Every action reads the user from the
// session (requireUser), never from the form.
import { changePassword } from "@/lib/auth/accounts";
import { requireUser, sessionToken } from "@/lib/auth/session";
import { getPool } from "@/lib/db/pool";

export type PasswordState = { error?: string; ok?: string } | undefined;

export async function changePasswordAction(
  _: PasswordState,
  form: FormData,
): Promise<PasswordState> {
  const user = await requireUser("/adgangur");
  const next = String(form.get("password") ?? "");
  if (next !== String(form.get("confirm") ?? ""))
    return { error: "Nýju lykilorðin eru ekki eins." };
  try {
    await changePassword(
      getPool(),
      user.userId,
      String(form.get("current") ?? ""),
      next,
      await sessionToken(),
    );
  } catch (e) {
    return { error: (e as Error).message };
  }
  return {
    ok: "Lykilorðinu var breytt. Aðrar innskráningar á aðganginn féllu úr gildi.",
  };
}
