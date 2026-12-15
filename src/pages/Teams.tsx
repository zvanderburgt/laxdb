import React, { useMemo, useRef, useState } from "react";
import { loadScores } from "../lib/schedule";
import { pageSlice, type PageSlice } from "../lib/page";
import type { Player } from "../lib/types";
import { clubInk } from "../lib/palette";
import { Link, useRoute, useTheme } from "../lib/app";
import { useFlipRows } from "../lib/motion";
import { seriesFor } from "../lib/series";
import { returningProduction } from "../lib/returning";
import {
  careerTotals,
  loadGames,
  currentSeason,
  data,
  leagueById,
  leaguePlayerCount,
  POLL_LABELS,
  rosterOf,
  teamOrigins,
  teamSeasonStats,
  teamById,
  teamByName,
  teamBySlug,
  teamOf,
} from "../lib/data";
import { Avatar, BlockList, Card, Empty, PositionBadge, SectionHead, SkeletonCard, Stat, PlayerAvatar, Term, TermFor, TeamLogo } from "../components/ui";
import { fmtDate } from "../lib/data";
import {
  fixturesFor,
  gameHref,
  normName,
  seasonRecord,
  type Fixture,
  type ScorePayload,
} from "../lib/schedule";
import type { Team } from "../lib/types";

function ReturningCard({ team }: { team: Team }) {
  const slice = pageSlice("/team") as Extract<PageSlice, { route: "/team" }> | null;
  const r = React.useMemo(() => slice?.returning ?? returningProduction(team), [team.id, slice]);
  if (!r) return null;
  const pct = Math.round(r.share * 100);
  return (
    <Card padded={false} className="standings-card">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">Returning production</h3>
          <p className="muted small">
            Share of {r.from} points from players who also appear on the {r.to} roster
          </p>
        </div>
        <span className="num strong returning-pct">{pct}%</span>
      </div>
      <div className="returning-bar" aria-hidden="true">
        <span style={{ width: `${pct}%` }} />
      </div>
      <div className="returning-body">
        <span className="muted small">
          {r.returningPoints} of {r.totalPoints} points · {r.kept} players back
        </span>
        {r.lost.length ? (
          <span className="muted small">
            Biggest departures:{" "}
            {r.lost.map((l, i) => (
              <React.Fragment key={l.slug}>
                {i ? " · " : ""}
                <Link to={`/player/${l.slug}`}>
                  {l.name} ({l.pts})
                </Link>
              </React.Fragment>
            ))}
          </span>
        ) : null}
      </div>
    </Card>
  );
}

function HonoursCard({ team }: { team: Team }) {
  const picks = React.useMemo(() => {
    const out: { year: number; tier: string; name: string; slug?: string }[] = [];
    for (const block of data.history?.allAmericans ?? []) {
      for (const group of block.teams) {
        for (const sel of group.players) {
          if (sel.teamId !== team.id) continue;
          const player = data.players.find(
            (p) => p.name.toLowerCase().replace(/[^a-z]/g, "") === sel.name.toLowerCase().replace(/[^a-z]/g, ""),
          );
          out.push({ year: block.year, tier: group.team, name: sel.name, slug: player?.slug });
        }
      }
    }
    return out.sort((a, b) => b.year - a.year || a.tier.localeCompare(b.tier));
  }, [team.id]);

  if (!picks.length) return null;

  return (
    <Card padded={false} className="standings-card">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">All-Americans</h3>
          <p className="muted small">USILA selections 2023–2026 · {picks.length} honors</p>
        </div>
      </div>
      <ul className="honour-list">
        {picks.map((p, i) => (
          <li key={`${p.year}-${p.name}-${i}`}>
            <span className="num muted small">{p.year}</span>
            <span>
              {p.slug ? <Link to={`/player/${p.slug}`}>{p.name}</Link> : p.name}
            </span>
            <span className="muted small">{p.tier}</span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function SeriesCard({ team }: { team: Team }) {
  const [result, setResult] = React.useState<{ season: string; rows: import("../lib/series").Series[] } | null>(null);
  const [fixtures, setFixtures] = React.useState<Fixture[]>([]);
  // "we have not looked yet" and "we looked and there is nothing" are different states: without
  // this flag a team whose slice carries no series kept the skeleton on screen forever
  const [settled, setSettled] = React.useState(false);

  React.useEffect(() => {
    let alive = true;
    setSettled(false);
    const slice = pageSlice("/team") as Extract<PageSlice, { route: "/team" }> | null;
    if (slice) {
      // a database-backed load carries the series, so this page never fetches the game log — but the
      // score beside each meeting still comes from the scorecard
      setResult(slice.series.season ? { season: slice.series.season, rows: slice.series.rows as any } : null);
      setSettled(true);
      loadScores().then((payload) => alive && setFixtures(fixturesFor(team, payload)));
      return () => {
        alive = false;
      };
    }
    loadGames()
      .then((all) => {
        if (alive) setResult(seriesFor(team, all));
      })
      .catch(() => {
        if (alive) setResult(null);
      })
      .finally(() => {
        if (alive) setSettled(true);
      });
    // the scorecard for each meeting, from the same feed the schedule reads
    loadScores().then((payload) => alive && setFixtures(fixturesFor(team, payload)));
    return () => {
      alive = false;
    };
  }, [team.id]);

  if (!settled) return <SkeletonCard title="Season series" sub="Rebuilding from the box scores" rows={5} cols={4} />;
  if (!result || result.rows.length < 3) return null;

  // the newest meeting with that opponent — the series aggregate is a season, but the score
  // we can show is the last game we hold for it
  const meeting = (name: string) => {
    const key = normName(name);
    return fixtures.find((f) => {
      const k = normName(f.opponent);
      return k.startsWith(key) || key.startsWith(k);
    });
  };

  const scoreCell = (name: string, fallback: string) => {
    const f = meeting(name);
    if (!f) return fallback;
    return (
      <span className={f.us > f.them ? "strong" : ""}>
        {f.us}–{f.them}
      </span>
    );
  };
  const opponentCell = (name: string) => {
    const opp = teamByName(name);
    return opp ? (
      <Link to={`/team/${opp.slug}`} className="cell-link">
        {opp.shortName}
      </Link>
    ) : (
      name
    );
  };
  /** The date is the way into the box score: every meeting we hold a score for has a page. */
  const lastMeetingCell = (last: string, name: string) => {
    const f = meeting(name);
    const href = f ? gameHref(f, team) : null;
    return href ? (
      <Link to={href} className="cell-link">
        {fmtDate(f!.date)}
      </Link>
    ) : (
      fmtDate(last)
    );
  };

  return (
    <Card padded={false} className="standings-card panel-in">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">Season series</h3>
          <p className="muted small">
            {result.season} · rebuilt from the box scores ·{" "}
            <Link to={`/vs/${team.slug}/`}>head to head →</Link>
          </p>
        </div>
      </div>
      <BlockList
        rows={result.rows.map((r) => ({
          key: r.opponent,
          primary: opponentCell(r.opponent),
          cells: [
            { label: <Term k="wl" />, value: `${r.w}–${r.l}`, strong: true },
            { label: "Last meeting", value: lastMeetingCell(r.last, r.opponent) },
            { label: "Score", value: scoreCell(r.opponent, r.result) },
          ],
        }))}
      />
      <div className="table-scroll hide-sm">
        <table className="data-table">
          <thead>
            <tr>
              <th>Opponent</th>
              <th className="r"><Term k="wl" /></th>
              <th className="r">Last meeting</th>
              <th className="r">Score</th>
            </tr>
          </thead>
          <tbody>
            {result.rows.map((r) => (
              <tr key={r.opponent}>
                <td>{opponentCell(r.opponent)}</td>
                <td className="r num strong">
                  {r.w}–{r.l}
                </td>
                <td className="r num muted">{lastMeetingCell(r.last, r.opponent)}</td>
                <td className="r num">{scoreCell(r.opponent, r.result)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

/**
 * Schedule and results, newest first, one season at a time.
 *
 * Only D1 and the PLL publish a scorecard (`scores.json`); NLL, MCLA and the box leagues have
 * no score feed at all, so this card simply does not render for them.
 */
/**
 * The club's whole record on one card: every season we hold, the leading scorer of each, and the
 * results totals they add up to. Separate from **Recent seasons**, which only shows the ESPN rows.
 */
function FranchiseHistoryCard({ team }: { team: Team }) {
  const slice = pageSlice("/team") as Extract<PageSlice, { route: "/team" }> | null;
  const rows = useMemo(() => {
    if (slice) {
      const results = new Map((team.history ?? []).map((h) => [h.season, h]));
      // `team.history` seasons are numbers, the seasons table's are text: compare them as text
      const seasons = [...new Set([...slice.seasons.map((x) => String(x.season)), ...results.keys()].map(String))].sort(
        (a, b) => b.localeCompare(a),
      );
      return seasons.map((season) => {
        const entry = slice.seasons.find((x) => x.season === season);
        const result = results.get(season);
        return {
          season,
          league: entry ? leagueById.get(entry.leagueId)?.short ?? "" : "",
          w: result?.w ?? null,
          l: result?.l ?? null,
          gf: result?.gf ?? null,
          ga: result?.ga ?? null,
          leader: entry?.leader ?? null,
          players: entry?.players ?? 0,
        };
      });
    }
    const bySeason = new Map<
      string,
      { leagueId: string; players: Set<string>; leader: { name: string; slug: string; pts: number } | null }
    >();
    for (const p of data.players) {
      for (const s of p.seasons) {
        if (s.teamId !== team.id) continue;
        const entry = bySeason.get(s.season) ?? { leagueId: s.leagueId, players: new Set<string>(), leader: null };
        entry.players.add(p.id);
        const pts = s.pts ?? (s.g ?? 0) + (s.a ?? 0);
        if (pts > (entry.leader?.pts ?? 0)) entry.leader = { name: p.name, slug: p.slug, pts };
        bySeason.set(s.season, entry);
      }
    }
    const results = new Map((team.history ?? []).map((h) => [h.season, h]));
    const seasons = [...new Set([...bySeason.keys(), ...results.keys()])].sort((a, b) => b.localeCompare(a));
    return seasons.map((season) => {
      const entry = bySeason.get(season);
      const result = results.get(season);
      return {
        season,
        league: entry ? leagueById.get(entry.leagueId)?.short ?? "" : "",
        w: result?.w ?? null,
        l: result?.l ?? null,
        gf: result?.gf ?? null,
        ga: result?.ga ?? null,
        leader: entry?.leader ?? null,
        players: entry?.players.size ?? 0,
      };
    });
  }, [team.id, slice]);

  if (!rows.length) return null;

  const totals = rows.reduce(
    (acc, r) => ({
      w: acc.w + (r.w ?? 0),
      l: acc.l + (r.l ?? 0),
      gf: acc.gf + (r.gf ?? 0),
      ga: acc.ga + (r.ga ?? 0),
      withResult: acc.withResult + (r.w === null ? 0 : 1),
      players: acc.players,
    }),
    { w: 0, l: 0, gf: 0, ga: 0, withResult: 0, players: 0 },
  );
  const span = `${rows[rows.length - 1].season}–${rows[0].season}`;
  const num = (v: number | null) => (v === null ? "—" : v);
  // a box club publishes no game results: four empty columns are noise, so they go entirely
  const hasResults = totals.withResult > 0;

  return (
    <Card padded={false} className="standings-card">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">Franchise history</h3>
          <p className="muted small">
            {rows.length} {rows.length === 1 ? "season" : "seasons"} on record · {span}
            {totals.withResult ? ` · ${totals.w}–${totals.l} from published results` : ""}
          </p>
        </div>
      </div>
      <BlockList
        rows={rows.map((r) => ({
          key: r.season,
          primary: <span className="num strong">{r.season}</span>,
          meta: [r.league, r.players ? `${r.players} players` : ""].filter(Boolean).join(" · "),
          cells: hasResults
            ? [
                { label: <Term k="w" />, value: num(r.w) },
                { label: <Term k="l" />, value: num(r.l) },
                { label: <Term k="gf" />, value: num(r.gf) },
                { label: <Term k="ga" />, value: num(r.ga) },
              ]
            : [
                { label: <Term k="gp" />, value: r.players },
                { label: "PTS", value: r.leader?.pts ?? 0 },
              ],
          note: r.leader ? (
            <>
              Leading scorer:{" "}
              <Link to={`/player/${r.leader.slug}`} className="cell-link">
                {r.leader.name}
              </Link>{" "}
              <span className="num">{r.leader.pts} PTS</span>
            </>
          ) : null,
        }))}
      />
      <div className="table-scroll hide-sm">
        <table className="data-table">
          <thead>
            <tr>
              <th>Season</th>
              <th>League</th>
              {hasResults ? (
                <>
                  <th className="r"><Term k="w" /></th>
                  <th className="r"><Term k="l" /></th>
                  <th className="r"><Term k="gf" /></th>
                  <th className="r"><Term k="ga" /></th>
                </>
              ) : (
                <th className="r">Players</th>
              )}
              <th>Leading scorer</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.season}>
                <td className="num strong">{r.season}</td>
                <td className="muted small">{r.league || "—"}</td>
                {hasResults ? (
                  <>
                    <td className="r num">{num(r.w)}</td>
                    <td className="r num">{num(r.l)}</td>
                    <td className="r num">{num(r.gf)}</td>
                    <td className="r num">{num(r.ga)}</td>
                  </>
                ) : (
                  <td className="r num">{r.players}</td>
                )}
                <td>
                  {r.leader ? (
                    <>
                      <Link to={`/player/${r.leader.slug}`} className="cell-link">
                        {r.leader.name}
                      </Link>{" "}
                      <span className="num muted">{r.leader.pts}</span>
                    </>
                  ) : (
                    <span className="muted">—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {totals.withResult ? (
        <div className="table-note">
          Published results add up to {totals.w}–{totals.l} · {totals.gf} goals for · {totals.ga} against
        </div>
      ) : (
        <div className="table-note">This competition publishes no game results, so only the scorer is known.</div>
      )}
    </Card>
  );
}

function ScheduleCard({ team }: { team: Team }) {
  const [fixtures, setFixtures] = React.useState<Fixture[] | null>(null);
  const [season, setSeason] = React.useState<string | null>(null);

  React.useEffect(() => {
    let alive = true;
    loadScores().then((payload) => alive && setFixtures(fixturesFor(team, payload)));
    return () => {
      alive = false;
    };
  }, [team.id]);

  if (!fixtures || fixtures.length < 3) return null;

  const seasons = [...new Set(fixtures.map((f) => f.season))].sort().reverse();
  const active = season && seasons.includes(season) ? season : seasons[0];
  const rows = fixtures.filter((f) => f.season === active).sort((a, b) => a.date.localeCompare(b.date));
  const record = seasonRecord(rows);

  const opponentCell = (f: Fixture) =>
    f.opponentSlug ? (
      <Link to={`/team/${f.opponentSlug}`} className="cell-link">
        {teamByName(f.opponent)?.shortName ?? f.opponent}
      </Link>
    ) : (
      f.opponent
    );

  const resultCell = (f: Fixture) => {
    const href = gameHref(f, team);
    const body = <span className={f.won ? "strong" : ""}>{f.us}–{f.them}</span>;
    return href ? (
      <Link to={href} className="cell-link">
        {body}
      </Link>
    ) : (
      body
    );
  };

  return (
    <Card padded={false} className="standings-card panel-in">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">Schedule &amp; results</h3>
          <p className="muted small">
            {active} · {record.w}–{record.l} in {record.games} games · every score links to the box score
          </p>
        </div>
        {seasons.length > 1 ? (
          <select
            className="input"
            value={active}
            onChange={(e) => setSeason(e.target.value)}
            aria-label="Season"
          >
            {seasons.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        ) : null}
      </div>
      <BlockList
        rows={rows.map((f) => ({
          key: `${f.date}-${f.opponent}`,
          primary: opponentCell(f),
          // the venue only exists for PLL rows; for D1 say which side we were, like the table
          meta: f.venue ? `${f.home ? "vs" : "at"} · ${f.venue}` : f.home ? "home" : "away",
          cells: [
            { label: "Date", value: fmtDate(f.date) },
            { label: <Term k="wl" />, value: f.won ? "W" : "L", strong: true },
            { label: "Score", value: resultCell(f) },
          ],
        }))}
      />
      <div className="table-scroll hide-sm">
        <table className="data-table">
          <thead>
            <tr>
              <th>Date</th>
              <th>Opponent</th>
              <th className="r">Site</th>
              <th className="r"><Term k="wl" /></th>
              <th className="r">Score</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((f) => (
              <tr key={`${f.date}-${f.opponent}`}>
                <td className="num muted">{fmtDate(f.date)}</td>
                <td>{opponentCell(f)}</td>
                <td className="r muted small">{f.home ? "home" : "away"}</td>
                <td className={`r num ${f.won ? "strong" : "muted"}`}>{f.won ? "W" : "L"}</td>
                <td className="r num">{resultCell(f)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

export function TeamsPage() {
  // a database-backed load carries each club's roster size and career points, which the card prints
  const slice = pageSlice("/teams") as Extract<PageSlice, { route: "/teams" }> | null;
  const [q, setQ] = useState("");
  const [league, setLeague] = useState("all");

  /* filtering the directory closes the gaps between the cards that stay */
  const directory = useRef<HTMLDivElement>(null);
  useFlipRows(directory, [`${q}|${league}`], { max: 60 });

  const teams = useMemo(() => {
    const needle = q.trim().toLowerCase();
    return data.teams
      .filter((t) => (league === "all" ? true : t.leagueId === league))
      .filter((t) =>
        // 390 of 471 teams carry no city, so the directory search threw on any
        // keystroke until the field was allowed to be absent
        needle ? t.name.toLowerCase().includes(needle) || (t.city ?? "").toLowerCase().includes(needle) : true
      )
      .sort((a, b) => a.name.localeCompare(b.name));
  }, [q, league]);

  const grouped = useMemo(() => {
    const map = new Map<string, typeof teams>();
    for (const t of teams) {
      const arr = map.get(t.leagueId) ?? [];
      arr.push(t);
      map.set(t.leagueId, arr);
    }
    return [...map.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  }, [teams]);

  return (
    <div className="page" ref={directory}>
      <div className="page-head">
        <div>
          <div className="eyebrow">Directory</div>
          <h1>Teams</h1>
          <p className="muted">{teams.length} programs across {grouped.length} competitions</p>
        </div>
      </div>

      <div className="filterbar">
        <div className="filter-search">
          <svg viewBox="0 0 20 20" width="16" height="16" aria-hidden="true">
            <circle cx="8.5" cy="8.5" r="5.5" fill="none" stroke="currentColor" strokeWidth="1.8" />
            <path d="M12.8 12.8L17 17" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" />
          </svg>
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search teams or cities" aria-label="Search teams" />
        </div>
        <select value={league} onChange={(e) => setLeague(e.target.value)} aria-label="League">
          <option value="all">All competitions</option>
          {data.leagues.map((l) => (
            <option key={l.id} value={l.id}>{l.name}</option>
          ))}
        </select>
      </div>

      {grouped.length === 0 ? <Empty title="No teams match" /> : null}

      {grouped.map(([lid, list]) => (
        <section key={lid} className="team-group">
          <SectionHead
            eyebrow={leagueById.get(lid)?.level}
            title={leagueById.get(lid)?.name ?? lid}
            action={<Link className="link-arrow small" to={`/league/${lid}`}>League page →</Link>}
          />
          <div className="team-grid">
            {list.map((t) => {
              const given = (t as unknown as { players?: number; pts?: number }).players;
              const roster = given === undefined ? rosterOf(t.id) : null;
              const pts = (t as unknown as { pts?: number }).pts ?? (roster ?? []).reduce((n, p) => n + careerTotals(p).pts, 0);
              const count = given ?? roster?.length ?? 0;
              return (
                <Link key={t.id} to={`/team/${t.slug}`} className="team-card" data-k={t.id}>
                  <span className={`team-crest ${t.logo ? "has-logo" : ""}`}>
                    {t.logo ? <TeamLogo team={t} size={44} /> : t.shortName.slice(0, 2).toUpperCase()}
                  </span>
                  <span className="team-card-body">
                    <span className="team-card-name">{t.shortName}</span>
                    <span className="team-card-sub">{[t.conference, t.city].filter(Boolean).join(" · ")}</span>
                    <span className="team-card-meta">
                      {count} players · {pts.toLocaleString()} career pts
                    </span>
                  </span>
                </Link>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

export function TeamPage() {
  const route = useRoute();
  const slug = route.path.split("/")[2] ?? "";
  const team = teamBySlug.get(slug);
  if (!team) {
    return (
      <div className="page">
        <Empty title="Team not found" />
        <div style={{ textAlign: "center" }}><Link className="btn btn-primary" to="/teams">All teams</Link></div>
      </div>
    );
  }
  const league = leagueById.get(team.leagueId);
  const { theme } = useTheme();
  const club = clubInk(team.colors, theme);
  const slice = pageSlice("/team") as Extract<PageSlice, { route: "/team" }> | null;
  const roster = slice
    ? (slice.roster.map((r) => ({
        id: r.slug, slug: r.slug, name: r.name,
        firstName: r.name.split(" ")[0] ?? "",
        lastName: r.name.split(" ").slice(1).join(" "),
        position: r.position, positionName: r.positionName, teamId: team.id,
        photo: r.photo ?? undefined, classYear: r.classYear,
        // `currentSeason()` reads the last row of this array, so the slice hands over exactly one
        seasons: [
          {
            season: "", gp: r.seasonGp ?? 0, pts: r.seasonPts ?? 0,
            g: r.seasonG ?? 0, a: r.seasonA ?? 0, gb: r.seasonGb ?? 0, ct: r.seasonCt ?? 0,
          },
        ],
      })) as unknown as Player[])
    : rosterOf(team.id);
  const origins = slice ? slice.origins : teamOrigins(team.id);
  const stats = slice ? slice.stats : teamSeasonStats(team.id);
  const skaters = roster.filter((p) => p.position !== "G");
  const goalies = roster.filter((p) => p.position === "G");
  const leaders = [...skaters].sort((a, b) => (currentSeason(b).pts ?? 0) - (currentSeason(a).pts ?? 0)).slice(0, 3);
  // box feeds publish penalties, not ground balls — a GB column there is a column of zeros
  const box = league?.type === "box";
  const lastCol = box ? "PIM" : "GB";

  // one club under several names: totals across the lineage, not just this row
  const franchiseTotals = slice
    ? slice.franchise
    : (() => {
    const ids = new Set(
      ((team.franchise?.names ?? []).map((n) => n.teamId).filter(Boolean) as string[]).concat(team.id),
    );
    const players = new Set<string>();
    let seasons = 0;
    let points = 0;
    for (const p of data.players) {
      let hit = false;
      for (const s of p.seasons) {
        if (!ids.has(s.teamId)) continue;
        seasons += 1;
        points += s.pts ?? 0;
        hit = true;
      }
      if (hit) players.add(p.id);
    }
    return { players: players.size, seasons, points };
  })();

  // what each name actually played in our data, which is finer than the wiki range
  const playedUnder = (teamId?: string | null) => {
    if (!teamId) return null;
    if (slice) return slice.playedUnder[teamId] ?? null;
    let first = 0;
    let last = 0;
    for (const p of data.players) {
      for (const s of p.seasons) {
        if (s.teamId !== teamId) continue;
        const y = Number(s.season);
        if (!y) continue;
        first = first ? Math.min(first, y) : y;
        last = Math.max(last, y);
      }
    }
    return first ? { first, last } : null;
  };

  return (
    <div className="profile" style={{ ["--club" as string]: club } as React.CSSProperties}>
      <div className="profile-hero team-hero">
        <div className="profile-hero-inner profile-banner">
          <div className="crumbs">
            <Link to="/teams">Teams</Link>
            <span>/</span>
            <Link to={`/league/${team.leagueId}`}>{league?.name}</Link>
            <span>/</span>
            <span aria-current="page">{team.name}</span>
          </div>
          <div className="profile-head">
            <span
              className={`team-crest xl ${team.logo ? "has-logo" : ""}`}
              data-cms="team.colors"
              data-cms-id={team.id}
            >
              <span className="cms-logo" data-cms="team.logo" data-cms-id={team.id}>
                {team.logo ? <TeamLogo team={team} size={88} /> : team.shortName.slice(0, 2).toUpperCase()}
              </span>
            </span>
            <div className="profile-id">
              <div className="profile-tags">
                <span className="tag">{league?.short}</span>
                {team.conference && team.conference !== league?.name ? (
                  <span className="tag">{team.conference}</span>
                ) : null}
                <span className="tag">{league?.type === "box" ? "Box lacrosse" : "Field lacrosse"}</span>
              </div>
              <h1 data-cms="team.name" data-cms-id={team.id}>{team.name}</h1>
              {(() => {
                // the tags above already carry the league and the code; repeating them
                // here left a hero with the same string twice and no city line
                const shown = new Set(
                  [league?.short, team.conference, box ? "Box lacrosse" : "Field lacrosse"]
                    .filter(Boolean)
                    .map((x) => String(x).toLowerCase()),
                );
                const city = team.city && !shown.has(team.city.toLowerCase()) ? team.city : null;
                const leagueName = league?.name && !shown.has(league.name.toLowerCase()) ? league.name : null;
                if (!city && !leagueName) return null;
                return (
                  <div className="profile-sub">
                    {city ? <span>{city}</span> : null}
                    {city && leagueName ? <span className="dot">·</span> : null}
                    {leagueName ? <Link to={`/league/${team.leagueId}`}>{leagueName}</Link> : null}
                  </div>
                );
              })()}
              <div className="profile-meta">
                {team.record ? (
                  <span>
                    <b>{team.record.w}–{team.record.l}</b> record
                    {team.record.rank ? (
                      <>
                        {" · "}
                        <b>#{team.record.rank}</b> of {team.record.teams}
                        {team.record.group && team.record.overallRank ? ` in ${team.record.group}` : ""}
                      </>
                    ) : null}
                  </span>
                ) : null}
                <span><b>{roster.length}</b> players tracked</span>
                <span>
                  <b>
                    {slice
                      ? slice.rosterTotals.seasons
                      : roster.reduce((n, p) => n + p.seasons.length, 0)}
                  </b>{" "}
                  player-seasons
                </span>
                <span>
                  <b>
                    {(slice
                      ? slice.rosterTotals.points
                      : roster.reduce((n, p) => n + careerTotals(p).pts, 0)
                    ).toLocaleString()}
                  </b>{" "}
                  career points
                </span>
              </div>
            </div>
          </div>
        </div>
      </div>

      <div className="page">
        {team.franchise ? (
          <Card className="franchise-card">
            <div className="eyebrow">Franchise</div>
            <p className="muted small">
              {team.franchise.source === "alias"
                ? "Our sources record this club under more than one name. Each name keeps its own seasons and is linked here."
                : "This club has been renamed. Seasons under each name stay with that name and are linked here."}
            </p>
            <ul className="franchise-list">
              {team.franchise.names.map((n) => {
                const t = n.teamId ? teamById.get(n.teamId) : undefined;
                const viewing = n.teamId === team.id;
                const isLatest = n.to === null;
                const played = playedUnder(n.teamId);
                // the wiki ranges overlap at the rename year; our own seasons do not
                const from = played?.first ?? n.from ?? null;
                const to = n.to === null ? "now" : played && played.last < n.to ? played.last : n.to;
                return (
                  <li key={n.name} className={viewing ? "is-viewing" : undefined}>
                    <span className="franchise-name">
                      {t && !viewing ? <Link to={`/team/${t.slug}`}>{t.name}</Link> : n.name}
                    </span>
                    <span className="franchise-years num">
                      {from && to === from ? from : `${from ?? "—"}–${to}`}
                    </span>
                    <span className="franchise-status">
                      {isLatest ? <span className="tag tag-accent">Current</span> : null}
                    </span>
                  </li>
                );
              })}
            </ul>
            <p className="muted small franchise-total">
              Across every name: {franchiseTotals.players} players ·{" "}
              {franchiseTotals.seasons} player-seasons ·{" "}
              {franchiseTotals.points.toLocaleString()} career points
            </p>
          </Card>
        ) : null}
        <ReturningCard team={team} />
        <ScheduleCard team={team} />
        <HonoursCard team={team} />
        <SeriesCard team={team} />

        <FranchiseHistoryCard team={team} />

        <Card>
          <div className="card-toolbar">
            <div>
              <h3 className="card-title">Season at a glance</h3>
              <p className="muted small">
                {data.meta.season} · rolled up from the roster{stats.gapg ? " and league results" : ""}
              </p>
            </div>
          </div>
          <div className="stat-group-grid team-stats">
            <Stat label="Goals / game" value={stats.gpg ? stats.gpg.toFixed(1) : "—"} tone="accent" />
            <Stat label="Goals allowed / game" value={stats.gapg ? stats.gapg.toFixed(1) : "—"} />
            <Stat label="Shooting %" value={stats.shotPct ? stats.shotPct.toFixed(1) : "—"} />
            <Stat label="Save %" value={stats.savePct ? stats.savePct.toFixed(1) : "—"} />
            {stats.foPct ? <Stat label="Faceoff %" value={stats.foPct.toFixed(1)} /> : null}
          </div>
        </Card>
        <div className="leader-grid">
          <Card padded={false} className="leader-table">
            <div className="card-toolbar">
              <div>
                <h3 className="card-title">Roster</h3>
                <p className="muted small">{data.meta.season} season · {skaters.length} skaters · {goalies.length} goalies</p>
              </div>
            </div>
            {/* a table cannot fit eight columns on a phone without sideways scrolling,
                so each player is a block that reflows to two rows under 640px */}
            <div className="roster-list">
              <div className="roster-head" aria-hidden="true">
                <span>Player</span>
                <span className="roster-pos">Pos</span>
                <span className="roster-class">Class</span>
                <span className="roster-stats">
                  <span><Term k="gp" /></span>
                  <span><Term k="g" /></span>
                  <span><Term k="a" /></span>
                  <span><Term k="pts" /></span>
                  <span><Term k={lastCol === "PIM" ? "pim" : "gb"} /></span>
                </span>
              </div>
              {roster.map((p) => {
                const s = currentSeason(p);
                const isG = p.position === "G";
                return (
                  <div className="roster-row" key={p.id}>
                    <Link to={`/player/${p.slug}`} className="cell-player roster-who">
                      <PlayerAvatar player={p} size={28} />
                      <span className="cell-name">{p.name}</span>
                    </Link>
                    <span className="roster-pos"><PositionBadge pos={p.position} /></span>
                    <span className="roster-class muted">{p.classYear ?? "—"}</span>
                    <span className="roster-stats">
                      <span><b className="num">{s.gp}</b><i><Term k="gp" /></i></span>
                      <span><b className="num">{isG ? "—" : s.g}</b><i><Term k="g" /></i></span>
                      <span><b className="num">{isG ? "—" : s.a}</b><i><Term k="a" /></i></span>
                      <span><b className="num strong">{isG ? "—" : s.pts}</b><i><Term k="pts" /></i></span>
                      <span>
                        <b className="num">{box ? s.pen ?? 0 : s.gb}</b>
                        <i><Term k={lastCol === "PIM" ? "pim" : "gb"} /></i>
                      </span>
                    </span>
                  </div>
                );
              })}
            </div>
            {roster.length === 0 ? <div className="table-note">No players indexed for this program yet.</div> : null}
          </Card>

          <div className="stack">
            <Card>
              <div className="eyebrow">Team leaders · {data.meta.season}</div>
              {leaders.map((p) => {
                const s = currentSeason(p);
                return (
                  <Link key={p.id} to={`/player/${p.slug}`} className="leader-mini">
                    <PlayerAvatar player={p} size={36} />
                    <span className="leader-id">
                      <span className="leader-name">{p.name}</span>
                      <span className="leader-meta">{p.positionName}</span>
                    </span>
                    <span className="leader-pts">
                      <span className="num strong">{s.pts}</span>
                      <span className="leader-pts-lbl">PTS</span>
                    </span>
                  </Link>
                );
              })}
              {leaders.length === 0 ? <p className="muted small">No skaters indexed.</p> : null}
            </Card>
            {origins.schools.length || origins.towns.length ? (
              <Card>
                <div className="eyebrow">Where they come from</div>
                <div className="origin-block">
                  <h5>High schools</h5>
                  <ul className="origin-list">
                    {origins.schools.map((o) => (
                      <li key={o.label}>
                        <span>{o.label}</span>
                        <span className="num muted">{o.count}</span>
                      </li>
                    ))}
                    {origins.schools.length === 0 ? <li className="muted">Not published for this league</li> : null}
                  </ul>
                </div>
                <div className="origin-block">
                  <h5>Hometowns</h5>
                  <ul className="origin-list">
                    {origins.towns.map((o) => (
                      <li key={o.label}>
                        <span>{o.label}</span>
                        <span className="num muted">{o.count}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </Card>
            ) : null}
            {team.staff && team.staff.length ? (
              <Card>
                <div className="eyebrow">Support staff</div>
                <ul className="staff-list" data-cms="team.staff" data-cms-id={team.id}>
                  {team.staff.map((s, i) => (
                    <li key={`${s.name}-${i}`}>
                      <span className="staff-role">{s.role}</span>
                      <span className="staff-name">{s.name}</span>
                    </li>
                  ))}
                </ul>
              </Card>
            ) : null}
            <Card>
              <div className="eyebrow">Program</div>
              <dl className="facts">
                <div>
                  <dt>Conference</dt>
                  <dd data-cms="team.conference" data-cms-id={team.id}>{team.conference || "—"}</dd>
                </div>
                <div>
                  <dt>City</dt>
                  <dd data-cms="team.city" data-cms-id={team.id}>{team.city || "—"}</dd>
                </div>
                <div>
                  <dt>Competition</dt>
                  <dd>
                    {league ? (
                      <Link to={`/league/${league.id}`} className="cell-link">
                        {league.name}
                      </Link>
                    ) : (
                      "—"
                    )}
                  </dd>
                </div>
                {team.elo ? <div><dt>Elo rating</dt><dd>{team.elo}{team.sos ? ` · SOS ${team.sos}` : ""}</dd></div> : null}
                {team.pollRanks && Object.keys(team.pollRanks).length ? (
                  <div>
                    <dt>Rankings</dt>
                    <dd>
                      {Object.entries(team.pollRanks)
                        .map(([k, v]) => `${POLL_LABELS[k] ?? k} #${v}`)
                        .join(" · ")}
                    </dd>
                  </div>
                ) : null}
                <div><dt>Format</dt><dd>{league?.type === "box" ? "Box (6v6)" : "Field (10v10)"}</dd></div>
              </dl>
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
