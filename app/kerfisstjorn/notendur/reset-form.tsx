"use client";
import { useActionState } from "react";
import styles from "@/components/admin.module.css";
import { createResetLink } from "../actions";

// One form per user; the link is shown once, to the administrator only.
export function ResetLinkForm({
  userId,
  email,
}: {
  userId: number;
  email: string;
}) {
  const [state, action, pending] = useActionState(createResetLink, undefined);
  return (
    <form action={action}>
      <input type="hidden" name="user" value={userId} />
      <button
        className={styles.small}
        disabled={pending}
        aria-label={`Búa til endurstillingarhlekk fyrir ${email}`}
      >
        Endurstillingarhlekkur
      </button>
      {state?.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
      {state?.link && (
        <>
          <p>
            <small>
              Gildir í sólarhring og aðeins einu sinni; birtist aðeins núna.
              Sendu hann notandanum sjálf(ur):
            </small>
          </p>
          <p className={`${styles.link} ${styles.mono}`}>{state.link}</p>
        </>
      )}
    </form>
  );
}
