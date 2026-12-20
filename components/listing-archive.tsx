"use client";
import { useState, type FormEvent } from "react";
import type { ArchivedListing } from "@/lib/listing-api";
import { addressLine, STATUS_LABEL } from "@/lib/listing-types";
import { date } from "@/lib/format";
import styles from "./listing-history.module.css";

export async function archiveSearch(query: {eign: string} | {fastnum: string}) {
  const response = await fetch(`/api/til-solu/saga?${new URLSearchParams(query)}`);
  if (!response.ok) throw Error("Ekki tókst að sækja auglýsingasögu.");
  return response.json() as Promise<{items: ArchivedListing[]; truncated: boolean}>;
}

export function ListingArchive({onOpen}: {onOpen:(l:ArchivedListing)=>void}) {
  const [message,setMessage] = useState("");
  const [results,setResults] = useState<ArchivedListing[]>([]);
  const [busy,setBusy] = useState(false);
  async function search(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fastnum = String(new FormData(e.currentTarget).get("fastnum"));
    setBusy(true);
    setResults([]);
    setMessage("Sæki auglýsingar…");
    try {
      const {items, truncated} = await archiveSearch({fastnum});
      setResults(items);
      setMessage(!items.length ? "Engar auglýsingar fundust í tiltækri sögu." :
        truncated ? "Aðeins 50 nýjustu auglýsingarnar eru sýndar." : "");
    } catch {
      setMessage("Ekki tókst að sækja auglýsingasögu.");
    } finally {
      setBusy(false);
    }
  }
  return <details className={styles.archive}>
    <summary>Finna eldri auglýsingar</summary>
    <p className="micro">Leitað er í öllum tiltækum auglýsingum með skráðu fastanúmeri, óháð síum og korti. Sagan nær aðeins til heimilda sem leyfa birtingu eldri gagna.</p>
    <form onSubmit={search}>
      <input name="fastnum" aria-label="Fastanúmer" placeholder="Fastanúmer" pattern="[0-9]{7}" maxLength={7} inputMode="numeric" disabled={busy} required />
      <button type="submit" className="secondary-button" disabled={busy}>Leita</button>
    </form>
    <p role="status" className="micro">{message}</p>
    {results.map(row=><button key={row.listing.key} className={styles.result} onClick={()=>onOpen(row)}>
      <strong>{addressLine(row.listing)}</strong>
      <span>{row.listing.fixture && "Prófunargögn · "}{row.sale ? "Þinglýst sala" : STATUS_LABEL[row.listing.status]} · {row.sourceName} · fyrst séð {date(row.listing.firstSeen)}</span>
    </button>)}
  </details>;
}
