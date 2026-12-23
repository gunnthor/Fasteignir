"use client";
// Save the current advertisement search as a watch (Vöktun) from
// /auglysingar. The key is the canonical filter query computed on the
// server (lib/listing-search.ts savedSearchKey).
import { useActionState } from "react";
import { saveSearchAction } from "@/app/auglysingar/actions";
import styles from "./listing-market.module.css";

export function SaveSearch({
  searchKey,
  description,
}: {
  searchKey: string;
  description: string;
}) {
  const [state, action, pending] = useActionState(saveSearchAction, undefined);
  return (
    <details className={`panel ${styles.save}`} data-testid="save-search">
      <summary>Vista leit og fá tilkynningar</summary>
      <form action={action} className={styles.saveForm}>
        <input type="hidden" name="key" value={searchKey} />
        <label>
          Heiti
          <input name="label" maxLength={80} defaultValue={description} />
        </label>
        <fieldset>
          <legend>Láta vita um</legend>
          <div className={styles.checks}>
            <label>
              <input type="checkbox" name="ny" value="1" defaultChecked /> nýjar
              auglýsingar
            </label>
            <label>
              <input type="checkbox" name="verd" value="1" defaultChecked />{" "}
              verðbreytingar
            </label>
            <label>
              <input type="checkbox" name="lok" value="1" /> tekið úr sölu eða
              selt
            </label>
          </div>
        </fieldset>
        <label>
          Tíðni
          <select name="frequency" defaultValue="daily">
            <option value="instant">Strax í tölvupósti</option>
            <option value="daily">Daglegt yfirlit</option>
            <option value="weekly">Vikulegt yfirlit</option>
            <option value="web">Aðeins á vefnum</option>
          </select>
        </label>
        <div className={styles.actions}>
          <button className={styles.primary} disabled={pending}>
            Vista leit
          </button>
          {state?.error && (
            <span role="alert" className={styles.saveError}>
              {state.error}
            </span>
          )}
          {state?.ok && <span role="status">{state.ok}</span>}
        </div>
        <p className="micro">
          Tilkynningar ná til auglýsinga sem passa örugglega við síurnar; eignir
          þar sem gögn vantar eru ekki taldar með. Vistaðar leitir og vöktun eru
          á <a href="/minar-eignir">Mínum eignum</a>. Enginn tölvupóstur er
          sendur fyrr en kerfisstjóri virkjar póstsendingar.
        </p>
      </form>
    </details>
  );
}
