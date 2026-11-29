"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { ChevronDown, House, Menu, Moon, Sun, X } from "lucide-react";
import { NAV, isCurrent } from "@/lib/nav";
export function Header() {
  const path = usePathname(),
    [dark, setDark] = useState(false),
    // Open dropdown (desktop) and the whole menu (narrow screens).
    [open, setOpen] = useState(""),
    [menu, setMenu] = useState(false),
    header = useRef<HTMLElement>(null);
  // Below 900px the header height comes from its content; publish it so
  // layouts sized from --header fit the viewport. Wider, the CSS value is used.
  useEffect(() => {
    const el = header.current,
      root = document.documentElement.style,
      narrow = matchMedia("(max-width: 900px)");
    if (!el) return;
    const update = () =>
      narrow.matches
        ? root.setProperty("--header", `${el.offsetHeight}px`)
        : root.removeProperty("--header");
    const observer = new ResizeObserver(update);
    observer.observe(el);
    narrow.addEventListener("change", update);
    return () => {
      observer.disconnect();
      narrow.removeEventListener("change", update);
    };
  }, []);
  useEffect(() => {
    const d =
      localStorage.getItem("theme") === "dark" ||
      (!localStorage.getItem("theme") &&
        matchMedia("(prefers-color-scheme: dark)").matches);
    setDark(d);
    document.documentElement.dataset.theme = d ? "dark" : "light";
  }, []);
  // Navigating closes every menu.
  useEffect(() => {
    setOpen("");
    setMenu(false);
  }, [path]);
  // Escape or a click outside the header closes menus; Escape returns focus
  // to the button that opened them.
  useEffect(() => {
    if (!open && !menu) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const button = header.current?.querySelector<HTMLButtonElement>(
        open ? `[aria-controls="nav-${open}"]` : ".menu-button",
      );
      setOpen("");
      if (!open) setMenu(false);
      button?.focus();
    };
    const click = (e: MouseEvent) => {
      if (!header.current?.contains(e.target as Node)) {
        setOpen("");
        setMenu(false);
      }
    };
    document.addEventListener("keydown", key);
    document.addEventListener("click", click);
    return () => {
      document.removeEventListener("keydown", key);
      document.removeEventListener("click", click);
    };
  }, [open, menu]);
  function toggle() {
    const d = !dark;
    setDark(d);
    localStorage.setItem("theme", d ? "dark" : "light");
    document.documentElement.dataset.theme = d ? "dark" : "light";
  }
  return (
    <header className="header" ref={header}>
      <Link href="/" className="brand">
        <span className="brand-icon">
          <House size={21} />
        </span>
        <span>
          Fasteign<small>Þinglýst kaupverð</small>
        </span>
      </Link>
      <nav
        id="site-nav"
        aria-label="Aðalvalmynd"
        className={menu ? "menu-open" : ""}
        onClick={(e) => {
          // Following a link to the current page doesn't change the path.
          if ((e.target as HTMLElement).closest("a")) {
            setOpen("");
            setMenu(false);
          }
        }}
      >
        <ul>
          {NAV.map((item) =>
            "href" in item ? (
              <li key={item.href}>
                <Link
                  className="nav-link"
                  href={item.href}
                  aria-current={isCurrent(item.href, path) ? "page" : undefined}
                >
                  {item.label}
                </Link>
              </li>
            ) : (
              <li
                key={item.id}
                className={`nav-group ${
                  item.links.some((l) => isCurrent(l.href, path))
                    ? "current"
                    : ""
                }`}
              >
                <button
                  type="button"
                  className="nav-link nav-group-button"
                  aria-expanded={open === item.id}
                  aria-controls={`nav-${item.id}`}
                  onClick={() => setOpen(open === item.id ? "" : item.id)}
                >
                  {item.label} <ChevronDown size={15} aria-hidden />
                </button>
                <span className="nav-group-label">{item.label}</span>
                <ul
                  id={`nav-${item.id}`}
                  className={`nav-menu ${open === item.id ? "open" : ""}`}
                >
                  {item.links.map((l) => (
                    <li key={l.href}>
                      <Link
                        href={l.href}
                        aria-current={
                          isCurrent(l.href, path) ? "page" : undefined
                        }
                      >
                        <strong>{l.label}</strong>
                        <small>{l.note}</small>
                      </Link>
                    </li>
                  ))}
                </ul>
              </li>
            ),
          )}
        </ul>
      </nav>
      <div className="header-actions">
        <button
          className="icon-button"
          onClick={toggle}
          aria-label={dark ? "Nota ljóst útlit" : "Nota dökkt útlit"}
        >
          {dark ? <Sun size={19} /> : <Moon size={19} />}
        </button>
        <button
          className="icon-button menu-button"
          aria-expanded={menu}
          aria-controls="site-nav"
          onClick={() => setMenu(!menu)}
        >
          {menu ? <X size={20} /> : <Menu size={20} />}
          <span>Valmynd</span>
        </button>
      </div>
    </header>
  );
}
