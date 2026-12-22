"use client";
// Photo gallery of one advertisement (/auglysingar/[id]). The photos are the
// source's own URLs (D31), loaded without a referrer and never copied.
import { useEffect, useRef, useState } from "react";
import { ChevronLeft, ChevronRight, Expand, X } from "lucide-react";
import type { AdPhoto } from "@/lib/listing-ad";
import styles from "./listing-ad.module.css";

export function AdGallery({
  photos,
  title,
}: {
  photos: AdPhoto[];
  title: string;
}) {
  const [index, setIndex] = useState(0);
  const [full, setFull] = useState(false);
  const strip = useRef<HTMLDivElement>(null);
  const count = photos.length;
  const go = (i: number) => setIndex(((i % count) + count) % count);

  useEffect(() => {
    strip.current
      ?.querySelector<HTMLElement>(`[data-index="${index}"]`)
      ?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }, [index]);

  useEffect(() => {
    if (!full) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") setFull(false);
      else if (e.key === "ArrowRight") setIndex((i) => (i + 1) % count);
      else if (e.key === "ArrowLeft") setIndex((i) => (i - 1 + count) % count);
    };
    window.addEventListener("keydown", onKey);
    document.body.style.overflow = "hidden";
    return () => {
      window.removeEventListener("keydown", onKey);
      document.body.style.overflow = "";
    };
  }, [full, count]);

  if (!count) return null;
  const photo = photos[index];
  return (
    <section
      className={`${styles.gallery} ${full ? styles.full : ""}`}
      aria-label="Myndir"
      data-testid="ad-gallery"
      onKeyDown={(e) => {
        if (full) return;
        if (e.key === "ArrowRight") go(index + 1);
        else if (e.key === "ArrowLeft") go(index - 1);
      }}
    >
      <div className={styles.stage}>
        <img
          src={photo.large}
          alt={`${title} — mynd ${index + 1} af ${count}`}
          referrerPolicy="no-referrer"
          onClick={() => setFull(!full)}
        />
        {count > 1 && (
          <>
            <button
              type="button"
              className={styles.prev}
              onClick={() => go(index - 1)}
              aria-label="Fyrri mynd"
            >
              <ChevronLeft size={26} aria-hidden />
            </button>
            <button
              type="button"
              className={styles.next}
              onClick={() => go(index + 1)}
              aria-label="Næsta mynd"
            >
              <ChevronRight size={26} aria-hidden />
            </button>
          </>
        )}
        <span className={styles.counter} aria-live="polite">
          {index + 1} / {count}
        </span>
        <button
          type="button"
          className={styles.expand}
          onClick={() => setFull(!full)}
          aria-label={full ? "Loka stækkaðri mynd" : "Stækka myndir"}
        >
          {full ? (
            <X size={20} aria-hidden />
          ) : (
            <Expand size={18} aria-hidden />
          )}
        </button>
      </div>
      {count > 1 && (
        <div className={styles.strip} ref={strip}>
          {photos.map((p, i) => (
            <button
              key={p.large}
              type="button"
              data-index={i}
              aria-label={`Mynd ${i + 1}`}
              aria-current={i === index ? "true" : undefined}
              onClick={() => setIndex(i)}
            >
              <img
                src={p.thumb}
                alt=""
                loading="lazy"
                referrerPolicy="no-referrer"
              />
            </button>
          ))}
        </div>
      )}
    </section>
  );
}
