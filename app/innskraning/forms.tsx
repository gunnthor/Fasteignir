"use client";
import { useActionState } from "react";
import styles from "@/components/account.module.css";
import { acceptInvite, login, resetPassword } from "./actions";

export function LoginForm({ next }: { next: string }) {
  const [state, action, pending] = useActionState(login, undefined);
  return (
    <form action={action} className={styles.form}>
      <input type="hidden" name="next" value={next} />
      <label>
        Netfang
        <input name="email" type="email" autoComplete="username" required />
      </label>
      <label>
        Lykilorð
        <input
          name="password"
          type="password"
          autoComplete="current-password"
          required
        />
      </label>
      {state?.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
      <button className={styles.submit} disabled={pending}>
        {pending ? "Skrái inn…" : "Skrá inn"}
      </button>
    </form>
  );
}

export function InviteForm({ token, email }: { token: string; email: string }) {
  const [state, action, pending] = useActionState(acceptInvite, undefined);
  return (
    <form action={action} className={styles.form}>
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="email" value={email} autoComplete="username" />
      <label>
        Nafn (valfrjálst)
        <input name="name" autoComplete="name" maxLength={80} />
      </label>
      <label>
        Lykilorð (minnst 10 stafir)
        <input
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={10}
          required
        />
      </label>
      <label>
        Lykilorð aftur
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
      <button className={styles.submit} disabled={pending}>
        {pending ? "Stofna aðgang…" : "Stofna aðgang"}
      </button>
    </form>
  );
}

export function ResetForm({ token, email }: { token: string; email: string }) {
  const [state, action, pending] = useActionState(resetPassword, undefined);
  return (
    <form action={action} className={styles.form}>
      <input type="hidden" name="token" value={token} />
      <input type="hidden" name="email" value={email} autoComplete="username" />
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
      <button className={styles.submit} disabled={pending}>
        {pending ? "Vista…" : "Vista nýtt lykilorð"}
      </button>
    </form>
  );
}
