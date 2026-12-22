import React, { useMemo, useRef, useState } from "react";
import { useFlipRows } from "../lib/motion";
import { Link, useRoute } from "../lib/app";
import { data, leagueById, loadGames, teamById, teamByName } from "../lib/data";
import { leaderPlayer, pageSlice, type LeaderRow, type PageSlice } from "../lib/page";
import { adjustedRate } from "../lib/adjusted";
import { BlockList, PlayerAvatar, Provenance, Term } from "../components/ui";
import type { GameRow, Player } from "../lib/types";

/**
 * Leaders by stat, league and season.
 *
 * Qualification matters more than ordering here: a two-game sample should never top a
 * list, so every board applies a minimum-games rule relative to the leader's workload
 * and states it on the page.
 */

const positions = { all: "All positions", A: "Attack", M: "Midfield", D: "Defence", G: "Goalie" };
type Position = keyof typeof positions;

type Cat = {
  key: string;
  label: string;
  value: (r: Row) => number | null;
  format: (n: number) => string;
  minimum?: string;
  goalie?: boolean;
  asc?: boolean;
};

type Row = {
  player: Player;
  gp: number;
  g: number;
  a: number;
  pts: number;
  sh: number;
  gb: number;
  ct: number;
  foW: number;
  foA: number;
  sv: number;
  ga: number;
  w: number;
  l: number;
  team: string;
};

const CATS: Cat[] = [
  { key: "pts", label: "Points", value: (r) => r.pts, format: (n) => `${n}` },
  { key: "g", label: "Goals", value: (r) => r.g, format: (n) => `${n}` },
  { key: "a", label: "Assists", value: (r) => r.a, format: (n) => `${n}` },
  { key: "ppg", label: "Pts / game", value: (r) => (r.gp ? r.pts / r.gp : null), format: (n) => n.toFixed(2) },
  { key: "shp", minimum: "15 shots", label: "Shooting %", value: (r) => (r.sh >= 15 ? (r.g / r.sh) * 100 : null), format: (n) => `${n.toFixed(1)}%` },
  { key: "gb", label: "Ground balls", value: (r) => r.gb, format: (n) => `${n}` },
  { key: "ct", label: "Caused turnovers", value: (r) => r.ct, format: (n) => `${n}` },
  { key: "fop", minimum: "25 faceoff attempts", label: "Faceoff %", value: (r) => (r.foA >= 25 ? (r.foW / r.foA) * 100 : null), format: (n) => `${n.toFixed(1)}%` },
  // some feeds publish saves without goals against, which would read as a perfect save %;
  // both halves have to exist before a goalie rate is shown
  { key: "svp", minimum: "25 saves and 10 goals against", label: "Save %", value: (r) => (r.sv >= 25 && r.ga >= 10 ? (r.sv / (r.sv + r.ga)) * 100 : null), format: (n) => `${n.toFixed(1)}%`, goalie: true },
  { key: "gaa", minimum: "10 goals against", label: "GAA", value: (r) => (r.gp >= 5 && r.ga >= 10 ? r.ga / r.gp : null), format: (n) => n.toFixed(2), goalie: true, asc: true },
];

/** index each competition-season to 100 = that league's own scoring level */
function indexCat(leaguePpg: number): Cat | null {
  if (!leaguePpg) return null;
  return {
    key: "idx",
    label: "Pts index",
    value: (r) => (r.gp ? ((r.pts / r.gp) / leaguePpg) * 100 : null),
    format: (n) => n.toFixed(0),
  };
}

/**
 * Opponent-adjusted scoring as a board. Only the competitions with a game log can carry it,
 * and only for a single season: a career total cannot be re-weighted after the fact.
 */
function adjustedCat(season: string | null, games: Record<string, GameRow[]> | null): Cat | null {
  if (!season || !games) return null;
  return {
    key: "adj",
    label: "Opp-adj PTS",
    value: (r) => {
      const rows = (games[r.player.id] ?? []).filter((g) => g.date.startsWith(season));
      const adj = adjustedRate(rows, r.player);
      return adj ? adj.adjusted : null;
    },
    format: (n) => n.toFixed(2),
  };
}

/** every club name on the site should reach that club's page */
function linkTeam(name: string) {
  const t = teamByName(name);
  if (!t) return name;
  return (
    <Link to={`/team/${t.slug}`} className="cell-link">
      {t.shortName}
    </Link>
  );
}

type LeadersSlice = Extract<PageSlice, { route: "/leaders" }>;

export default function Leaders() {
  // Each database response contains just the selected top 25 and its qualification metadata.
  const first = pageSlice("/leaders") as LeadersSlice | null;
  const [remote, setRemote] = useState<LeadersSlice | null>(first);

  const leagues = useMemo(
    () =>
      remote
        ? remote.leagues
        : data.leagues.filter((l) => data.players.some((p) => p.leagueId === l.id)),
    [remote],
  );
  const { query } = useRoute();
  const [leagueId, setLeagueId] = useState(
    () => leagues.find((l) => l.id === query.get("league"))?.id ?? first?.league ?? leagues[0]?.id ?? "ncaa-d1",
  );
  const [catKey, setCatKey] = useState(() => query.get("stat") ?? "pts");

  const seasons = useMemo(() => {
    if (remote) return remote.league === leagueId ? remote.seasons : [];
    const set = new Set<string>();
    for (const p of data.players) {
      if (p.leagueId !== leagueId) continue;
      for (const s of p.seasons) set.add(s.season);
    }
    return [...set].sort().reverse();
  }, [leagueId, remote]);

  const [season, setSeason] = useState<string | null>(() => query.get("season"));
  // the adjusted board needs each player's game log, which ships separately
  const [games, setGames] = useState<Record<string, GameRow[]> | null>(null);
  React.useEffect(() => {
    if (first) return; // the database already resolved the weighting to one number per player
    let alive = true;
    loadGames().then((g) => alive && setGames(g));
    return () => {
      alive = false;
    };
  }, [first]);
  const [scope, setScope] = useState<"season" | "career">(() => query.get("scope") === "career" ? "career" : "season");
  const [pos, setPos] = useState<Position>(() => {
    const value = query.get("pos");
    return value && Object.hasOwn(positions, value) ? value as Position : "all";
  });
  // A new competition supplies its own list of seasons. Omit an unset year so
  // the server selects the latest instead of querying for an empty season.
  const changingLeague = remote && remote.league !== leagueId;
  const activeSeason = season && (changingLeague || seasons.includes(season)) ? season : seasons[0];
  const rows = useMemo<Row[]>(() => {
    if (remote) {
      return remote.rows.map((r: LeaderRow) => ({
        player: leaderPlayer(r),
        gp: r.gp, g: r.g, a: r.a, pts: r.pts, sh: r.sh, gb: r.gb, ct: r.ct,
        foW: r.foW, foA: r.foA, sv: r.sv, ga: r.ga, w: r.w, l: r.l,
        team: r.team,
      }));
    }
    if (!activeSeason) return [];
    const out: Row[] = [];
    for (const p of data.players) {
      if (p.leagueId !== leagueId) continue;
      const s = scope === "career" ? careerRow(p, leagueId) : p.seasons.find((x) => x.season === activeSeason);
      if (!s || !s.gp) continue;
      out.push({
        player: p,
        gp: s.gp || 0,
        g: s.g || 0,
        a: s.a || 0,
        pts: s.pts || 0,
        sh: s.sh || 0,
        gb: s.gb || 0,
        ct: s.ct || 0,
        foW: s.foW || 0,
        foA: s.foA || 0,
        sv: s.sv || 0,
        ga: s.ga || 0,
        w: s.w || 0,
        l: s.l || 0,
        team: teamById.get(s.teamId)?.shortName ?? "",
      });
    }
    return out;
  }, [leagueId, activeSeason, scope, remote]);

  const leaguePpg = useMemo(() => {
    if (remote) return remote.leaguePpg;
    const gp = rows.reduce((n, r) => n + r.gp, 0);
    const pts = rows.reduce((n, r) => n + r.pts, 0);
    return gp ? pts / gp : 0;
  }, [rows, remote]);
  const cats = useMemo(() => {
    const idx = indexCat(leaguePpg);
    // only the competitions we hold a game log for can be re-weighted
    const hasLogs = leagueId === "ncaa-d1" || leagueId === "pll";
    const supplied = scope === "season" && remote?.hasAdj;
    const adj = supplied
      ? {
          key: "adj",
          label: "Opp-adj PTS",
          value: (r: Row) => {
            const hit = remote?.rows.find((x) => x.slug === r.player.id);
            return hit?.adj ?? null;
          },
          format: (n: number) => n.toFixed(2),
        }
      : scope === "season" && hasLogs
        ? adjustedCat(activeSeason, games)
        : null;
    return [...CATS, ...(idx ? [idx] : []), ...(adj ? [adj] : [])];
  }, [leaguePpg, scope, activeSeason, games, leagueId, remote]);
  const cat = cats.find((c) => c.key === catKey) ?? cats[0];

  const pending = !!remote && (remote.league !== leagueId || remote.scope !== scope ||
    remote.season !== (activeSeason ?? "") || remote.stat !== cat.key || remote.pos !== pos);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);

  React.useEffect(() => {
    setFailed(false);
    if (!pending) return;
    const ctl = new AbortController();
    const qs = new URLSearchParams({ path: "/leaders", league: leagueId, scope, stat: cat.key, pos, v: first?.generated ?? "" });
    if (activeSeason) qs.set("season", activeSeason);
    fetch(`/data/page?${qs}`, { signal: ctl.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("Leaderboard unavailable");
        const next: LeadersSlice = await response.json();
        if (!ctl.signal.aborted) setRemote(next);
      })
      .catch(() => { if (!ctl.signal.aborted) setFailed(true); });
    return () => ctl.abort();
  }, [leagueId, scope, activeSeason, pos, cat.key, pending, first, retry]);

  React.useEffect(() => {
    if (pending) return;
    const url = new URL(window.location.href);
    const filters = {
      league: leagueId,
      scope: scope === "career" ? scope : null,
      season: scope === "season" ? activeSeason : null,
      pos: pos === "all" ? null : pos,
      stat: cat.key === "pts" ? null : cat.key,
    };
    for (const [key, value] of Object.entries(filters)) {
      if (value) url.searchParams.set(key, value);
      else url.searchParams.delete(key);
    }
    if (url.href !== window.location.href) window.history.replaceState(window.history.state, "", url);
  }, [leagueId, scope, activeSeason, pos, cat.key, pending]);

  const board = useMemo(() => {
    if (remote) {
      const list = rows.flatMap((r) => {
        const v = cat.value(r);
        return v === null ? [] : [{ r, v }];
      });
      return { list, minGames: remote.minGames };
    }
    const inGroup = (position: string) => {
      if (pos === "all") return true;
      if (pos === "G") return position === "G";
      if (pos === "D") return position === "D" || position === "LSM";
      if (pos === "M") return position === "M" || position === "SSDM" || position === "FO";
      return position === "A";
    };
    const eligible = rows.filter((r) => {
      if (!inGroup(r.player.position)) return false;
      if (cat.goalie) return (r.sv + r.ga) > 0 || r.ga > 0;
      return r.gp > 0;
    });
    const values = eligible
      .map((r) => ({ r, v: cat.value(r) }))
      .filter((x): x is { r: Row; v: number } => typeof x.v === "number" && Number.isFinite(x.v));
    if (!values.length) return { list: [], minGames: 0 };

    // A player must have played at least half as many games as the busiest qualifier,
    // so a 2-game cameo cannot sit above a full season.
    const maxGp = Math.max(...values.map((x) => x.r.gp));
    const minGames = cat.goalie
      ? Math.max(cat.key === "gaa" ? 5 : 4, Math.ceil(maxGp * 0.4))
      : Math.max(5, Math.ceil(maxGp * 0.5));
    const list = values
      .filter((x) => x.r.gp >= minGames)
      .sort((a, b) => (cat.asc ? a.v - b.v : b.v - a.v))
      .slice(0, 25);
    return { list, minGames };
  }, [rows, cat, pos, remote]);

  /* changing the ranked stat or the position filter re-ranks the same people:
     the rows slide to their new place rather than cutting to a new list */
  const body = useRef<HTMLTableSectionElement>(null);
  const motionKey = `${leagueId}|${cat.key}|${season ?? "career"}|${scope}|${pos}`;
  useFlipRows(body, [motionKey], { max: 30 });

  const league = leagueById.get(leagueId);

  // the ranked statistic is the headline column; the fixed G / AST / PTS columns skip it,
  // because "Points" beside "PTS" printed the same number twice
  const catTerm = cat.key === "fop" ? "fo" : cat.key;
  const leads = !["g", "a", "pts"].includes(cat.key);
  const headKeys = ["gp", ...(leads ? [catTerm] : []), "g", "a", "pts"];
  const rowCells = (r: (typeof board.list)[number]["r"], v: number) => {
    const cells: { k: string; value: React.ReactNode; strong?: boolean }[] = [{ k: "gp", value: r.gp }];
    if (leads) cells.push({ k: catTerm, value: cat.format(v), strong: true });
    cells.push({ k: "g", value: r.g, strong: cat.key === "g" });
    cells.push({ k: "a", value: r.a, strong: cat.key === "a" });
    cells.push({ k: "pts", value: r.pts, strong: cat.key === "pts" });
    return cells;
  };

  const period = scope === "career"
    ? `Career${seasons.length ? ` · ${seasons[seasons.length - 1]}–${seasons[0]}` : ""}`
    : activeSeason ?? "No seasons";
  const reset = () => {
    setLeagueId(first?.league ?? leagues[0]?.id ?? "ncaa-d1");
    setSeason(null);
    setScope("season");
    setPos("all");
    setCatKey("pts");
  };

  return (
    <div className="page scorebook">
      <div className="leaders-title">
        <h1>Stat leaders</h1>
        <button onClick={reset}>Reset filters</button>
      </div>
      <div className="leaders-filters">
        <div className="leaders-controls">
          <label className="field">
            <span className="field-label">Competition</span>
            <select
              className="input"
              value={leagueId}
              onChange={(e) => {
                setLeagueId(e.target.value);
                setSeason(null);
                setCatKey("pts"); // a goalie board on a box league just looks broken
              }}
            >
              {leagues.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Scope</span>
            <select
              className="input"
              value={scope}
              onChange={(e) => setScope(e.target.value as "season" | "career")}
            >
              <option value="season">Season</option>
              <option value="career">Career</option>
            </select>
          </label>
          <label className="field">
            <span className="field-label">Season</span>
            <select
              className="input"
              value={scope === "career" ? "" : activeSeason ?? ""}
              onChange={(e) => setSeason(e.target.value)}
              disabled={scope === "career" || !seasons.length}
            >
              {scope === "career" && <option value="">All years</option>}
              {seasons.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span className="field-label">Position</span>
            <select className="input" value={pos} onChange={(e) => setPos(e.target.value as Position)}>
              {Object.entries(positions).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
          </label>
          <label className="field leaders-stat-select">
            <span className="field-label">Stat</span>
            <select className="input" value={cat.key} onChange={(e) => setCatKey(e.target.value)}>
              {cats.map((c) => <option key={c.key} value={c.key}>{c.label}</option>)}
            </select>
          </label>
        </div>
        <div className="leaders-tabs" role="group" aria-label="Stat">
          {cats.map((c) => (
            <button key={c.key} aria-pressed={cat.key === c.key} onClick={() => setCatKey(c.key)}>
              {c.label}
            </button>
          ))}
        </div>
      </div>
      {pending ? (
        <div className="leaders-status" role="status">
          {failed ? <>Couldn’t load these standings. <button onClick={() => setRetry((n) => n + 1)}>Retry</button></> : "Loading leaders…"}
        </div>
      ) : (
        <section className="leaders-results" aria-label="Rankings">
          <div className="leaders-summary" role="status">
            <h2>{league?.name} · {period}</h2>
            <p>
              <span className="sr-only">{cat.label} · {positions[pos]} · </span>
              {board.minGames ? `Minimum ${board.minGames} games` : "No qualifiers"}
              {cat.minimum && ` · Minimum ${cat.minimum}`}
              {cat.key === "shp" && board.list.some(({ v }) => v > 100) &&
                " · Some records report more goals than shots. Percentages above 100% are unreliable."}
              {cat.key === "idx" && leaguePpg ? ` · 100 = this competition’s ${leaguePpg.toFixed(2)} points per game` : ""}
              {cat.key === "adj" && " · Each game weighted by the opponent’s Elo (1500 baseline), then averaged"}
              <Provenance feed="Published league statistics" />
            </p>
          </div>
          <BlockList
            motionKey={motionKey}
            rows={board.list.map(({ r, v }, i) => ({
              key: r.player.id,
              rank: i + 1,
              primary: (
                <Link to={`/player/${r.player.slug}`} className="cell-player">
                  <PlayerAvatar player={r.player} size={30} radius={6} />
                  <span className="cell-name">{r.player.name}</span>
                </Link>
              ),
              meta: linkTeam(r.team),
              cells: rowCells(r, v).map((c) => ({ label: <Term k={c.k} />, value: c.value, strong: c.strong })),
            }))}
          />
          <div className="leaders-desktop">
            <table className="data-table leaders-table">
              <caption className="sr-only">{cat.label} leaders · {league?.name} · {period} · {positions[pos]}</caption>
              <thead>
                <tr>
                  <th scope="col" className="c" aria-label="Rank">#</th>
                  <th scope="col">Player</th>
                  <th scope="col">Team</th>
                  {headKeys.map((k) => (
                    <th
                      scope="col"
                      key={k}
                      className={k === catTerm ? "r strong" : "r"}
                      aria-sort={k === catTerm ? (cat.asc ? "ascending" : "descending") : undefined}
                    >
                      {k === catTerm && (
                        <svg width="14" height="12" viewBox="0 0 14 12" aria-hidden="true">
                          <path d="M5 1v9m-4-4 4 4 4-4" transform={cat.asc ? "rotate(180 5 6)" : undefined}
                            stroke="currentColor" strokeWidth="1.5" fill="none" />
                        </svg>
                      )}
                      <Term k={k} />
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody ref={body}>
                {board.list.map(({ r, v }, i) => (
                  <tr key={r.player.id} data-k={r.player.id}>
                    <td className="c num muted">{i + 1}</td>
                    <td>
                      <Link to={`/player/${r.player.slug}`} className="leader-cell">
                        <PlayerAvatar player={r.player} size={30} radius={6} />
                        <span>{r.player.name}</span>
                      </Link>
                    </td>
                    <td className="muted small">{linkTeam(r.team)}</td>
                    {rowCells(r, v).map((c) => (
                      <td key={c.k} className={`r num${c.strong ? " strong" : ""}`}>
                        {c.value}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {!board.list.length ? (
            <p className="leaders-status">
              No players qualify for these filters. <button onClick={reset}>Clear filters</button>
            </p>
          ) : null}
        </section>
      )}
    </div>
  );
}

/** Sum a player's seasons inside one competition, for the career view. */
function careerRow(p: Player, leagueId: string) {
  const acc = { gp: 0, g: 0, a: 0, pts: 0, sh: 0, gb: 0, ct: 0, foW: 0, foA: 0, sv: 0, ga: 0, w: 0, l: 0, teamId: p.teamId };
  for (const x of p.seasons) {
    if (x.leagueId !== leagueId) continue;
    acc.gp += x.gp || 0;
    acc.g += x.g || 0;
    acc.a += x.a || 0;
    acc.pts += x.pts || 0;
    acc.sh += x.sh || 0;
    acc.gb += x.gb || 0;
    acc.ct += x.ct || 0;
    acc.foW += x.foW || 0;
    acc.foA += x.foA || 0;
    acc.sv += x.sv || 0;
    acc.ga += x.ga || 0;
    acc.w += x.w || 0;
    acc.l += x.l || 0;
  }
  return acc;
}
