"use client";
import { useActionState } from "react";
import styles from "@/components/admin.module.css";
import type { Assumption } from "@/lib/maintenance-assumptions";
import { saveAssumption } from "../actions";

export function AssumptionForm({ a }: { a: Assumption }) {
  const [state, action, pending] = useActionState(saveAssumption, undefined);
  const id = (f: string) => `${f}-${a.component}`;
  return (
    <form action={action} className={styles.inline}>
      <input type="hidden" name="component" value={a.component} />
      {(
        [
          ["min", "Minnsta", a.min],
          ["typical", "Dæmigerð", a.typical],
          ["max", "Mesta", a.max],
        ] as const
      ).map(([name, label, value]) => (
        <label key={name} htmlFor={id(name)}>
          <span className="sr-only">
            {label} ending, {a.component}
          </span>
          <input
            id={id(name)}
            name={name}
            defaultValue={value}
            inputMode="numeric"
            size={3}
            required
            aria-label={`${label} ending, ${a.component}`}
          />
        </label>
      ))}
      <select
        name="basis"
        defaultValue={a.basis}
        aria-label={`Grundvöllur, ${a.component}`}
      >
        <option value="assumption">Forsenda</option>
        <option value="verified">Staðfest heimild</option>
      </select>
      <input
        name="source"
        defaultValue={a.source}
        size={24}
        maxLength={200}
        required
        aria-label={`Heimild, ${a.component}`}
      />
      <input
        name="note"
        defaultValue={a.note ?? ""}
        size={18}
        maxLength={500}
        placeholder="Athugasemd"
        aria-label={`Athugasemd, ${a.component}`}
      />
      <button className={styles.small} disabled={pending}>
        Vista
      </button>
      {state?.error && (
        <span className={styles.error} role="alert">
          {state.error}
        </span>
      )}
      {state?.ok && <span role="status">{state.ok}</span>}
    </form>
  );
}
