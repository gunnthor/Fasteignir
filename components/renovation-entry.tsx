"use client";
// "Skrá framkvæmdir" on the property page (D29): paste a text (an
// advertisement, an inspection report, minutes of a residents' meeting) and
// pick the renovations found in it, or enter one by hand. Saved claims wait
// for an administrator; the pasted text itself is not stored.
import {
  startTransition,
  useActionState,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  renovationManualAction,
  renovationTextAction,
} from "@/app/eign/actions";

type Options = Record<string, string>;

export function RenovationEntry({
  fastnum,
  sources,
  components,
  actions,
  stages,
  scopes,
}: {
  fastnum: string;
  sources: Options;
  components: Options;
  actions: Options;
  stages: Options;
  scopes: Options;
}) {
  const [preview, previewAction, previewing] = useActionState(
    renovationTextAction,
    undefined,
  );
  const [manual, manualAction, saving] = useActionState(
    renovationManualAction,
    undefined,
  );
  // Submitted by hand so a rejected entry keeps what was typed (a form
  // action would reset the fields); cleared once it is saved.
  const manualForm = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (manual?.ok) manualForm.current?.reset();
  }, [manual]);
  const [body, setBody] = useState("");
  const [date, setDate] = useState("");
  const [source, setSource] = useState("auglysing");
  const [label, setLabel] = useState("");
  const options = (m: Options) =>
    Object.entries(m).map(([k, v]) => (
      <option key={k} value={k}>
        {v}
      </option>
    ));
  const claims = preview?.claims ?? [];
  return (
    <details className="renovation-entry" data-testid="renovation-entry">
      <summary>Skrá framkvæmdir</summary>
      <p className="micro">
        Þekkir þú framkvæmdasögu hússins eða íbúðarinnar? Límdu inn texta, t.d.
        úr söluauglýsingu eða ástandsskýrslu, og veldu það sem á við, eða skráðu
        framkvæmd handvirkt. Færslur birtast öðrum og nýtast í leit og
        viðhaldsáætlun þegar kerfisstjóri hefur staðfest þær. Textinn sjálfur er
        ekki vistaður, aðeins framkvæmdirnar og stutt tilvitnun.
      </p>

      <form action={previewAction} className="renovation-form">
        <input type="hidden" name="fastnum" value={fastnum} />
        <h3>Úr texta</h3>
        <label>
          Texti
          <textarea
            name="text"
            rows={6}
            maxLength={8000}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder="t.d. Þak endurnýjað árið 2019. Skipt um alla glugga 2015. Skolplagnir fóðraðar."
            required
          />
        </label>
        <div className="renovation-row">
          <label>
            Heimild
            <select
              name="source"
              value={source}
              onChange={(e) => setSource(e.target.value)}
            >
              {options(sources)}
            </select>
          </label>
          <label>
            Nánar um heimild (valfrjálst)
            <input
              name="label"
              maxLength={80}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="t.d. auglýsing á fasteignir.is"
            />
          </label>
          <label>
            Dagsetning texta
            <input
              name="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              placeholder="t.d. 2023 eða 14.5.2023"
              inputMode="numeric"
              aria-describedby="renovation-date-hint"
            />
          </label>
        </div>
        <small id="renovation-date-hint" className="micro">
          Dagsetningin þarf til að skilja „fyrir fimm árum“ og „í fyrra“.
        </small>
        {claims.length > 0 && (
          <fieldset data-testid="renovation-preview">
            <legend>Framkvæmdir sem fundust — veldu þær sem á að skrá</legend>
            {claims.map((c) => (
              <label key={c.index} className="renovation-claim">
                <input
                  type="checkbox"
                  name="pick"
                  value={c.index}
                  defaultChecked
                />
                <span>
                  {c.label}
                  {c.evidence && <small>„{c.evidence}“</small>}
                </span>
              </label>
            ))}
          </fieldset>
        )}
        <div className="renovation-actions">
          <button
            className={claims.length ? "text-button" : "primary-button"}
            name="intent"
            value="preview"
            disabled={previewing}
          >
            Greina texta
          </button>
          {claims.length > 0 && (
            <button
              className="primary-button"
              name="intent"
              value="save"
              disabled={previewing}
            >
              Vista valdar færslur
            </button>
          )}
        </div>
        {preview?.error && (
          <p className="form-error" role="alert">
            {preview.error}
          </p>
        )}
        {preview?.ok && (
          <p className="form-ok" role="status">
            {preview.ok}
          </p>
        )}
      </form>

      <form
        ref={manualForm}
        className="renovation-form"
        onSubmit={(e) => {
          e.preventDefault();
          const data = new FormData(e.currentTarget);
          startTransition(() => manualAction(data));
        }}
      >
        <input type="hidden" name="fastnum" value={fastnum} />
        <h3>Handvirkt</h3>
        <div className="renovation-row">
          <label>
            Byggingarhluti
            <select name="component" required defaultValue="">
              <option value="" disabled>
                Veldu
              </option>
              {options(components)}
            </select>
          </label>
          <label>
            Verk
            <select name="action" defaultValue="replacement">
              {options(actions)}
            </select>
          </label>
          <label>
            Staða
            <select name="stage" defaultValue="completed">
              {options(stages)}
            </select>
          </label>
          <label>
            Umfang
            <select name="extent" defaultValue="full">
              <option value="full">Allt</option>
              <option value="partial">Að hluta</option>
              <option value="unknown">Óvíst</option>
            </select>
          </label>
          <label>
            Hvar
            <select name="scope" defaultValue="building">
              {options(scopes)}
            </select>
          </label>
          <label>
            Ár
            <input
              name="yearFrom"
              inputMode="numeric"
              placeholder="t.d. 2019"
            />
          </label>
          <label>
            Til árs (ef verkið stóð lengur)
            <input name="yearTo" inputMode="numeric" />
          </label>
          <label>
            Heimild
            <select name="source" defaultValue="eigandi">
              {options(sources)}
            </select>
          </label>
          <label>
            Nánar um heimild (valfrjálst)
            <input name="label" maxLength={80} />
          </label>
          <label>
            Dagsetning heimildar
            <input name="date" placeholder="valfrjálst" />
          </label>
        </div>
        <div className="renovation-actions">
          <button className="primary-button" disabled={saving}>
            Skrá framkvæmd
          </button>
        </div>
        {manual?.error && (
          <p className="form-error" role="alert">
            {manual.error}
          </p>
        )}
        {manual?.ok && (
          <p className="form-ok" role="status">
            {manual.ok}
          </p>
        )}
      </form>
    </details>
  );
}
