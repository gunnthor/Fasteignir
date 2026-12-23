"use client";
// Forms of one property in Mínar eignir: records (renovations, expenses,
// inspections, quotes, projects), document upload and personal corrections.
import { useRouter } from "next/navigation";
import { startTransition, useActionState, useRef, useState } from "react";
import styles from "@/components/admin.module.css";
import {
  addRecordAction,
  saveAssumptionsAction,
  saveExclusionsAction,
  updateCorrectionsAction,
} from "../actions";

const KINDS: [string, string][] = [
  ["renovation", "Framkvæmd (lokið)"],
  ["expense", "Kostnaður"],
  ["inspection", "Ástandsskoðun"],
  ["quote", "Tilboð verktaka"],
  ["project", "Viðhaldsverkefni"],
];
const STATUSES: [string, string][] = [
  ["", "—"],
  ["planned", "Fyrirhugað"],
  ["in_progress", "Í vinnslu"],
  ["done", "Lokið"],
  ["declined", "Hafnað"],
];

function Result({
  state,
}: {
  state: { error?: string; ok?: string } | undefined;
}) {
  return (
    <>
      {state?.error && (
        <span className={styles.error} role="alert">
          {state.error}
        </span>
      )}
      {state?.ok && <span role="status">{state.ok}</span>}
    </>
  );
}

export function AddRecordForm({ property }: { property: number }) {
  const [state, action, pending] = useActionState(addRecordAction, undefined);
  return (
    <form action={action} className={styles.card} data-testid="record-form">
      <input type="hidden" name="property" value={property} />
      <p className={styles.inline} style={{ flexWrap: "wrap" }}>
        <label>
          Tegund{" "}
          <select name="kind" defaultValue="renovation">
            {KINDS.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label>
          Lýsing{" "}
          <input
            name="title"
            required
            maxLength={120}
            placeholder="t.d. Nýtt baðherbergi"
          />
        </label>
        <label>
          Byggingarhluti{" "}
          <input name="component" maxLength={60} placeholder="t.d. Bað" />
        </label>
        <label>
          Dagsetning <input name="happened_on" type="date" />
        </label>
        <label>
          Upphæð (kr.){" "}
          <input
            name="amount"
            inputMode="numeric"
            size={12}
            placeholder="t.d. 3.200.000"
          />
        </label>
        <label>
          Staða{" "}
          <select name="status" defaultValue="">
            {STATUSES.map(([v, l]) => (
              <option key={v} value={v}>
                {l}
              </option>
            ))}
          </select>
        </label>
        <label>
          Verktaki / skoðunaraðili <input name="contractor" maxLength={120} />
        </label>
      </p>
      <label style={{ display: "grid", gap: 4 }}>
        Athugasemdir
        <textarea name="notes" rows={2} maxLength={5000} />
      </label>
      <p className={styles.inline}>
        <button className={styles.small} disabled={pending}>
          Skrá færslu
        </button>
        <Result state={state} />
      </p>
    </form>
  );
}

// Uploads go to a route handler (files up to 10 MB do not fit the server
// action body limit); the page is refreshed afterwards.
export function UploadForm({
  property,
  records,
}: {
  property: number;
  records: { id: number; title: string }[];
}) {
  const router = useRouter();
  const ref = useRef<HTMLFormElement>(null);
  const [state, setState] = useState<{ error?: string; ok?: string }>();
  const [pending, setPending] = useState(false);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = new FormData(e.currentTarget);
    const file = form.get("file");
    if (file instanceof File && file.size > 10 * 1024 * 1024) {
      setState({ error: "Skrá má vera í mesta lagi 10 MB." });
      return;
    }
    setPending(true);
    setState(undefined);
    try {
      const r = await fetch("/api/minar-eignir/skjol", {
        method: "POST",
        body: form,
      });
      const body = (await r.json().catch(() => ({}))) as { error?: string };
      if (!r.ok) setState({ error: body.error ?? "Upphleðsla mistókst." });
      else {
        setState({ ok: "Skjal vistað." });
        ref.current?.reset();
        router.refresh();
      }
    } catch {
      setState({ error: "Upphleðsla mistókst. Reyndu aftur." });
    } finally {
      setPending(false);
    }
  }
  return (
    <form
      ref={ref}
      onSubmit={submit}
      className={styles.card}
      data-testid="upload-form"
    >
      <input type="hidden" name="property" value={property} />
      <p className={styles.inline} style={{ flexWrap: "wrap" }}>
        <label>
          Skrá{" "}
          <input
            name="file"
            type="file"
            required
            accept=".pdf,.jpg,.jpeg,.png,.webp,.csv,.xlsx,.xls,application/pdf,image/jpeg,image/png,image/webp,text/csv"
          />
        </label>
        <label>
          Lýsing <input name="description" maxLength={200} />
        </label>
        {records.length > 0 && (
          <label>
            Tengja færslu{" "}
            <select name="record" defaultValue="">
              <option value="">Engin</option>
              {records.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.title}
                </option>
              ))}
            </select>
          </label>
        )}
        <button className={styles.small} disabled={pending}>
          {pending ? "Hleð upp…" : "Hlaða upp"}
        </button>
      </p>
      <small>
        PDF, myndir (JPEG, PNG, WebP), CSV eða Excel, mest 10 MB á skrá.
      </small>
      <p className={styles.inline}>
        <Result state={state} />
      </p>
    </form>
  );
}

export function CorrectionsForm({
  property,
  register,
  corrections,
}: {
  property: number;
  register: {
    area_m2: number | null;
    rooms: number | null;
    built_year: number | null;
    property_type: string | null;
  };
  corrections: {
    area_m2?: number;
    rooms?: number;
    built_year?: number;
    property_type?: string;
    note?: string;
  };
}) {
  const [state, action, pending] = useActionState(
    updateCorrectionsAction,
    undefined,
  );
  const ph = (v: number | null) =>
    v === null ? "óþekkt" : `skrá: ${String(v).replace(".", ",")}`;
  return (
    <form
      action={action}
      className={styles.card}
      data-testid="corrections-form"
    >
      <input type="hidden" name="property" value={property} />
      <p className={styles.inline} style={{ flexWrap: "wrap" }}>
        <label>
          Stærð (m²){" "}
          <input
            name="area_m2"
            inputMode="decimal"
            size={11}
            placeholder={ph(register.area_m2)}
            defaultValue={
              corrections.area_m2 === undefined
                ? ""
                : String(corrections.area_m2).replace(".", ",")
            }
          />
        </label>
        <label>
          Herbergi{" "}
          <input
            name="rooms"
            inputMode="numeric"
            size={8}
            placeholder={ph(register.rooms)}
            defaultValue={corrections.rooms ?? ""}
          />
        </label>
        <label>
          Byggingarár{" "}
          <input
            name="built_year"
            inputMode="numeric"
            size={10}
            placeholder={ph(register.built_year)}
            defaultValue={corrections.built_year ?? ""}
          />
        </label>
        <label>
          Tegund{" "}
          <select
            name="property_type"
            defaultValue={corrections.property_type ?? ""}
          >
            <option value="">Eins og í skrá</option>
            <option value="apartment">Íbúð í fjölbýli</option>
            <option value="house">Sérbýli</option>
            <option value="other">Annað</option>
          </select>
        </label>
        <label>
          Skýring{" "}
          <input
            name="note"
            maxLength={300}
            size={30}
            defaultValue={corrections.note ?? ""}
            placeholder="t.d. skv. eignaskiptayfirlýsingu"
          />
        </label>
      </p>
      <p className={styles.inline}>
        <button className={styles.small} disabled={pending}>
          Vista leiðréttingu
        </button>
        <Result state={state} />
      </p>
      <small>
        Tómur reitur þýðir að gildið í opinberu skránni gildir. Leiðréttingin
        sést aðeins hjá þér.
      </small>
    </form>
  );
}

// Submitted without a form action: React resets a form after its action,
// which would empty a refused entry (D40).
function submitWithout(action: (data: FormData) => void) {
  return (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const data = new FormData(e.currentTarget);
    startTransition(() => action(data));
  };
}

// Own scenario assumptions in millions (§8.4, D40). No amounts suggested.
export function AssumptionsForm({
  property,
  fields,
}: {
  property: number;
  fields: { key: string; label: string; value: string }[];
}) {
  const [state, action, pending] = useActionState(
    saveAssumptionsAction,
    undefined,
  );
  return (
    <form
      onSubmit={submitWithout(action)}
      className={styles.card}
      data-testid="assumptions-form"
    >
      <input type="hidden" name="property" value={property} />
      <p className={styles.inline} style={{ flexWrap: "wrap" }}>
        {fields.map((f) => (
          <label key={f.key}>
            {f.label} (m.kr.){" "}
            <input
              name={f.key}
              inputMode="decimal"
              size={8}
              defaultValue={f.value}
              placeholder="engin"
            />
          </label>
        ))}
      </p>
      <p className={styles.inline}>
        <button className={styles.small} disabled={pending}>
          Vista forsendur
        </button>
        <Result state={state} />
      </p>
    </form>
  );
}

// Comparables to leave out of the user's own estimate (§8.4, D40).
export function ExclusionsForm({
  property,
  comparables,
  excluded,
}: {
  property: number;
  comparables: {
    key: string;
    address: string;
    detail: string;
    weight: string;
  }[];
  excluded: { key: string; address: string | null }[];
}) {
  const [state, action, pending] = useActionState(
    saveExclusionsAction,
    undefined,
  );
  return (
    <form onSubmit={submitWithout(action)} data-testid="exclusions-form">
      <input type="hidden" name="property" value={property} />
      <div className={styles.scroll}>
        <table className={styles.table}>
          <thead>
            <tr>
              <th>Útiloka</th>
              <th>Sambærileg sala</th>
              <th className="num">Vægi</th>
            </tr>
          </thead>
          <tbody>
            {excluded.map((x) => (
              <tr key={`x${x.key}`}>
                <td>
                  <input
                    type="checkbox"
                    name="exclude"
                    value={x.key}
                    defaultChecked
                    aria-label={`Útiloka ${x.address ?? x.key}`}
                  />
                </td>
                <td>
                  {x.address ?? x.key} <small>(útilokuð)</small>
                </td>
                <td className="num">—</td>
              </tr>
            ))}
            {comparables.map((c) => (
              <tr key={c.key}>
                <td>
                  <input
                    type="checkbox"
                    name="exclude"
                    value={c.key}
                    aria-label={`Útiloka ${c.address}`}
                  />
                </td>
                <td>
                  {c.address}
                  <br />
                  <small>{c.detail}</small>
                </td>
                <td className="num">{c.weight}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className={styles.inline}>
        <button className={styles.small} disabled={pending}>
          Vista útilokanir
        </button>
        <Result state={state} />
      </p>
    </form>
  );
}
