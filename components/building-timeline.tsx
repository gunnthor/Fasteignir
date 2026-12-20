"use client";
// Filterable "Saga hússins" timeline (decade and event type). The events are
// built on the server (lib/building-history.ts); this only filters them.
import { useState } from "react";
import {
  CATEGORY_LABEL,
  CONFIDENCE_LABEL,
  decadeOf,
  type TimelineCategory,
  type TimelineEvent,
} from "@/lib/building-history";
import { date, money } from "@/lib/format";

export function BuildingTimeline({
  events,
  realMonth,
}: {
  events: TimelineEvent[];
  realMonth: string | null;
}) {
  const [decade, setDecade] = useState("");
  const [category, setCategory] = useState("");
  const decades = [...new Set(events.map((e) => decadeOf(e.date)))].sort(
    (a, b) => b - a,
  );
  const categories = [...new Set(events.map((e) => e.category))];
  const shown = events.filter(
    (e) =>
      (!decade || decadeOf(e.date) === Number(decade)) &&
      (!category || e.category === category),
  );
  return (
    <>
      <div className="timeline-filters">
        <label>
          Áratugur
          <select value={decade} onChange={(e) => setDecade(e.target.value)}>
            <option value="">Allir</option>
            {decades.map((d) => (
              <option key={d} value={d}>
                {d}–{d + 9}
              </option>
            ))}
          </select>
        </label>
        <label>
          Tegund
          <select
            value={category}
            onChange={(e) => setCategory(e.target.value)}
          >
            <option value="">Allar</option>
            {categories.map((c) => (
              <option key={c} value={c}>
                {CATEGORY_LABEL[c as TimelineCategory]}
              </option>
            ))}
          </select>
        </label>
        <span className="micro" aria-live="polite">
          {shown.length} af {events.length} atburðum
        </span>
      </div>
      <ol className="timeline">
        {shown.map((e, i) => (
          <li key={i} className={`timeline-item timeline-${e.category}`}>
            <time dateTime={e.yearOnly ? e.date.slice(0, 4) : e.date}>
              {e.yearOnly ? e.date.slice(0, 4) : date(e.date)}
            </time>
            <div>
              <span className="timeline-category">
                {CATEGORY_LABEL[e.category]} ·{" "}
              </span>
              <strong>{e.summary}</strong>
              {e.nominal != null && (
                <p className="timeline-price">
                  {money(e.nominal)}{" "}
                  <small>
                    (nafnverð{e.category === "listing" ? ", ásett" : ""})
                  </small>
                  {e.real != null && realMonth && (
                    <>
                      {" · "}
                      {money(e.real)} <small>(á verðlagi í {realMonth})</small>
                    </>
                  )}
                </p>
              )}
              <p className="micro">
                Heimild:{" "}
                {e.href ? (
                  <a
                    href={e.href}
                    rel="noopener noreferrer nofollow"
                    target="_blank"
                  >
                    {e.source}
                  </a>
                ) : (
                  e.source
                )}{" "}
                · {CONFIDENCE_LABEL[e.confidence]}
              </p>
            </div>
          </li>
        ))}
      </ol>
    </>
  );
}
