"use client";
import { useActionState } from "react";
import styles from "@/components/admin.module.css";
import { saveSetting } from "../actions";

type Props = {
  settingKey: string;
  label: string;
  kind: "number" | "integer" | "boolean" | "text";
  value: string;
};

export function SettingForm({ settingKey, label, kind, value }: Props) {
  const [state, action, pending] = useActionState(saveSetting, undefined);
  const id = `setting-${settingKey.replace(/[^a-z0-9]/gu, "-")}`;
  return (
    <form action={action} className={styles.inline}>
      <input type="hidden" name="key" value={settingKey} />
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      {kind === "boolean" ? (
        <select id={id} name="value" defaultValue={value}>
          <option value="true">Já</option>
          <option value="false">Nei</option>
        </select>
      ) : (
        <input
          id={id}
          name="value"
          defaultValue={value}
          inputMode={kind === "text" ? "text" : "decimal"}
          size={kind === "text" ? 24 : 8}
          required={kind !== "text"}
        />
      )}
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
