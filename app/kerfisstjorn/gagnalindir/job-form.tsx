"use client";
import { useActionState } from "react";
import styles from "@/components/admin.module.css";
import { FREQUENCY_LABEL } from "@/lib/admin/format";
import { FREQUENCIES, MAX_ATTEMPTS, TIMEOUT_MINUTES } from "@/lib/admin/rules";
import { saveJobSchedule } from "../actions";

type Props = {
  job: string;
  enabled: boolean;
  frequency: string;
  timeoutSeconds: number;
  maxAttempts: number;
};

export function JobScheduleForm(p: Props) {
  const [state, action, pending] = useActionState(saveJobSchedule, undefined);
  return (
    <form
      action={action}
      className={styles.inline}
      aria-label={`Áætlun ${p.job}`}
    >
      <input type="hidden" name="job" value={p.job} />
      <label>
        <input
          type="checkbox"
          name="enabled"
          value="1"
          defaultChecked={p.enabled}
        />{" "}
        Virkt
      </label>
      <label>
        Tíðni{" "}
        <select name="frequency" defaultValue={p.frequency}>
          {FREQUENCIES.map((f) => (
            <option key={f} value={f}>
              {FREQUENCY_LABEL[f] ?? f}
            </option>
          ))}
        </select>
      </label>
      <label>
        Tímamörk (mín.){" "}
        <input
          name="timeout"
          type="number"
          min={TIMEOUT_MINUTES.min}
          max={TIMEOUT_MINUTES.max}
          step={1}
          defaultValue={Math.max(1, Math.round(p.timeoutSeconds / 60))}
          className={styles.number}
          required
        />
      </label>
      <label>
        Tilraunir{" "}
        <input
          name="attempts"
          type="number"
          min={MAX_ATTEMPTS.min}
          max={MAX_ATTEMPTS.max}
          step={1}
          defaultValue={p.maxAttempts}
          className={styles.number}
          required
        />
      </label>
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
