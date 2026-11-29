"use client";
// "Mín vaktarsvæði": the list of monitoring areas, the editor for the active
// one and the dialog that turns drafts into a verified Eignavakt.
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import {
  BellRing,
  Circle,
  Crosshair,
  Hexagon,
  Locate,
  MailCheck,
  Trash2,
} from "lucide-react";
import {
  MAX_RADIUS,
  MIN_RADIUS,
  areaSize,
  formatArea,
  formatDistance,
  type AreaGeometry,
} from "@/lib/geo";
import {
  describeFilters,
  normalizeWatchFilters,
  requiredFields,
  type ListingFilters,
  type WatchFilters,
} from "@/lib/listing-filter";
import type { ListingType } from "@/lib/listing-types";
import {
  AREA_COLORS,
  AREA_NAME_MAX,
  MAX_AREAS,
  type WatchArea,
} from "@/lib/watch";
import type { DeviceLink } from "@/lib/watch-drafts";

export const geometrySummary = (g: AreaGeometry) =>
  g.kind === "circle"
    ? `Hringur · ${formatDistance(g.radius)} radíus`
    : `Svæði · ${g.ring.length} hornpunktar · ${formatArea(areaSize(g))}`;

export type SyncState = "draft" | "synced" | "saving" | "error";

const TYPE_OPTIONS: [ListingType, string][] = [
  ["apartment", "Fjölbýli"],
  ["house", "Einbýli"],
  ["terraced", "Rað-/parhús"],
  ["other", "Annað"],
];

function numberField(v: number | null, scale = 1) {
  return v === null
    ? ""
    : String(Math.round((v / scale) * 10) / 10).replace(".", ",");
}
function parseField(s: string, scale = 1) {
  const n = Number(s.replace(/\./g, "").replace(",", "."));
  return s.trim() === "" || !Number.isFinite(n) ? null : Math.round(n * scale);
}

// Text input for an optional number; keeps the user's typing and commits on blur,
// but follows outside changes (e.g. "Nota sömu síur og á kortinu").
function NumberInput({
  value,
  scale = 1,
  onCommit,
  mode = "numeric",
}: {
  value: number | null;
  scale?: number;
  onCommit: (v: number | null) => void;
  mode?: "numeric" | "decimal";
}) {
  const [text, setText] = useState(numberField(value, scale)),
    focused = useRef(false);
  useEffect(() => {
    if (!focused.current) setText(numberField(value, scale));
  }, [value, scale]);
  return (
    <input
      inputMode={mode}
      className="watch-input"
      value={text}
      onFocus={() => (focused.current = true)}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        focused.current = false;
        onCommit(parseField(text, scale));
      }}
    />
  );
}

function AreaEditor({
  area,
  count,
  onChange,
  onDelete,
  onFit,
  onCenter,
  mapFilters,
  onDone,
}: {
  area: WatchArea;
  count: number;
  onChange: (a: WatchArea) => void;
  onDelete: () => void;
  onFit: () => void;
  onCenter: () => void;
  mapFilters: ListingFilters;
  onDone: () => void;
}) {
  const f = area.filters,
    set = (patch: Partial<WatchFilters>) =>
      onChange({ ...area, filters: normalizeWatchFilters({ ...f, ...patch }) }),
    g = area.geometry,
    needs = requiredFields(f);
  return (
    <div className="watch-editor" data-area={area.id}>
      <div className="watch-editor-head">
        <label className="field-label" htmlFor={`name-${area.id}`}>
          Nafn svæðis
        </label>
        <input
          id={`name-${area.id}`}
          className="watch-input"
          value={area.name}
          maxLength={AREA_NAME_MAX}
          onChange={(e) => onChange({ ...area, name: e.target.value })}
          onBlur={(e) =>
            !e.target.value.trim() && onChange({ ...area, name: "Vaktarsvæði" })
          }
        />
      </div>
      <fieldset className="watch-colors">
        <legend className="sr-only">Litur svæðis</legend>
        {AREA_COLORS.map((c, i) => (
          <label key={c} className="watch-color" style={{ background: c }}>
            <input
              type="radio"
              name={`color-${area.id}`}
              checked={area.color === c}
              onChange={() => onChange({ ...area, color: c })}
            />
            <span className="sr-only">Litur {i + 1}</span>
          </label>
        ))}
      </fieldset>
      <p className="watch-geometry">
        {g.kind === "circle" ? (
          <Circle size={15} aria-hidden />
        ) : (
          <Hexagon size={15} aria-hidden />
        )}
        {geometrySummary(g)}
      </p>
      {g.kind === "circle" ? (
        <>
          <label className="field-label" htmlFor={`radius-${area.id}`}>
            Radíus: {formatDistance(g.radius)}
          </label>
          <input
            id={`radius-${area.id}`}
            type="range"
            className="watch-range"
            min={MIN_RADIUS}
            max={Math.min(MAX_RADIUS, 10_000)}
            step={50}
            value={Math.min(g.radius, 10_000)}
            aria-valuetext={formatDistance(g.radius)}
            onChange={(e) =>
              onChange({
                ...area,
                geometry: { ...g, radius: Number(e.target.value) },
              })
            }
          />
          <p className="micro">
            Dragðu miðjuna til að færa hringinn og punktinn á brúninni til að
            breyta stærðinni.
          </p>
          <button className="text-button" onClick={onCenter}>
            <Crosshair size={15} aria-hidden /> Færa hringinn á miðju kortsins
          </button>
        </>
      ) : (
        <p className="micro">
          Dragðu hornpunkta til að breyta lögun, dragðu hálfgagnsæju punktana
          til að bæta við hornpunkti og tvísmelltu á hornpunkt til að eyða
          honum.
        </p>
      )}

      <fieldset className="watch-filters">
        <legend>Eignir sem þú vilt fá tilkynningar um</legend>
        <div className="watch-types">
          {TYPE_OPTIONS.map(([t, label]) => (
            <label key={t} className="watch-check">
              <input
                type="checkbox"
                checked={f.types.includes(t)}
                onChange={(e) =>
                  set({
                    types: e.target.checked
                      ? [...f.types, t]
                      : f.types.filter((x) => x !== t),
                  })
                }
              />
              {label}
            </label>
          ))}
        </div>
        <div className="watch-pair">
          <label>
            <span>Stærð frá (m²)</span>
            <NumberInput
              value={f.minSize}
              onCommit={(v) => set({ minSize: v })}
            />
          </label>
          <label>
            <span>til (m²)</span>
            <NumberInput
              value={f.maxSize}
              onCommit={(v) => set({ maxSize: v })}
            />
          </label>
        </div>
        <div className="watch-pair">
          <label>
            <span>Verð frá (m.kr.)</span>
            <NumberInput
              value={f.minPrice}
              scale={1e6}
              mode="decimal"
              onCommit={(v) => set({ minPrice: v })}
            />
          </label>
          <label>
            <span>til (m.kr.)</span>
            <NumberInput
              value={f.maxPrice}
              scale={1e6}
              mode="decimal"
              onCommit={(v) => set({ maxPrice: v })}
            />
          </label>
        </div>
        <div className="watch-pair">
          <label>
            <span>Herbergi, minnst</span>
            <select
              className="watch-input"
              value={f.minRooms ?? ""}
              onChange={(e) =>
                set({
                  minRooms: e.target.value ? Number(e.target.value) : null,
                })
              }
            >
              <option value="">Öll</option>
              {[1, 2, 3, 4, 5, 6].map((n) => (
                <option key={n} value={n}>
                  {n}+
                </option>
              ))}
            </select>
          </label>
          <label>
            <span>Svefnherbergi, minnst</span>
            <select
              className="watch-input"
              value={f.minBedrooms ?? ""}
              onChange={(e) =>
                set({
                  minBedrooms: e.target.value ? Number(e.target.value) : null,
                })
              }
            >
              <option value="">Öll</option>
              {[1, 2, 3, 4, 5].map((n) => (
                <option key={n} value={n}>
                  {n}+
                </option>
              ))}
            </select>
          </label>
        </div>
        <button
          className="text-button"
          onClick={() =>
            onChange({ ...area, filters: normalizeWatchFilters(mapFilters) })
          }
        >
          Nota sömu síur og á kortinu
        </button>
        {needs.length > 0 && (
          <p className="micro">
            Eignir án upplýsinga um {needs.join(", ")} teljast ekki með meðan
            sían er virk.
          </p>
        )}
      </fieldset>

      <label className="switch-row watch-enabled">
        <input
          type="checkbox"
          checked={area.enabled}
          onChange={(e) => onChange({ ...area, enabled: e.target.checked })}
        />
        <span>
          {area.enabled ? "Vöktun virk á þessu svæði" : "Hlé á vöktun"}
        </span>
      </label>
      <p className="watch-count" role="status">
        <strong>{count}</strong> {count === 1 ? "eign" : "eignir"} á markaði
        núna innan svæðisins passa við síurnar. Tilkynningar berast um eignir
        sem birtast eftir að vöktun hefst.
      </p>
      <div className="watch-editor-actions">
        <button className="secondary-button" onClick={onDone}>
          Lokið
        </button>
        <button className="text-button" onClick={onFit}>
          <Locate size={15} aria-hidden /> Sýna á korti
        </button>
        <button className="text-button danger-text" onClick={onDelete}>
          <Trash2 size={15} aria-hidden /> Eyða svæði
        </button>
      </div>
    </div>
  );
}

export function WatchPanel({
  areas,
  activeArea,
  counts,
  link,
  sync,
  monitoring,
  mapFilters,
  drawing,
  onActivate,
  onChange,
  onDelete,
  onFit,
  onCenter,
  onStartDraw,
  onSave,
}: {
  areas: WatchArea[];
  activeArea: string | null;
  counts: Record<string, number>;
  link: DeviceLink | null;
  sync: SyncState;
  monitoring: boolean;
  mapFilters: ListingFilters;
  drawing: boolean;
  onActivate: (id: string | null) => void;
  onChange: (a: WatchArea) => void;
  onDelete: (id: string) => void;
  onFit: (id: string) => void;
  onCenter: (id: string) => void;
  onStartDraw: (mode: "circle" | "polygon") => void;
  onSave: () => void;
}) {
  const active = areas.find((a) => a.id === activeArea);
  return (
    <div className="watch-panel">
      {link ? (
        <div className="watch-status synced">
          <BellRing size={18} aria-hidden />
          <div>
            <strong>Eignavakt virk</strong>
            <span className="micro">
              Tilkynningar á {link.email} ·{" "}
              {sync === "saving"
                ? "vista breytingar…"
                : sync === "error"
                  ? "breytingar vistuðust ekki"
                  : "breytingar vistast sjálfkrafa"}
            </span>
          </div>
          <Link className="text-button" href="/eignavakt/stjorna">
            Stjórna
          </Link>
        </div>
      ) : (
        <div className="watch-status">
          <div>
            <strong>
              {areas.length ? "Drög í þessum vafra" : "Engin vaktarsvæði enn"}
            </strong>
            <span className="micro">
              {areas.length
                ? "Svæðin eru ekki vöktuð fyrr en þú vistar og staðfestir netfang."
                : "Teiknaðu svæði á kortinu til að byrja."}
            </span>
          </div>
        </div>
      )}
      {!monitoring && (
        <p className="notice">
          Tölvupósttilkynningar eru ekki komnar í gagnið. Þú getur teiknað og
          geymt svæði í þessum vafra; þau verða tilbúin þegar tilkynningar opna.
        </p>
      )}

      {active ? (
        <AreaEditor
          key={active.id}
          area={active}
          count={counts[active.id] ?? 0}
          onChange={onChange}
          onDelete={() => onDelete(active.id)}
          onFit={() => onFit(active.id)}
          onCenter={() => onCenter(active.id)}
          mapFilters={mapFilters}
          onDone={() => onActivate(null)}
        />
      ) : (
        <>
          {areas.length === 0 && (
            <ol className="watch-steps">
              <li>
                <strong>Teiknaðu hring</strong> utan um hverfi sem þér líst á:
                smelltu og dragðu út frá miðjunni (eða pikkaðu einu sinni).
              </li>
              <li>
                <strong>Veldu síur</strong>, t.d. tegund, stærð og hámarksverð.
              </li>
              <li>
                <strong>Vistaðu eignavakt</strong> og staðfestu netfangið. Þú
                færð póst þegar ný eign birtist á svæðinu.
              </li>
            </ol>
          )}
          {areas.length > 0 && (
            <ul className="watch-list">
              {areas.map((a) => (
                <li key={a.id} className={a.enabled ? "" : "off"}>
                  <button
                    className="watch-item"
                    onClick={() => {
                      onActivate(a.id);
                      onFit(a.id);
                    }}
                  >
                    <span
                      className="watch-dot"
                      style={{ background: a.color }}
                      aria-hidden
                    />
                    <span className="watch-item-text">
                      <strong>{a.name}</strong>
                      <span className="micro">
                        {geometrySummary(a.geometry)}
                      </span>
                      <span className="micro">
                        {describeFilters(a.filters)}
                      </span>
                    </span>
                    <span className="watch-item-count">
                      {a.enabled ? `${counts[a.id] ?? 0} á markaði` : "Hlé"}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <div className="watch-draw-buttons">
            <button
              className="secondary-button"
              disabled={drawing || areas.length >= MAX_AREAS}
              onClick={() => onStartDraw("circle")}
            >
              <Circle size={16} aria-hidden /> Teikna hring
            </button>
            <button
              className="secondary-button"
              disabled={drawing || areas.length >= MAX_AREAS}
              onClick={() => onStartDraw("polygon")}
            >
              <Hexagon size={16} aria-hidden /> Teikna svæði
            </button>
          </div>
          {areas.length >= MAX_AREAS && (
            <p className="micro">Mest {MAX_AREAS} vaktarsvæði.</p>
          )}
          {!link && areas.length > 0 && (
            <button className="primary-button" onClick={onSave}>
              <MailCheck size={18} aria-hidden /> Vista eignavakt
            </button>
          )}
          <p className="micro">
            Eignir án nákvæmrar staðsetningar eru ekki teknar með í vöktun.{" "}
            <Link className="inline-link" href="/eignavakt">
              Um eignavaktina
            </Link>
          </p>
        </>
      )}
    </div>
  );
}

export function SaveDialog({
  open,
  areas,
  monitoring,
  onClose,
}: {
  open: boolean;
  areas: WatchArea[];
  monitoring: boolean;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null),
    [email, setEmail] = useState(""),
    [mode, setMode] = useState<"instant" | "daily">("instant"),
    [state, setState] = useState<"idle" | "sending" | "sent">("idle"),
    [error, setError] = useState("");
  useEffect(() => {
    const d = dialog.current;
    if (!d) return;
    if (open && !d.open) {
      setState("idle");
      setError("");
      d.showModal();
    } else if (!open && d.open) d.close();
  }, [open]);
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setState("sending");
    setError("");
    try {
      const response = await fetch("/api/eignavakt/subscribe", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          mode,
          areas,
          website: new FormData(e.currentTarget).get("website") ?? "",
        }),
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok)
        throw Error(body.error ?? "Ekki tókst að vista. Reyndu aftur.");
      setState("sent");
    } catch (err) {
      setError((err as Error).message);
      setState("idle");
    }
  }
  return (
    <dialog
      ref={dialog}
      className="watch-dialog panel"
      onClose={onClose}
      aria-labelledby="save-title"
    >
      <h2 id="save-title">Fá tilkynningar um nýjar eignir</h2>
      {state === "sent" ? (
        <div role="status">
          <p>
            <strong>Athugaðu pósthólfið.</strong> Við sendum staðfestingarhlekk
            á {email}. Vöktun hefst þegar þú smellir á hann; hlekkurinn gildir í
            48 klukkustundir.
          </p>
          <p className="micro">
            Finnurðu ekki póstinn? Athugaðu ruslpóstsmöppuna.
          </p>
          <button className="primary-button" onClick={onClose}>
            Loka
          </button>
        </div>
      ) : !monitoring ? (
        <div>
          <p>
            Tölvupósttilkynningar eru ekki komnar í gagnið enn. Vaktarsvæðin þín
            eru geymd í þessum vafra og þú getur vistað þau um leið og
            tilkynningar opna.
          </p>
          <button className="primary-button" onClick={onClose}>
            Loka
          </button>
        </div>
      ) : (
        <form onSubmit={submit}>
          <ul className="watch-dialog-areas">
            {areas.map((a) => (
              <li key={a.id}>
                <span
                  className="watch-dot"
                  style={{ background: a.color }}
                  aria-hidden
                />
                <span>
                  <strong>{a.name}</strong>
                  {!a.enabled && " (hlé)"}
                  <span className="micro">
                    {geometrySummary(a.geometry)} · {describeFilters(a.filters)}
                  </span>
                </span>
              </li>
            ))}
          </ul>
          <label className="field-label" htmlFor="watch-email">
            Netfang
          </label>
          <input
            id="watch-email"
            className="watch-input"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
          />
          {/* Honeypot: hidden from people and assistive technology. */}
          <input
            className="hp"
            name="website"
            tabIndex={-1}
            autoComplete="off"
            aria-hidden
          />
          <fieldset className="watch-mode">
            <legend className="field-label">Hversu oft?</legend>
            <label className="watch-check">
              <input
                type="radio"
                name="mode"
                checked={mode === "instant"}
                onChange={() => setMode("instant")}
              />
              Þegar ný eign finnst (við hverja samstillingu)
            </label>
            <label className="watch-check">
              <input
                type="radio"
                name="mode"
                checked={mode === "daily"}
                onChange={() => setMode("daily")}
              />
              Daglegt yfirlit (að morgni)
            </label>
          </fieldset>
          <p className="micro">
            Við geymum netfangið og svæðin eingöngu til að senda þessar
            tilkynningar. Þú getur gert hlé eða afskráð þig hvenær sem er; við
            afskráningu er öllu eytt.
          </p>
          {error && (
            <p className="notice error-text" role="alert">
              {error}
            </p>
          )}
          <div className="watch-dialog-actions">
            <button className="primary-button" disabled={state === "sending"}>
              {state === "sending" ? "Sendi…" : "Fá tilkynningar"}
            </button>
            <button type="button" className="text-button" onClick={onClose}>
              Hætta við
            </button>
          </div>
        </form>
      )}
    </dialog>
  );
}
