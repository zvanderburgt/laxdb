import React, { useEffect, useMemo, useRef, useState } from "react";
import { Link, navigate, useCompare, useRoute, useTheme } from "../lib/app";
import { useRoster } from "../lib/storage";
import {
  data,
  fmtDate,
  notablePlayers,
  playerById,
  searchPlayers,
  teamById,
  teamOf,
  positionLabel,
  PLAYER_COUNT,
} from "../lib/data";
import { PlayerAvatar } from "./ui";

/* ----------------------------------- nav ---------------------------------- */

const NAV = [
  { to: "/players", label: "Players" },
  { to: "/teams", label: "Teams" },
  { to: "/leagues", label: "Leagues" },
  { to: "/coaches", label: "Coaches" },
  { to: "/scores", label: "Scores" },
  { to: "/leaders", label: "Leaders" },
  { to: "/compare", label: "Compare" },
  { to: "/history", label: "History" },
  { to: "/origins", label: "Origins" },
  { to: "/my-roster", label: "My roster" },
];

export function Nav() {
  const route = useRoute();
  const scorebook = route.path.split("/")[1] === "leaders";
  const { theme, toggle } = useTheme();
  const roster = useRoster();
  const [open, setOpen] = useState(false);
  const [menu, setMenu] = useState(false);
  const [scrolled, setScrolled] = useState(false);
  const menuBtn = useRef<HTMLButtonElement | null>(null);
  const menuPanel = useRef<HTMLElement | null>(null);

  useEffect(() => {
    setMenu(false);
  }, [route.path]);

  useEffect(() => {
    if (!menu) return;
    // the sheet is the only navigation at this width: opening it moves focus into it, Escape and
    // the last Tab return focus to the trigger, and Tab cannot walk out into the page behind it
    const items = () => [...(menuPanel.current?.querySelectorAll<HTMLElement>("a[href]") ?? [])];
    items()[0]?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setMenu(false);
        menuBtn.current?.focus();
        return;
      }
      if (e.key !== "Tab") return;
      const list = items();
      if (!list.length) return;
      const first = list[0];
      const last = list[list.length - 1];
      const active = document.activeElement as HTMLElement | null;
      if (e.shiftKey && (active === first || active === menuPanel.current)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    const prev = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    window.addEventListener("keydown", onKey);
    return () => {
      document.body.style.overflow = prev;
      window.removeEventListener("keydown", onKey);
    };
  }, [menu]);

  useEffect(() => {
    const onScroll = () => setScrolled(window.scrollY > 8);
    onScroll();
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") {
        e.preventDefault();
        setOpen(true);
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <>
      <header className={`nav ${scorebook ? "scorebook-nav" : ""} ${scrolled ? "is-scrolled" : ""}`}>
        <div className="nav-inner">
          <Link to="/" className="wordmark" aria-label="LAXDB home">
            {scorebook ? (
              <svg viewBox="0 0 32 32" width="32" height="32" fill="none" stroke="currentColor" strokeWidth="2.5" aria-hidden="true">
                <circle cx="16" cy="16" r="14" />
                <path d="M2 18h28M10 18V9h12v9" />
              </svg>
            ) : (
              <span className="mark">
                <svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
                  <circle cx="12" cy="12" r="9.2" fill="none" stroke="currentColor" strokeWidth="2" />
                  <path d="M6.6 6.2c3.1 2.4 7.7 9.2 10.8 11.6M17.4 6.2C14.3 8.6 9.7 15.4 6.6 17.8" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
                </svg>
              </span>
            )}
            LAXDB
          </Link>
          <nav className="nav-links" aria-label="Main">
            {NAV.map((n) => (
              <Link
                key={n.to}
                to={n.to}
                aria-current={route.path === n.to ? "page" : undefined}
                className={`nav-link ${route.path.startsWith(n.to) ? "is-active" : ""}`}
              >
                {n.label}
                {n.to === "/my-roster" && roster.length ? (
                  <span className="nav-count">{roster.length}</span>
                ) : null}
              </Link>
            ))}
          </nav>
          <div className="nav-right">
            <button className="searchbtn" onClick={() => setOpen(true)} aria-label="Search">
              <svg viewBox="0 0 20 20" width="15" height="15" aria-hidden="true">
                <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
                <path d="M12.8 12.8L17 17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
              <span className="searchbtn-text">Search</span>
              <kbd>⌘K</kbd>
            </button>
            <button className="iconbtn" onClick={toggle} aria-label="Toggle appearance">
              {theme === "dark" ? (
                <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
                  <circle cx="10" cy="10" r="4" fill="currentColor" />
                  <g stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
                    <path d="M10 1.6v2M10 16.4v2M1.6 10h2M16.4 10h2M3.9 3.9l1.4 1.4M14.7 14.7l1.4 1.4M16.1 3.9l-1.4 1.4M5.3 14.7l-1.4 1.4" />
                  </g>
                </svg>
              ) : (
                <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
                  <path d="M16.5 12.4A7.2 7.2 0 016.6 3.5a7.5 7.5 0 109.9 8.9z" fill="currentColor" />
                </svg>
              )}
            </button>
            <button
              ref={menuBtn}
              className={`iconbtn menubtn ${menu ? "is-open" : ""}`}
              onClick={() => setMenu((m) => !m)}
              aria-label={menu ? "Close menu" : "Menu"}
              aria-haspopup="true"
              aria-expanded={menu}
              aria-controls="mobile-menu"
            >
              <svg viewBox="0 0 20 20" width="18" height="18" aria-hidden="true" className="menuicon">
                <path d="M3.5 6h13M3.5 10h13M3.5 14h13" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
              </svg>
            </button>
          </div>
        </div>
      </header>
      {menu ? (
        <>
          <div className="menu-scrim" onClick={() => setMenu(false)} />
          <nav className="mobile-menu" id="mobile-menu" aria-label="Main" ref={menuPanel}>
            {NAV.map((n) => (
              <Link
                key={n.to}
                to={n.to}
                aria-current={route.path === n.to ? "page" : undefined}
                className={`menu-item ${route.path.startsWith(n.to) ? "is-active" : ""}`}
                onClick={() => setMenu(false)}
              >
                <span className="menu-label">{n.label}</span>
                {n.to === "/my-roster" && roster.length ? (
                  <span className="nav-count">{roster.length}</span>
                ) : null}
              </Link>
            ))}
          </nav>
        </>
      ) : null}
      <CommandPalette open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/* ------------------------------ command palette ---------------------------- */

const PAGES = [
  { to: "/scores", label: "Scores", sub: "Final scores by date", keys: ["scores", "results", "finals"] },
  { to: "/leaders", label: "Leaders", sub: "Stat leaders by season", keys: ["leaders", "leaderboard", "stats"] },
  { to: "/teams", label: "Teams", sub: "Every program", keys: ["teams", "clubs"] },
  { to: "/leagues", label: "Leagues", sub: "Competitions and standings", keys: ["leagues", "standings"] },
  { to: "/coaches", label: "Coaches", sub: "Staff of every program", keys: ["coaches", "staff", "head coach"] },
  { to: "/players", label: "Players", sub: "Full database", keys: ["players", "search", "database"] },
  { to: "/compare", label: "Compare", sub: "Up to three players", keys: ["compare", "versus"] },
  { to: "/vs/", label: "Head to head", sub: "Two programs, every meeting", keys: ["head", "h2h", "rivalry", "matchup"] },
  { to: "/origins", label: "Origins", sub: "Where players come from", keys: ["origins", "states", "hometowns", "high schools"] },
  { to: "/history", label: "History", sub: "Champions, records, All-Americans", keys: ["history", "records", "champions", "awards"] },
  { to: "/my-roster", label: "My roster", sub: "Saved players", keys: ["roster", "saved", "bookmarks"] },
];


export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (open) {
      setQ("");
      setActive(0);
      setTimeout(() => inputRef.current?.focus(), 30);
    }
  }, [open]);

  const results = useMemo(() => {
    const needle = q.trim().toLowerCase();
    // the routes that are not a player, team or league still deserve to be findable
    const pages = PAGES.filter((p) => !needle || p.label.toLowerCase().includes(needle) || p.keys.some((k) => k.startsWith(needle))).map(
      (p) => ({ kind: "Page" as const, to: p.to, label: p.label, sub: p.sub }),
    );
    if (!needle) {
      const hot = notablePlayers(5);
      return hot.map((p) => ({ kind: "Player" as const, to: `/player/${p.slug}`, label: p.name, sub: `${teamOf(p)?.shortName ?? ""} · ${p.positionName}` }));
    }
    const players = searchPlayers(needle, 6).map((p) => ({
      kind: "Player" as const,
      to: `/player/${p.slug}`,
      label: p.name,
      sub: `${teamOf(p)?.shortName ?? ""} · ${positionLabel[p.position]}`,
    }));
    const teams = data.teams
      .filter((t) => t.name.toLowerCase().includes(needle) || t.shortName.toLowerCase().includes(needle))
      .slice(0, 4)
      .map((t) => ({ kind: "Team" as const, to: `/team/${t.slug}`, label: t.name, sub: t.city }));
    const leagues = data.leagues
      .filter((l) => l.name.toLowerCase().includes(needle) || l.short.toLowerCase().includes(needle))
      .slice(0, 3)
      .map((l) => ({ kind: "League" as const, to: `/league/${l.id}`, label: l.name, sub: `${l.level}` }));
    return [...pages, ...players, ...teams, ...leagues].slice(0, 12);
  }, [q]);

  useEffect(() => setActive(0), [q]);

  if (!open) return null;

  const go = (to: string) => {
    onClose();
    navigate(to);
  };

  return (
    <div className="overlay" onMouseDown={onClose}>
      <div
        className="palette"
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-label="Search"
        /* Escape belongs to the dialog, not the input: the footer advertises it, and
           after clicking a result the input no longer holds focus */
        onKeyDown={(e) => {
          if (e.key === "Escape") {
            e.stopPropagation();
            onClose();
          }
        }}
      >
        <div className="palette-input">
          <svg viewBox="0 0 20 20" width="17" height="17" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path d="M12.8 12.8L17 17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          <input
            ref={inputRef}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Search players, teams, leagues…"
            role="combobox"
            aria-expanded={results.length > 0}
            aria-controls="palette-results"
            aria-autocomplete="list"
            aria-activedescendant={results[active] ? `palette-opt-${active}` : undefined}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown") {
                e.preventDefault();
                setActive((a) => Math.min(a + 1, results.length - 1));
              }
              if (e.key === "ArrowUp") {
                e.preventDefault();
                setActive((a) => Math.max(a - 1, 0));
              }
              if (e.key === "Enter" && results[active]) go(results[active].to);
            }}
          />
          <kbd>esc</kbd>
        </div>
        <div className="palette-list" id="palette-results" role="listbox" aria-label="Search results">
          {results.length === 0 ? (
            <div className="palette-empty">No matches for “{q}”</div>
          ) : (
            results.map((r, i) => {
              const p = r.kind === "Player" ? data.players.find((x) => `/player/${x.slug}` === r.to) : undefined;
              const t = r.kind === "Team" ? data.teams.find((x) => `/team/${x.slug}` === r.to) : undefined;
              return (
                <button
                  key={r.to}
                  id={`palette-opt-${i}`}
                  role="option"
                  aria-selected={i === active}
                  className={`palette-item ${i === active ? "is-active" : ""}`}
                  onMouseEnter={() => setActive(i)}
                  onClick={() => go(r.to)}
                >
                  {p ? (
                    <PlayerAvatar player={p} size={30} />
                  ) : (
                    <span className={`palette-glyph ${r.kind.toLowerCase()}`}>{r.kind === "Team" ? "◆" : "◎"}</span>
                  )}
                  <span className="palette-label">{r.label}</span>
                  <span className="palette-sub">{r.sub}</span>
                  <span className="palette-kind">{r.kind}</span>
                </button>
              );
            })
          )}
        </div>
        <div className="palette-foot">
          <span><kbd>↑</kbd><kbd>↓</kbd> to navigate</span>
          <span><kbd>↵</kbd> to open</span>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------- compare tray ------------------------------ */

export function CompareTray() {
  const { ids, clear, toggle } = useCompare();
  const route = useRoute();
  if (ids.length === 0 || route.path === "/compare") return null;
  const players = ids.map((id) => playerById.get(id)).filter(Boolean);
  return (
    <div className="tray">
      <div className="tray-people">
        {players.map((p) => (
          <div className="tray-person" key={p!.id}>
            <PlayerAvatar player={p!} size={30} />
            <span>{p!.lastName}</span>
            <button className="tray-x" onClick={() => toggle(p!.id)} aria-label={`Remove ${p!.name}`}>
              ×
            </button>
          </div>
        ))}
      </div>
      <div className="tray-actions">
        <button className="btn btn-ghost btn-sm" onClick={clear}>Clear</button>
        <Link to={`/compare?ids=${ids.join(",")}`} className="btn btn-primary btn-sm">
          Compare {ids.length > 1 ? `${ids.length} players` : "player"}
        </Link>
      </div>
    </div>
  );
}

/* ---------------------------------- footer --------------------------------- */

export function Footer() {
  return (
    <footer className="footer">
      <div className="footer-inner">
        <div className="footer-brand">
          <span className="wordmark small">LAXDB</span>
          <p>The lacrosse player database. Built for scouts, coaches and fans.</p>
        </div>
        <div className="footer-cols">
          <div>
            <h4>Explore</h4>
            <Link to="/players">Players</Link>
            <Link to="/teams">Teams</Link>
            <Link to="/leagues">Leagues</Link>
            <Link to="/scores">Scores</Link>
            <Link to="/leaders">Leaders</Link>
            <Link to="/compare">Compare</Link>
            <Link to="/history">History</Link>
            <Link to="/origins">Origins</Link>
          </div>
          <div>
            <h4>Coverage</h4>
            <span>NCAA Division I</span>
            <span>MCLA</span>
            <span>Premier Lacrosse League</span>
            <span>16 Canadian box leagues</span>
            <span>{PLAYER_COUNT.toLocaleString()} players</span>
          </div>
          <div>
            <h4>Sources</h4>
            {(data.meta.sources ?? []).map((s) => (
              <span key={s}>{s}</span>
            ))}
            <span className="footer-stamp">
              Updated {fmtDate(data.meta.generated)} · {PLAYER_COUNT.toLocaleString()} players
            </span>
          </div>
        </div>
      </div>
      <div className="footer-fine">
        <span>
          © 2026 LAXDB. Data compiled from public NCAA and PLL sources; not affiliated with either.
        </span>
        <span>Field and box lacrosse · 2021–2026 · every figure from a published source</span>
      </div>
    </footer>
  );
}
