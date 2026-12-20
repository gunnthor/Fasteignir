"use client";
import { useActionState } from "react";
import styles from "@/components/account.module.css";
import { changePasswordAction } from "./actions";

export function ChangePasswordForm({ email }: { email: string }) {
  const [state, action, pending] = useActionState(
    changePasswordAction,
    undefined,
  );
  return (
    <form action={action} className={styles.form}>
      <input type="hidden" name="email" value={email} autoComplete="username" />
      <label>
        Núverandi lykilorð
        <input
          name="current"
          type="password"
          autoComplete="current-password"
          required
        />
      </label>
      <label>
        Nýtt lykilorð (minnst 10 stafir)
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={10}
          required
        />
      </label>
      <label>
        Nýtt lykilorð aftur
        <input
          name="confirm"
          type="password"
          autoComplete="new-password"
          minLength={10}
          required
        />
      </label>
      {state?.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
      {state?.ok && <p role="status">{state.ok}</p>}
      <button className={styles.submit} disabled={pending}>
        {pending ? "Breyti…" : "Breyta lykilorði"}
      </button>
    </form>
  );
}
