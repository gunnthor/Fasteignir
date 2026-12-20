"use client";
import { useActionState } from "react";
import styles from "@/components/admin.module.css";
import { invite } from "../actions";

export function InviteForm() {
  const [state, action, pending] = useActionState(invite, undefined);
  return (
    <form action={action} className={styles.card}>
      <h2>Bjóða notanda</h2>
      <p className={styles.inline}>
        <label>
          Netfang <input name="email" type="email" required />
        </label>
        <label>
          Hlutverk{" "}
          <select name="role" defaultValue="user">
            <option value="user">Notandi</option>
            <option value="admin">Kerfisstjóri</option>
          </select>
        </label>
        <button className={styles.small} disabled={pending}>
          Búa til boð
        </button>
      </p>
      {state?.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
      {state?.link && (
        <>
          <p>
            Boðshlekkur (gildir í 7 daga, birtist aðeins núna). Sendu hann
            viðtakanda sjálf(ur):
          </p>
          <p className={`${styles.link} ${styles.mono}`}>{state.link}</p>
        </>
      )}
    </form>
  );
}
