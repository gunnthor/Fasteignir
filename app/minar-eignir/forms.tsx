"use client";
import { startTransition, useActionState, useState } from "react";
import styles from "@/components/admin.module.css";
import {
  addPropertyAction,
  addWatchAction,
  setEmailAction,
  updatePropertyDetailsAction,
  updateWatchAction,
} from "./actions";

type Option = { value: string; label: string };

// One watch's settings (D39): how often, and which changes. The options
// come from the server page (lib/app/notification-prefs.ts).
export function WatchSettingsForm({
  id,
  frequency,
  events,
  frequencies,
  eventOptions,
}: {
  id: number;
  frequency: string;
  events: string[];
  frequencies: Option[];
  eventOptions: Option[];
}) {
  const [state, action, pending] = useActionState(updateWatchAction, undefined);
  // Controlled and submitted without a form action: React resets a form
  // after its action, which would put the select back on its first option
  // and lose a refused choice.
  const [freq, setFreq] = useState(frequency);
  const [chosen, setChosen] = useState(events);
  return (
    <form
      data-testid="watch-settings"
      onSubmit={(e) => {
        e.preventDefault();
        const data = new FormData(e.currentTarget);
        startTransition(() => action(data));
      }}
    >
      <input type="hidden" name="id" value={id} />
      <p className={styles.inline} style={{ flexWrap: "wrap" }}>
        <label>
          <span className="sr-only">Tíðni</span>
          <select
            name="frequency"
            value={freq}
            onChange={(e) => setFreq(e.target.value)}
          >
            {frequencies.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <button className={styles.small} disabled={pending}>
          Vista
        </button>
      </p>
      <details>
        <summary>Láta vita um ({events.length})</summary>
        <fieldset style={{ border: 0, margin: 0, padding: 0 }}>
          <legend className="sr-only">Láta vita um</legend>
          {eventOptions.map((o) => (
            <label key={o.value} style={{ display: "block" }}>
              <input
                type="checkbox"
                name="event"
                value={o.value}
                checked={chosen.includes(o.value)}
                onChange={(e) =>
                  setChosen((c) =>
                    e.target.checked
                      ? [...c, o.value]
                      : c.filter((x) => x !== o.value),
                  )
                }
              />{" "}
              {o.label}
            </label>
          ))}
        </fieldset>
      </details>
      {state?.error && (
        <p className={styles.error} role="alert">
          {state.error}
        </p>
      )}
      {state?.ok && <p role="status">{state.ok}</p>}
    </form>
  );
}

// The account-wide email switch (D39).
export function EmailPreferenceForm({ on }: { on: boolean }) {
  const [state, action, pending] = useActionState(setEmailAction, undefined);
  return (
    <form action={action} data-testid="email-preference">
      <input type="hidden" name="email" value={on ? "0" : "1"} />
      <button className={styles.small} disabled={pending}>
        {on ? "Hætta að fá tölvupóst" : "Fá tilkynningar í tölvupósti"}
      </button>
      {state?.ok && <p role="status">{state.ok}</p>}
    </form>
  );
}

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
            <option value="instant">Strax í tölvupósti</option>
            <option value="daily">Daglegt yfirlit</option>
            <option value="weekly">Vikulegt yfirlit</option>
            <option value="web">Aðeins á vefnum</option>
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

export function PropertyDetailsForm({
  id,
  purchasePrice,
  purchaseDate,
  ownershipPct,
  notes,
}: {
  id: number;
  purchasePrice: number | null;
  purchaseDate: string | null;
  ownershipPct: number | null;
  notes: string | null;
}) {
  const [state, action, pending] = useActionState(
    updatePropertyDetailsAction,
    undefined,
  );
  return (
    <form action={action} className={styles.card}>
      <input type="hidden" name="id" value={id} />
      <p className={styles.inline} style={{ flexWrap: "wrap" }}>
        <label>
          Kaupverð (kr.){" "}
          <input
            name="purchase_price"
            inputMode="numeric"
            size={14}
            defaultValue={purchasePrice ?? ""}
            placeholder="t.d. 52.900.000"
          />
        </label>
        <label>
          Kaupdagur{" "}
          <input
            name="purchase_date"
            type="date"
            defaultValue={purchaseDate ?? ""}
          />
        </label>
        <label>
          Eignarhlutur (%){" "}
          <input
            name="ownership_pct"
            inputMode="decimal"
            size={6}
            defaultValue={
              ownershipPct === null
                ? ""
                : String(ownershipPct).replace(".", ",")
            }
            placeholder="100"
          />
        </label>
      </p>
      <label style={{ display: "grid", gap: 4 }}>
        Athugasemdir (aðeins þú sérð þær)
        <textarea
          name="notes"
          rows={3}
          maxLength={5000}
          defaultValue={notes ?? ""}
        />
      </label>
      <p className={styles.inline}>
        <button className={styles.small} disabled={pending}>
          Vista
        </button>
        {state?.error && (
          <span className={styles.error} role="alert">
            {state.error}
          </span>
        )}
        {state?.ok && <span role="status">{state.ok}</span>}
      </p>
    </form>
  );
}
