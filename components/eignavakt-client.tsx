"use client";
// Client parts of the Eignavakt pages. Tokens arrive in the URL fragment
// (#t=…), which is never sent to the server; each page moves the token into a
// POST body and removes it from the address bar.
import Link from "next/link";
import { useEffect, useState } from "react";
import {
  BellOff,
  BellRing,
  CheckCircle2,
  Map as MapIcon,
  Trash2,
} from "lucide-react";
import type { Delivery, ManagedView, Match } from "@/lib/eignavakt";
import type { ListingsResponse, PublicListing } from "@/lib/listing-api";
import { describeFilters } from "@/lib/listing-filter";
import { date, money } from "@/lib/format";
import { addressLine } from "@/lib/listing-types";
import type { WatchArea } from "@/lib/watch";
import { loadDrafts, loadLink, saveDrafts, saveLink } from "@/lib/watch-drafts";
import { geometrySummary } from "./watch-panel";
import { dateTime } from "./listing-card";

// Remembered per page, so a remounted effect (React development mode runs
// effects twice) still finds the token after it left the address bar.
const taken = new Map<string, string>();
function takeToken() {
  const path = window.location.pathname,
    m = /[#&]t=([\w.-]+)/.exec(window.location.hash);
  if (m) {
    taken.set(path, m[1]);
    history.replaceState(null, "", path);
  }
  return taken.get(path) ?? null;
}
async function post(url: string, body: object) {
  const r = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok)
    throw Object.assign(Error(data.error ?? "Eitthvað fór úrskeiðis."), {
      status: r.status,
    });
  return data;
}

export function VerifyClient() {
  const [token, setToken] = useState<string | null | undefined>(undefined),
    [state, setState] = useState<"idle" | "busy" | "done">("idle"),
    [error, setError] = useState(""),
    [result, setResult] = useState<{
      email: string;
      added: number;
      dropped: number;
    } | null>(null);
  useEffect(() => setToken(takeToken()), []);
  async function confirm() {
    setState("busy");
    setError("");
    try {
      const r = await post("/api/eignavakt/verify", { token });
      saveLink({ token: r.manageToken, email: r.email });
      // The verified areas now live on the server; drop their local drafts.
      const ids = new Set<string>(r.areaIds);
      saveDrafts(loadDrafts().filter((a) => !ids.has(a.id)));
      setResult(r);
      setState("done");
    } catch (e) {
      setError((e as Error).message);
      setState("idle");
    }
  }
  if (token === undefined) return <p className="micro">Hleð…</p>;
  if (state === "done" && result)
    return (
      <div className="ev-card panel" role="status">
        <CheckCircle2 size={28} className="ev-ok" aria-hidden />
        <h2>Eignavaktin er virk</h2>
        <p>
          Tilkynningar berast á <strong>{result.email}</strong> þegar ný eign
          sem passar við svæðin birtist í auglýsingum. Við sendum þér líka póst
          með hlekk til að stjórna vaktinni.
        </p>
        {result.dropped > 0 && (
          <p className="notice">
            {result.dropped} svæði komust ekki fyrir (mest 10 vaktarsvæði).
            Eyddu eldri svæðum til að bæta þeim við.
          </p>
        )}
        <p className="ev-actions">
          <Link className="primary-link" href="/til-solu">
            <MapIcon size={16} aria-hidden /> Skoða á kortinu
          </Link>
          <Link className="text-button" href="/eignavakt/stjorna">
            Stjórna eignavakt
          </Link>
        </p>
      </div>
    );
  if (!token)
    return (
      <div className="ev-card panel">
        <p>Hlekkinn vantar. Opnaðu hlekkinn úr staðfestingarpóstinum aftur.</p>
      </div>
    );
  return (
    <div className="ev-card panel">
      <p>
        Smelltu til að staðfesta netfangið og hefja vöktun á vaktarsvæðunum sem
        þú vistaðir.
      </p>
      {error && (
        <p className="notice error-text" role="alert">
          {error}
        </p>
      )}
      <button
        className="primary-button"
        onClick={confirm}
        disabled={state === "busy"}
      >
        {state === "busy" ? "Staðfesti…" : "Staðfesta og hefja vöktun"}
      </button>
    </div>
  );
}

export function LinkRequestForm() {
  const [email, setEmail] = useState(""),
    [state, setState] = useState<"idle" | "busy" | "sent">("idle"),
    [error, setError] = useState("");
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setState("busy");
    setError("");
    try {
      await post("/api/eignavakt/link", { email });
      setState("sent");
    } catch (err) {
      setError((err as Error).message);
      setState("idle");
    }
  }
  if (state === "sent")
    return (
      <p className="notice" role="status">
        Ef netfangið er skráð fyrir eignavakt fær það póst með nýjum hlekk innan
        skamms. Eldri hlekkir hætta þá að virka.
      </p>
    );
  return (
    <form className="ev-link-form" onSubmit={submit}>
      <label className="field-label" htmlFor="ev-email">
        Netfang
      </label>
      <div className="ev-inline">
        <input
          id="ev-email"
          className="watch-input"
          type="email"
          required
          autoComplete="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
        />
        <button className="secondary-button" disabled={state === "busy"}>
          Senda hlekk
        </button>
      </div>
      {error && (
        <p className="notice error-text" role="alert">
          {error}
        </p>
      )}
    </form>
  );
}

function MatchList({
  matches,
  listings,
}: {
  matches: Match[];
  listings: Map<string, PublicListing>;
}) {
  if (!matches.length)
    return (
      <p className="micro">
        Engar nýjar eignir hafa birst á svæðunum síðan vöktun hófst. Eignir sem
        þegar voru á markaði sjást á kortinu.
      </p>
    );
  return (
    <ul className="ev-matches">
      {matches.map((m) => {
        const l = listings.get(m.listingKey);
        return (
          <li key={m.listingKey}>
            {l ? (
              <Link href={`/til-solu?eign=${encodeURIComponent(l.key)}`}>
                <strong>{addressLine(l)}</strong>
              </Link>
            ) : (
              <strong>Ekki lengur auglýst</strong>
            )}
            <span className="micro">
              {l && `${money(l.price)} · `}fannst {date(m.at)} ·{" "}
              {m.notifiedAt
                ? `tilkynnt ${dateTime(m.notifiedAt)}`
                : m.skipped
                  ? `ekki sent: ${m.skipped.toLowerCase()}`
                  : "bíður sendingar"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

export function ManageClient() {
  const [token, setToken] = useState<string | null | undefined>(undefined),
    [view, setView] = useState<ManagedView | null>(null),
    [listings, setListings] = useState(new Map<string, PublicListing>()),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false),
    [confirmDelete, setConfirmDelete] = useState(false),
    [deleted, setDeleted] = useState(false);
  useEffect(() => {
    const fromHash = takeToken(),
      t = fromHash ?? loadLink()?.token ?? null;
    setToken(t);
    if (!t) return;
    post("/api/eignavakt/manage", { action: "get", token: t })
      .then((r) => {
        setView(r.view);
        // Opening a link from the email connects this device too.
        saveLink({ token: t, email: r.view.email });
      })
      .catch((e) => {
        setError(e.message);
        if (e.status === 404 && !fromHash) saveLink(null);
      });
    fetch("/api/til-solu")
      .then((r) => r.json())
      .then((d: ListingsResponse) =>
        setListings(new Map(d.listings.map((l) => [l.key, l]))),
      )
      .catch(() => {});
  }, []);
  async function update(patch: { areas?: WatchArea[]; mode?: string }) {
    setBusy(true);
    setError("");
    try {
      const r = await post("/api/eignavakt/manage", {
        action: "update",
        token,
        ...patch,
      });
      setView(r.view);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    setBusy(true);
    try {
      await post("/api/eignavakt/manage", { action: "delete", token });
      saveLink(null);
      setDeleted(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  if (token === undefined) return <p className="micro">Hleð…</p>;
  if (deleted)
    return (
      <div className="ev-card panel" role="status">
        <BellOff size={26} aria-hidden />
        <h2>Afskráning tókst</h2>
        <p>
          Netfanginu, vaktarsvæðunum og tilkynningasögunni hefur verið eytt.
        </p>
      </div>
    );
  if (!token || (error && !view))
    return (
      <div className="ev-card panel">
        {error ? (
          <p className="notice error-text" role="alert">
            {error}
          </p>
        ) : (
          <p>
            Þetta tæki er ekki tengt eignavakt. Opnaðu hlekkinn úr síðasta pósti
            frá okkur, eða fáðu nýjan hlekk sendan.
          </p>
        )}
        <LinkRequestForm />
      </div>
    );
  if (!view) return <p className="micro">Sæki eignavaktina…</p>;
  const toggle = (id: string) =>
    update({
      areas: view.areas.map((a) =>
        a.id === id ? { ...a, enabled: !a.enabled } : a,
      ),
    });
  const allPaused = view.areas.every((a) => !a.enabled);
  return (
    <div className="ev-manage">
      <div className="ev-card panel">
        <p className="ev-who">
          <BellRing size={18} aria-hidden /> Tilkynningar á{" "}
          <strong>{view.email}</strong>
        </p>
        <fieldset className="watch-mode">
          <legend className="field-label">Hversu oft?</legend>
          <label className="watch-check">
            <input
              type="radio"
              name="mode"
              checked={view.mode === "instant"}
              disabled={busy}
              onChange={() => update({ mode: "instant" })}
            />
            Þegar ný eign finnst
          </label>
          <label className="watch-check">
            <input
              type="radio"
              name="mode"
              checked={view.mode === "daily"}
              disabled={busy}
              onChange={() => update({ mode: "daily" })}
            />
            Daglegt yfirlit (að morgni)
          </label>
        </fieldset>
        {error && (
          <p className="notice error-text" role="alert">
            {error}
          </p>
        )}
      </div>

      <section className="ev-card panel" aria-labelledby="ev-areas">
        <div className="ev-section-head">
          <h2 id="ev-areas">Vaktarsvæði</h2>
          <Link className="primary-link" href="/til-solu">
            <MapIcon size={16} aria-hidden /> Breyta á korti
          </Link>
        </div>
        {view.areas.length === 0 ? (
          <p className="micro">Engin vaktarsvæði. Teiknaðu svæði á kortinu.</p>
        ) : (
          <ul className="ev-areas">
            {view.areas.map((a) => (
              <li key={a.id} className={a.enabled ? "" : "off"}>
                <span
                  className="watch-dot"
                  style={{ background: a.color }}
                  aria-hidden
                />
                <span className="ev-area-text">
                  <strong>{a.name}</strong>
                  <span className="micro">
                    {geometrySummary(a.geometry)} · {describeFilters(a.filters)}
                  </span>
                  <span className="micro">
                    {a.enabled && a.activeSince
                      ? `Vaktað síðan ${dateTime(a.activeSince)}`
                      : "Hlé á vöktun"}
                  </span>
                </span>
                <span className="ev-area-actions">
                  <button
                    className="text-button"
                    disabled={busy}
                    onClick={() => toggle(a.id)}
                  >
                    {a.enabled ? "Gera hlé" : "Hefja vöktun"}
                  </button>
                  <button
                    className="text-button danger-text"
                    disabled={busy}
                    onClick={() =>
                      update({ areas: view.areas.filter((x) => x.id !== a.id) })
                    }
                    aria-label={`Eyða ${a.name}`}
                  >
                    <Trash2 size={15} aria-hidden /> Eyða
                  </button>
                </span>
              </li>
            ))}
          </ul>
        )}
        {view.areas.length > 0 && (
          <button
            className="secondary-button"
            disabled={busy}
            onClick={() =>
              update({
                areas: view.areas.map((a) => ({ ...a, enabled: allPaused })),
              })
            }
          >
            {allPaused
              ? "Hefja vöktun á öllum svæðum"
              : "Gera hlé á allri vöktun"}
          </button>
        )}
      </section>

      <section className="ev-card panel" aria-labelledby="ev-matches">
        <h2 id="ev-matches">Nýjar eignir á svæðunum</h2>
        <MatchList matches={view.matches} listings={listings} />
      </section>

      {view.deliveries.length > 0 && (
        <section className="ev-card panel" aria-labelledby="ev-log">
          <h2 id="ev-log">Sendir tölvupóstar</h2>
          <ul className="ev-log">
            {view.deliveries.map((d: Delivery) => (
              <li key={`${d.id}-${d.at}`}>
                {dateTime(d.at)} ·{" "}
                {d.kind === "digest" ? "Daglegt yfirlit" : "Tilkynning"} ·{" "}
                {d.listingKeys.length}{" "}
                {d.listingKeys.length === 1 ? "eign" : "eignir"} ·{" "}
                {d.status === "sent" ? "sent" : `mistókst (reynt aftur)`}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="ev-card panel" aria-labelledby="ev-delete">
        <h2 id="ev-delete">Afskrá</h2>
        <p className="micro">
          Afskráning eyðir netfanginu, vaktarsvæðunum og tilkynningasögunni
          varanlega.
        </p>
        {confirmDelete ? (
          <p className="ev-actions">
            <button className="danger-button" disabled={busy} onClick={remove}>
              Já, afskrá og eyða öllu
            </button>
            <button
              className="text-button"
              onClick={() => setConfirmDelete(false)}
            >
              Hætta við
            </button>
          </p>
        ) : (
          <button
            className="secondary-button"
            onClick={() => setConfirmDelete(true)}
          >
            Afskrá mig
          </button>
        )}
        <button
          className="text-button"
          onClick={() => {
            saveLink(null);
            setToken(null);
            setView(null);
          }}
        >
          Aftengja þetta tæki (vaktin heldur áfram)
        </button>
      </section>
    </div>
  );
}

export function UnsubscribeClient() {
  const [token, setToken] = useState<string | null | undefined>(undefined),
    [state, setState] = useState<"idle" | "busy" | "done">("idle"),
    [error, setError] = useState("");
  useEffect(() => setToken(takeToken()), []);
  async function go() {
    setState("busy");
    try {
      await post("/api/eignavakt/unsubscribe", { token });
      const link = loadLink();
      if (link && token && link.token.split(".")[0] === token.split(".")[0])
        saveLink(null);
      setState("done");
    } catch (e) {
      setError((e as Error).message);
      setState("idle");
    }
  }
  if (token === undefined) return <p className="micro">Hleð…</p>;
  if (state === "done")
    return (
      <div className="ev-card panel" role="status">
        <BellOff size={26} aria-hidden />
        <h2>Afskráning tókst</h2>
        <p>
          Þú færð ekki fleiri tilkynningar. Netfanginu og vaktarsvæðunum hefur
          verið eytt.
        </p>
      </div>
    );
  if (!token)
    return (
      <div className="ev-card panel">
        <p>
          Hlekkinn vantar. Notaðu afskráningarhlekkinn neðst í tölvupósti frá
          okkur.
        </p>
      </div>
    );
  return (
    <div className="ev-card panel">
      <p>
        Viltu hætta að fá tilkynningar? Afskráning eyðir netfanginu og öllum
        vaktarsvæðum.
      </p>
      {error && (
        <p className="notice error-text" role="alert">
          {error}
        </p>
      )}
      <button
        className="primary-button"
        onClick={go}
        disabled={state === "busy"}
      >
        Afskrá mig
      </button>
    </div>
  );
}
