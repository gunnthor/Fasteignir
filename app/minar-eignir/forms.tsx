"use client";
import { useActionState } from "react";
import styles from "@/components/admin.module.css";
import { addPropertyAction, addWatchAction } from "./actions";

export function AddPropertyForm() {
  const [state, action, pending] = useActionState(addPropertyAction, undefined);
  return (
    <form action={action} className={styles.card}>
      <h2>Bæta við eign</h2>
      <p className={styles.inline} style={{ flexWrap: "wrap" }}>
        <label>
          Fastanúmer{" "}
          <input
            name="fastnum"
            inputMode="numeric"
            pattern="\d{7}"
            placeholder="2031234"
            required
            size={9}
          />
        </label>
        <label>
          Tengsl{" "}
          <select name="relation" defaultValue="following">
            <option value="owner">Mín eign</option>
            <option value="buying">Er að skoða kaup</option>
            <option value="following">Fylgist með</option>
            <option value="comparing">Til samanburðar</option>
          </select>
        </label>
        <label>
          Heiti (valfrjálst) <input name="label" maxLength={80} />
        </label>
        <label>
          <input type="checkbox" name="watch" value="1" defaultChecked /> Vakta
          breytingar
        </label>
        <button className={styles.small} disabled={pending}>
          Bæta við
        </button>
      </p>
      <small>
        Fastanúmer finnurðu á síðu eignarinnar eða í fasteignaskrá (sjö
        tölustafir).
      </small>
      {state?.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
      {state?.ok && <p role="status">{state.ok}</p>}
    </form>
  );
}

export function AddWatchForm() {
  const [state, action, pending] = useActionState(addWatchAction, undefined);
  return (
    <form action={action} className={styles.card}>
      <h2>Vakta götu eða póstnúmer</h2>
      <p className={styles.inline} style={{ flexWrap: "wrap" }}>
        <label>
          Tegund{" "}
          <select name="type" defaultValue="area">
            <option value="area">Póstnúmer</option>
            <option value="street">Gata</option>
          </select>
        </label>
        <label>
          Gata (ef gata){" "}
          <input name="key" maxLength={60} placeholder="Búðagerði" />
        </label>
        <label>
          Póstnúmer{" "}
          <input
            name="postcode"
            inputMode="numeric"
            pattern="\d{3}"
            size={4}
            required
          />
        </label>
        <label>
          Tíðni{" "}
          <select name="frequency" defaultValue="daily">
            <option value="instant">Strax</option>
            <option value="daily">Daglegt yfirlit</option>
            <option value="weekly">Vikulegt yfirlit</option>
          </select>
        </label>
        <button className={styles.small} disabled={pending}>
          Vakta
        </button>
      </p>
      {state?.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
      {state?.ok && <p role="status">{state.ok}</p>}
    </form>
  );
}
