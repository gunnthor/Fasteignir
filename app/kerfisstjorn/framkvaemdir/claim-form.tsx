"use client";
// Record a renovation fact from a permit or other record, or correct a claim
// (the corrected claim is kept as rejected with a pointer to this one).
import { useActionState } from "react";
import styles from "@/components/admin.module.css";
import { addRenovationAdminAction } from "../actions";

type Options = Record<string, string>;
export type ClaimDefaults = {
  fastnum: string;
  component: string;
  action: string;
  stage: string;
  extent: string;
  scope: string;
  yearFrom: string;
  yearTo: string;
  supersedes: number | null;
};

export function ClaimForm({
  defaults,
  sources,
  components,
  actions,
  stages,
  scopes,
}: {
  defaults: ClaimDefaults;
  sources: Options;
  components: Options;
  actions: Options;
  stages: Options;
  scopes: Options;
}) {
  const [state, action, pending] = useActionState(
    addRenovationAdminAction,
    undefined,
  );
  const options = (m: Options) =>
    Object.entries(m).map(([k, v]) => (
      <option key={k} value={k}>
        {v}
      </option>
    ));
  return (
    <form
      action={action}
      className={styles.form}
      data-testid="renovation-admin-form"
      key={`${defaults.fastnum}-${defaults.supersedes ?? ""}`}
    >
      {defaults.supersedes !== null && (
        <p>
          Leiðréttir færslu <strong>#{defaults.supersedes}</strong>; hún verður
          geymd sem hafnað með vísun í nýju færsluna.
          <input type="hidden" name="supersedes" value={defaults.supersedes} />
        </p>
      )}
      <label>
        Fastanúmer
        <input
          name="fastnum"
          defaultValue={defaults.fastnum}
          inputMode="numeric"
          pattern="\d{7}"
          required
        />
      </label>
      <label>
        Byggingarhluti
        <select name="component" defaultValue={defaults.component} required>
          <option value="" disabled>
            Veldu
          </option>
          {options(components)}
        </select>
      </label>
      <label>
        Verk
        <select name="action" defaultValue={defaults.action}>
          {options(actions)}
        </select>
      </label>
      <label>
        Staða
        <select name="stage" defaultValue={defaults.stage}>
          {options(stages)}
        </select>
      </label>
      <label>
        Umfang
        <select name="extent" defaultValue={defaults.extent}>
          <option value="full">Allt</option>
          <option value="partial">Að hluta</option>
          <option value="unknown">Óvíst</option>
        </select>
      </label>
      <label>
        Hvar
        <select name="scope" defaultValue={defaults.scope}>
          {options(scopes)}
        </select>
      </label>
      <label>
        Ár
        <input
          name="yearFrom"
          defaultValue={defaults.yearFrom}
          inputMode="numeric"
        />
      </label>
      <label>
        Til árs
        <input
          name="yearTo"
          defaultValue={defaults.yearTo}
          inputMode="numeric"
        />
      </label>
      <label>
        Heimild
        <select name="source" defaultValue="permit">
          {options(sources)}
        </select>
      </label>
      <label>
        Nánar um heimild
        <input
          name="label"
          maxLength={80}
          placeholder="t.d. byggingarleyfi BN051234"
        />
      </label>
      <label>
        Dagsetning heimildar
        <input name="date" placeholder="t.d. 2021 eða 3.6.2021" />
      </label>
      <button className={styles.small} disabled={pending}>
        {defaults.supersedes !== null
          ? "Skrá leiðréttingu"
          : "Skrá og staðfesta"}
      </button>
      {state?.error && (
        <span className={styles.bad} role="alert">
          {state.error}
        </span>
      )}
      {state?.ok && <span role="status">{state.ok}</span>}
    </form>
  );
}
