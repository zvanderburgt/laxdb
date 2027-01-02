import React, { useMemo, useRef, useState } from "react";
import { miniPlayer, pageSlice, type PageSlice } from "../lib/page";
import type { Player } from "../lib/types";
import { useFlipRows } from "../lib/motion";
import { Link, useRoute } from "../lib/app";
import {
  careerTotals,
  currentSeason,
  data,
  leagueById,
  leagueOrigins,
  POLL_LABELS,
  leaguePlayerCount,
  leagueTeams,
  positionLabel,
  positionOrder,
  ratedTeams,
  SEASON_RANGE,
  teamById,
  teamOf,
} from "../lib/data";
import { Avatar, BlockList, Card, Empty, PositionBadge, Provenance, Segmented, Stat, PlayerAvatar, Term, TeamLogo } from "../components/ui";
import type { League, Team } from "../lib/types";

const LEVEL_ORDER = [
  "College", "College Club", "Professional", "Senior A", "Senior B",
  "Junior A", "Junior B", "Junior C", "High School", "International",
];
const levelRank = (lvl: string) => {
  const i = LEVEL_ORDER.indexOf(lvl);
  return i === -1 ? 99 : i;
};

export function LeaguesPage() {
  // a database-backed load carries the cards already aggregated: counts and the leading scorer per
  // competition cost a scan of 26k players in the browser
  const slice = pageSlice("/leagues") as Extract<PageSlice, { route: "/leagues" }> | null;
  // one grid, ordered by level: a section heading per level left a full row of
  // empty columns whenever a level had a single competition. The level now
  // rides on each card, so nineteen leagues fill four rows instead of eight.
  const cards = useMemo(() => {
    if (slice) {
      // the endpoint answers ordered by name; the grid's order is a product decision and lives here
      return slice.cards
        .map((c) => ({
          league: c.league,
          top: c.top ? miniPlayer(c.top) : undefined,
          teams: c.teams,
          players: c.players,
        }))
        .sort(
          (a, b) =>
            levelRank(a.league.level) - levelRank(b.league.level) ||
            b.players - a.players ||
            a.league.name.localeCompare(b.league.name),
        );
    }
    const leader = new Map<string, (typeof data.players)[number]>();
    const leaderPts = new Map<string, number>();
    for (const p of data.players) {
      const pts = currentSeason(p).pts ?? 0;
      if (pts > (leaderPts.get(p.leagueId) ?? -1)) {
        leader.set(p.leagueId, p);
        leaderPts.set(p.leagueId, pts);
      }
    }
    return data.leagues
      .map((league) => ({
        league,
        top: leader.get(league.id),
        teams: leagueTeams(league.id).length,
        players: leaguePlayerCount(league.id),
      }))
      .sort(
        (a, b) =>
          levelRank(a.league.level) - levelRank(b.league.level) ||
          b.players - a.players ||
          a.league.name.localeCompare(b.league.name),
      );
  }, [slice]);

  const [level, setLevel] = useState<string>("all");

  // levels present in the data, in the same order the grid uses
  const levels = useMemo(() => {
    const counts = new Map<string, number>();
    for (const c of cards) counts.set(c.league.level, (counts.get(c.league.level) ?? 0) + 1);
    return [...counts.entries()].sort((a, b) => levelRank(a[0]) - levelRank(b[0]));
  }, [cards]);

  const shown = level === "all" ? cards : cards.filter((c) => c.league.level === level);

  return (
    <div className="page page-wide">
      <div className="page-head">
        <div>
          <div className="eyebrow">Competitions</div>
          <h1>Leagues</h1>
          <p className="muted">
            {level === "all"
              ? `${data.leagues.length} competitions · field and box · ${(slice?.totalPlayers ?? data.players.length).toLocaleString()} players`
              : `${shown.length} of ${data.leagues.length} competitions · ${level}`}
          </p>
        </div>
      </div>

      <div className="filterbar">
        <div className="pos-pills" role="group" aria-label="Filter by level">
          <button
            className={`pill ${level === "all" ? "is-on" : ""}`}
            aria-pressed={level === "all"}
            onClick={() => setLevel("all")}
          >
            All<span className="pill-count">{cards.length}</span>
          </button>
          {levels.map(([lvl, n]) => (
            <button
              key={lvl}
              className={`pill ${level === lvl ? "is-on" : ""}`}
              aria-pressed={level === lvl}
              onClick={() => setLevel(lvl)}
            >
              {lvl}<span className="pill-count">{n}</span>
            </button>
          ))}
        </div>
      </div>

      <div className="league-grid wide">
        {shown.map(({ league: l, top, teams, players }) => (
          <Link key={l.id} to={`/league/${l.id}`} className="league-card">
            <div className="league-card-top">
              <span className={`league-pill t${l.tier}`}>{l.short}</span>
              <span className="league-type">
                {l.type === "box" ? "Box" : "Field"} · {l.country}
              </span>
            </div>
            <div className="league-level">{l.level}</div>
            <h3>{l.name}</h3>
            <p className="muted">
              {teams} teams · {players.toLocaleString()} players
            </p>
            {top ? (
              <div className="league-top">
                <PlayerAvatar player={top} size={28} />
                <span>{top.name}</span>
                <span className="num muted">{currentSeason(top).pts} PTS</span>
              </div>
            ) : null}
          </Link>
        ))}
      </div>
    </div>
  );
}

const STATS = [
  { value: "pts", label: "Points" },
  { value: "g", label: "Goals" },
  { value: "a", label: "Assists" },
  { value: "gb", label: "Ground balls" },
  { value: "ct", label: "Caused TOs" },
  { value: "svp", label: "Save %" },
] as const;

function RatingsCard({ league }: { league: League }) {
  const rows = ratedTeams(league.id);
  if (!rows.length) return null;

  // consensus: average of the ranks this team holds across every poll, plus its Elo rank.
  // The spread is shown because the algorithms disagree more than most readers expect.
  const pollRanks = new Map<string, number[]>();
  for (const poll of league.polls ?? []) {
    for (const row of poll.rows) {
      if (!row.teamId) continue;
      pollRanks.set(row.teamId, [...(pollRanks.get(row.teamId) ?? []), row.rank]);
    }
  }
  const consensus = (teamId: string, eloRank: number) => {
    const ranks = [...(pollRanks.get(teamId) ?? []), eloRank];
    if (ranks.length < 2) return null;
    const mean = ranks.reduce((a, b) => a + b, 0) / ranks.length;
    const spread = Math.max(...ranks) - Math.min(...ranks);
    return { mean, spread, sources: ranks.length };
  };
  return (
    <Card padded={false} className="standings-card">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">Ratings</h3>
          <p className="muted small">
            Elo built from this season&apos;s final scores · SOS is the average opponent rating
          </p>
        </div>
      </div>
      <BlockList
        rows={rows.map((r) => {
          const c = consensus(r.teamId, r.rank);
          return {
            key: r.teamId,
            rank: r.rank,
            primary: (
              <Link to={`/team/${r.team?.slug}`} className="team-link">
                <TeamLogo team={r.team} size={20} />
                {r.team?.shortName}
              </Link>
            ),
            cells: [
              { label: <Term k="elo" />, value: r.elo, strong: true },
              { label: <Term k="sos" />, value: r.sos },
              {
                label: <Term k="consensus" />,
                value: c ? `${c.mean.toFixed(1)} ±${c.spread}` : "—",
              },
              { label: <Term k="wl" />, value: r.team?.record ? `${r.team.record.w}–${r.team.record.l}` : "—" },
            ],
          };
        })}
      />
      <div className="table-scroll hide-sm">
        <table className="data-table">
          <thead>
            <tr>
              <th className="c">#</th>
              <th>Team</th>
              <th className="r"><Term k="elo" /></th>
              <th className="r"><Term k="sos" /></th>
              <th className="r"><Term k="consensus" /></th>
              <th className="r"><Term k="wl" /></th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.teamId} data-k={r.teamId}>
                <td className="c num muted">{r.rank}</td>
                <td>
                  <Link to={`/team/${r.team?.slug}`} className="team-link">
                    <TeamLogo team={r.team} size={20} />
                    {r.team?.shortName}
                  </Link>
                </td>
                <td className="r num strong">{r.elo}</td>
                <td className="r num">{r.sos}</td>
                <td className="r num">
                  {(() => {
                    const c = consensus(r.teamId, r.rank);
                    if (!c) return <span className="muted">—</span>;
                    return (
                      <span title={`${c.sources} rankings`}>
                        {c.mean.toFixed(1)}
                        <span className="muted small"> ±{c.spread}</span>
                      </span>
                    );
                  })()}
                </td>
                <td className="r num">
                  {r.team?.record ? `${r.team.record.w}–${r.team.record.l}` : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="table-note">
        Every team starts at 1500, so ratings describe this season only — they are not a
        cross-era ranking. Consensus averages a team&apos;s Elo rank with its rank in each poll;
        the ± figure is how far apart those sources sit.
      </div>
    </Card>
  );
}

/** Rank movement against the previous snapshot in rankings-history.json. */
function Move({ prev, rank }: { prev?: number | null; rank: number }) {
  if (prev == null) return <span className="move" title="First snapshot for this team">•</span>;
  const delta = prev - rank; // positive means climbed
  if (delta === 0) return <span className="move" title={`Held at #${prev}`}>–</span>;
  return (
    <span
      className={`move ${delta > 0 ? "up" : "down"}`}
      title={`${delta > 0 ? "Up" : "Down"} ${Math.abs(delta)} since the previous snapshot`}
    >
      {delta > 0 ? "▲" : "▼"}
      {Math.abs(delta)}
    </span>
  );
}

function ConferenceCard({ league }: { league: League }) {
  const byConf = new Map<string, Team[]>();
  for (const t of leagueTeams(league.id)) {
    if (!t.conference) continue;
    byConf.set(t.conference, [...(byConf.get(t.conference) ?? []), t]);
  }
  if (byConf.size < 2) return null;

  const confs = [...byConf.entries()]
    .map(([name, teams]) => ({
      name,
      teams: teams.sort((a, b) => (b.elo ?? 0) - (a.elo ?? 0)),
    }))
    .sort((a, b) => b.teams.length - a.teams.length || a.name.localeCompare(b.name));

  return (
    <Card padded={false} className="standings-card">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">By conference</h3>
          <p className="muted small">
            {confs.length} conferences · ordered by Elo inside each · overall records
          </p>
        </div>
      </div>
      <div className="conf-grid">
        {confs.map((c) => (
          <div key={c.name} className="conf-block">
            <div className="conf-head">
              <span className="strong">{c.name}</span>
              <span className="muted small">{c.teams.length}</span>
            </div>
            <table className="data-table">
              <tbody>
                {c.teams.map((t) => (
                  <tr key={t.id}>
                    <td>
                      <Link to={`/team/${t.slug}`} className="team-link">
                        <TeamLogo team={t} size={16} />
                        <span className="t-name">{t.shortName}</span>
                      </Link>
                    </td>
                    <td className="r num">{t.record ? `${t.record.w}–${t.record.l}` : "—"}</td>
                    <td className="r num muted">{t.elo ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ))}
      </div>
    </Card>
  );
}

function PollCard({ league }: { league: League }) {
  const polls = league.polls ?? [];
  const [key, setKey] = useState(polls[0]?.key ?? "");
  if (!polls.length) return null;
  const current = polls.find((p) => p.key === key) ?? polls[0];
  const hasRecord = current.rows.some((r) => r.record);

  return (
    <Card padded={false} className="standings-card">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">Rankings</h3>
          <p className="muted small">
            {current.source}
            {current.stale ? " · update unavailable, showing previous poll" : ""}
            {current.fetched ? ` · retrieved ${current.fetched}` : ""}
          </p>
        </div>
        <Segmented
          size="sm"
          ariaLabel="Poll"
          value={current.key}
          onChange={setKey}
          options={polls.map((p) => ({ value: p.key, label: POLL_LABELS[p.key] ?? p.key }))}
        />
      </div>
      <BlockList
        rows={current.rows.map((r) => {
          const team = r.teamId ? teamById.get(r.teamId) : undefined;
          return {
            key: `${r.rank}-${r.name}`,
            rank: (
              <>
                {r.rank}
                {" "}
                <Move prev={r.prev} rank={r.rank} />
              </>
            ),
            primary: team ? (
              <Link to={`/team/${team.slug}`} className="team-link">
                <TeamLogo team={team} size={20} />
                {team.shortName}
              </Link>
            ) : (
              <span className="muted">{r.name}</span>
            ),
            cells: [
              {
                label: <Term k={hasRecord ? "record" : "pts"} />,
                value: hasRecord ? r.record ?? "—" : r.extra ?? "—",
              },
            ],
          };
        })}
      />
      <div className="table-scroll hide-sm">
        <table className="data-table">
          <thead>
            <tr>
              <th className="c">#</th>
              <th aria-label="Movement" />
              <th>Team</th>
              <th className="r">{hasRecord ? <Term k="record" /> : <Term k="pts" />}</th>
            </tr>
          </thead>
          <tbody>
            {current.rows.map((r) => {
              const team = r.teamId ? teamById.get(r.teamId) : undefined;
              return (
                <tr key={`${r.rank}-${r.name}`}>
                  <td className="c num muted">{r.rank}</td>
                  <td className="c">
                    <Move prev={r.prev} rank={r.rank} />
                  </td>
                  <td>
                    {team ? (
                      <Link to={`/team/${team.slug}`} className="team-link">
                        <TeamLogo team={team} size={20} />
                        {team.shortName}
                      </Link>
                    ) : (
                      <span className="muted">{r.name}</span>
                    )}
                  </td>
                  <td className="r num muted">{hasRecord ? r.record : r.extra}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="table-note">
        Programs we do not carry rosters for are listed without a link. The coaches poll is the
        season&apos;s final ballot; Inside Lacrosse is not included because the site blocks automated
        reads.
      </div>
    </Card>
  );
}

function StandingsCard({ league }: { league: League }) {
  const rows = (league.standings ?? []).slice();
  if (!rows.length) return null;
  rows.sort((a, b) => a.rank - b.rank);

  const groups = [...new Set(rows.map((r) => r.group || ""))].sort();
  const multi = groups.length > 1;
  const hasConf = rows.some((r) => typeof r.confW === "number");
  const hasTies = rows.some((r) => r.t > 0);
  const cols = 6 + (hasConf ? 1 : 0) + (hasTies ? 1 : 0);

  const body = (list: typeof rows) =>
    list.map((r) => {
      const team = teamById.get(r.teamId);
      return (
        <tr key={r.teamId}>
          <td className="c num muted">{multi ? r.groupRank ?? r.rank : r.rank}</td>
          <td>
            <Link to={`/team/${team?.slug}`} className="team-link">
              <TeamLogo team={team} size={20} />
              {team?.shortName ?? r.teamId}
            </Link>
          </td>
          <td className="r num strong">{r.w}</td>
          <td className="r num">{r.l}</td>
          {hasTies ? <td className="r num">{r.t}</td> : null}
          <td className="r num">{r.pct ? r.pct.toFixed(3).replace(/^0/, "") : "—"}</td>
          <td className="r num">{r.gf}</td>
          <td className="r num">{r.ga}</td>
          {hasConf ? (
            <td className="r num">{typeof r.confW === "number" ? `${r.confW}–${r.confL ?? 0}` : "—"}</td>
          ) : null}
        </tr>
      );
    });

  return (
    <Card padded={false} className="standings-card">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">Standings</h3>
          <p className="muted small">
            {data.meta.season || SEASON_RANGE[1]} · {rows.length} teams · sorted by win percentage
            <Provenance feed="the conference's published standings" />
          </p>
        </div>
      </div>
      <BlockList
        motionKey="standings"
        rows={rows.map((r) => {
          const team = teamById.get(r.teamId);
          return {
            key: r.teamId,
            group: multi ? r.group || "" : undefined,
            rank: multi ? r.groupRank ?? r.rank : r.rank,
            primary: (
              <Link to={`/team/${team?.slug}`} className="team-link">
                <TeamLogo team={team} size={20} />
                {team?.shortName ?? r.teamId}
              </Link>
            ),
            cells: [
              { label: <Term k="w" />, value: r.w, strong: true },
              { label: <Term k="l" />, value: r.l },
              ...(hasTies ? [{ label: <Term k="t" />, value: r.t }] : []),
              { label: <Term k="pct" />, value: r.pct ? r.pct.toFixed(3).replace(/^0/, "") : "—" },
              { label: <Term k="gf" />, value: r.gf },
              { label: <Term k="ga" />, value: r.ga },
              ...(hasConf
                ? [{ label: <Term k="conf" />, value: typeof r.confW === "number" ? `${r.confW}–${r.confL ?? 0}` : "—" }]
                : []),
            ],
          };
        })}
      />
      <div className="table-scroll hide-sm">
        <table className="data-table">
          <thead>
            <tr>
              <th className="c">#</th>
              <th>Team</th>
              <th className="r"><Term k="w" /></th>
              <th className="r"><Term k="l" /></th>
              {hasTies ? <th className="r"><Term k="t" /></th> : null}
              <th className="r"><Term k="pct" /></th>
              <th className="r"><Term k="gf" /></th>
              <th className="r"><Term k="ga" /></th>
              {hasConf ? <th className="r"><Term k="conf" /></th> : null}
            </tr>
          </thead>
          <tbody>
            {multi
              ? groups.flatMap((g) => [
                  <tr key={`g-${g}`}>
                    <td colSpan={cols} className="muted strong" style={{ paddingTop: 14 }}>
                      {g}
                    </td>
                  </tr>,
                  ...body(rows.filter((r) => (r.group || "") === g)),
                ])
              : body(rows)}
          </tbody>
        </table>
      </div>
      {league.id === "ncaa-d1" ? (
        <div className="table-note">
          Records are tallied from game results (ESPN scoreboard), not an official standings feed —
          a game missing upstream means a record one short.
        </div>
      ) : null}
    </Card>
  );
}

type LeagueSlice = Extract<PageSlice, { route: "/league" }>;

export function LeaguePage() {
  const route = useRoute();
  const id = route.path.split("/")[2] ?? "";
  const league = leagueById.get(id);
  // a database-backed load carries this competition's players, clubs and origin counts
  const slice = pageSlice("/league") as LeagueSlice | null;
  const poolOf = (): { p: Player; s: any }[] => {
    if (slice) {
      return boardRows.map((r) => ({
        p: {
          id: r.slug, slug: r.slug, name: r.name,
          firstName: r.name.split(" ")[0] ?? "",
          lastName: r.name.split(" ").slice(1).join(" "),
          position: r.position, positionName: r.positionName,
          teamId: r.teamId, photo: r.photo ?? undefined, seasons: [],
        } as unknown as Player,
        s: {
          season: r.season, gp: r.gp, g: r.g, a: r.a, pts: r.pts, sh: r.sh, gb: r.gb, ct: r.ct,
          foW: r.foW, foA: r.foA, sv: r.sv, ga: r.ga, w: r.w, l: r.l,
          svp: r.sv + r.ga > 0 ? r.sv / (r.sv + r.ga) : 0,
        },
      }));
    }
    return data.players
      .filter((p) => p.leagueId === id)
      .map((p) => ({ p, s: currentSeason(p) }));
  };
  const teamFor = (tid: string) => (slice ? teamById.get(tid) : teamById.get(tid));
  const [stat, setStat] = useState<(typeof STATS)[number]["value"]>("pts");
  const [pos, setPos] = useState<string>("all");
  const [sortKey, setSortKey] = useState<"val" | "gp" | "g" | "a" | "pts" | "ppg">("val");
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");

  /* sorting or switching the ranked stat re-orders the same teams in place */
  const board = useRef<HTMLTableSectionElement>(null);
  const motionKey = `${stat}|${sortKey}|${sortDir}`;
  useFlipRows(board, [motionKey], { max: 30 });

  // the position menu is the league's own vocabulary: field leagues hold A/M/D/FO/LSM,
  // box leagues hold Forward / Transition / Defense / Runner. A code carried over from
  // the previous league page falls back to "all" instead of emptying the table.
  const posOptions = useMemo<string[]>(() => {
    if (slice) return positionOrder.filter((c) => slice.positions[c] > 0);
    const seen = new Set<string>();
    for (const r of poolOf()) if (r.p.position) seen.add(r.p.position);
    return positionOrder.filter((c) => seen.has(c));
  }, [league?.id, slice]);
  const activePos = pos === "all" || posOptions.includes(pos) ? pos : "all";

  // The initial board travels with the league. Subsequent filters fetch only the 40 rows.
  const defaultBoard = stat === "pts" && activePos === "all" && sortKey === "val" && sortDir === "desc";
  const request = slice && !defaultBoard ? new URLSearchParams({
    path: "/league-board", id, stat, pos: activePos, sort: sortKey, dir: sortDir,
  }).toString() : "";
  const [result, setResult] = useState<{ key: string; rows: LeagueSlice["rows"] } | null>(null);
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  React.useEffect(() => {
    setFailed(false);
    if (!request) return;
    const ctl = new AbortController();
    fetch(`${import.meta.env.BASE_URL}data/page?${request}`, { signal: ctl.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error("League standings unavailable");
        const rows: LeagueSlice["rows"] = await res.json();
        if (!ctl.signal.aborted) setResult({ key: request, rows });
      })
      .catch(() => { if (!ctl.signal.aborted) setFailed(true); });
    return () => ctl.abort();
  }, [request, retry]);
  const pending = !!request && result?.key !== request;
  const boardRows = request ? (pending ? [] : result?.rows ?? []) : slice?.rows ?? [];

  if (!league) {
    return (
      <div className="page">
        <Empty title="League not found" />
        <div style={{ textAlign: "center" }}><Link className="btn btn-primary" to="/leagues">All leagues</Link></div>
      </div>
    );
  }

  const pool = poolOf().filter((r) => (activePos === "all" ? true : r.p.position === activePos));
  const playerCount = slice
    ? activePos === "all" ? slice.players : slice.positions[activePos] ?? 0
    : pool.length;
  const rows = pool
    .map(({ p, s }) => {
      const val =
        stat === "svp"
          ? s.sv + s.ga > 0
            ? s.sv / (s.sv + s.ga)
            : s.svp || 0
          : (s[stat] as number) || 0;
      return { p, s, val };
    })
    .filter((r) => r.s.gp >= 3 && (stat === "svp" ? r.s.sv > 15 || (r.s.svp || 0) > 0 : true))
    .sort((a, b) => {
      const pick = (r: (typeof a)) => {
        switch (sortKey) {
          case "gp": return r.s.gp;
          case "g": return r.s.g;
          case "a": return r.s.a;
          case "pts": return r.s.pts ?? 0;
          case "ppg": return r.s.gp ? (r.s.pts ?? 0) / r.s.gp : 0;
          default: return r.val;
        }
      };
      return sortDir === "desc" ? pick(b) - pick(a) : pick(a) - pick(b);
    })
    .slice(0, 40);

  const th = (k: typeof sortKey, label: React.ReactNode, cls = "") => (
    <th
      className={`r sortable ${cls} ${sortKey === k ? "is-sorted" : ""}`}
      aria-sort={sortKey === k ? (sortDir === "desc" ? "descending" : "ascending") : "none"}
      tabIndex={0}
      onClick={() => sortBy(k)}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          sortBy(k);
        }
      }}
    >
      {label}
      <span className="sort-caret" aria-hidden="true">
        {sortKey === k ? (sortDir === "desc" ? "↓" : "↑") : ""}
      </span>
    </th>
  );

  const sortBy = (k: typeof sortKey) => {
    if (k === sortKey) setSortDir((d) => (d === "desc" ? "asc" : "desc"));
    else {
      setSortKey(k);
      setSortDir("desc");
    }
  };

  const teams = slice ? (slice.teams as unknown as typeof leagueTeams extends never ? never : any[]) : leagueTeams(league.id);
  const origins = slice ? slice.origins : leagueOrigins(league.id);
  const totalGoals = slice
    ? slice.careerGoals
    : data.players.filter((p) => p.leagueId === league.id).reduce((n, p) => n + careerTotals(p).g, 0);

  return (
    <div className="profile">
      <div className="profile-hero">
        <div className="profile-hero-inner profile-banner">
          <div className="crumbs">
            <Link to="/leagues">Leagues</Link>
            <span>/</span>
            <span aria-current="page">{league.short}</span>
          </div>
          <div className="league-hero-head">
            <div>
              <div className="profile-tags">
                <span className={`league-pill t${league.tier}`}>{league.short}</span>
                <span className="tag">{league.type === "box" ? "Box lacrosse" : "Field lacrosse"}</span>
                <span className="tag">{league.country}</span>
              </div>
              <h1 data-cms="league.name" data-cms-id={league.id}>{league.name}</h1>
              <p className="muted"><span data-cms="league.level" data-cms-id={league.id}>{league.level}</span></p>
            </div>
          </div>
        </div>
        <div className="profile-hero-inner">
          <div className="profile-stats">
            <Stat label="Players" value={playerCount.toLocaleString()} tone="accent" />
            <Stat label="Teams" value={teams.length} />
            <Stat label="Career goals" value={totalGoals.toLocaleString()} />
            <Stat
              label="Seasons"
              value={Array.from(new Set(SEASON_RANGE.filter(Boolean))).join("–") || data.meta.season || "—"}
            />
          </div>
        </div>
      </div>

      <div className="page">
        <StandingsCard league={league} />
        <ConferenceCard league={league} />
        <RatingsCard league={league} />
        <PollCard league={league} />
        <div className="leader-grid">
          <Card padded={false} className="leader-table">
            <div className="card-toolbar">
              <div>
                <h3 className="card-title">Leaderboard</h3>
                <p className="muted small">{data.meta.season || SEASON_RANGE[1]} regular season</p>
              </div>
              <div className="head-controls">
                <select value={activePos} onChange={(e) => setPos(e.target.value)} aria-label="Position">
                  <option value="all">All positions</option>
                  {posOptions.map((p) => (
                    <option key={p} value={p}>{positionLabel[p] ?? p}</option>
                  ))}
                </select>
              </div>
            </div>
            <div className="stat-tabs">
              <Segmented size="sm" ariaLabel="Stat" options={STATS.map((s) => ({ value: s.value, label: s.label }))} value={stat} onChange={setStat} />
            </div>
            <BlockList
              motionKey={`${stat}|${sortKey}|${sortDir}`}
              rows={rows.map((r, i) => {
                const team = teamById.get(r.p.teamId);
                const sortable = (k: typeof sortKey, label: React.ReactNode, value: React.ReactNode, strong?: boolean) => ({
                  label,
                  value,
                  strong,
                  onSort: () => sortBy(k),
                  sorted: sortKey === k ? sortDir : undefined,
                });
                return {
                  key: r.p.id,
                  rank: i + 1,
                  primary: (
                    <Link to={`/player/${r.p.slug}`} className="cell-player">
                      <PlayerAvatar player={r.p} size={28} />
                      <span className="cell-name">{r.p.name}</span>
                    </Link>
                  ),
                  meta: (
                    <Link to={`/team/${team?.slug}`} className="team-link">
                      <TeamLogo team={team} size={16} />
                      {team?.shortName}
                    </Link>
                  ),
                  cells: [
                    sortable("gp", <Term k="gp" />, r.s.gp),
                    sortable("g", <Term k="g" />, r.s.g),
                    sortable("a", <Term k="a" />, r.s.a),
                    sortable("pts", <Term k="pts" />, r.s.pts ?? 0),
                    sortable("ppg", <Term k="ppg" />, (r.s.gp ? (r.s.pts ?? 0) / r.s.gp : 0).toFixed(2)),
                    ...(stat === "gb" || stat === "ct" || stat === "svp"
                      ? [
                          sortable(
                            "val",
                            stat === "svp" ? <Term k="svp" /> : stat === "gb" ? <Term k="gb" /> : <Term k="ct" />,
                            stat === "svp" ? r.val.toFixed(3).replace(/^0/, "") : r.val,
                            true,
                          ),
                        ]
                      : []),
                  ],
                };
              })}
            />
            <div className="table-scroll hide-sm">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="c">#</th>
                  <th>Player</th>
                  <th className="col-team">Team</th>
                  <th className="c col-pos"><Term k="pos" /></th>
                  {th("gp", <Term k="gp" />)}
                  {th("g", <Term k="g" />)}
                  {th("a", <Term k="a" />)}
                  {th("pts", <Term k="pts" />)}
                  {th("ppg", <Term k="ppg" />, "col-ppg")}
                  {stat === "gb" || stat === "ct" || stat === "svp" ? (
                    <th
                      className={`r sortable ${sortKey === "val" ? "is-sorted" : ""}`}
                      aria-sort={sortKey === "val" ? (sortDir === "desc" ? "descending" : "ascending") : "none"}
                      tabIndex={0}
                      onClick={() => sortBy("val")}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" || e.key === " ") {
                          e.preventDefault();
                          sortBy("val");
                        }
                      }}
                    >
                      {stat === "svp" ? <Term k="svp" /> : stat === "gb" ? <Term k="gb" /> : <Term k="ct" />}
                      <span className="sort-caret" aria-hidden="true">
                        {sortKey === "val" ? (sortDir === "desc" ? "↓" : "↑") : ""}
                      </span>
                    </th>
                  ) : null}
                </tr>
              </thead>
              <tbody ref={board}>
                {rows.map((r, i) => {
                  const team = teamById.get(r.p.teamId);
                  return (
                    <tr key={r.p.id} data-k={r.p.id}>
                      <td className="c num muted">{i + 1}</td>
                      <td>
                        <Link to={`/player/${r.p.slug}`} className="cell-player">
                          <PlayerAvatar player={r.p} size={28} />
                          <span className="cell-name">{r.p.name}</span>
                        </Link>
                      </td>
                      <td className="col-team">
                        <Link to={`/team/${team?.slug}`} className="team-link">
                          <TeamLogo team={team} size={20} />
                          {team?.shortName}
                        </Link>
                      </td>
                      <td className="c col-pos"><PositionBadge pos={r.p.position} /></td>
                      <td className="r num">{r.s.gp}</td>
                      <td className="r num">{r.s.g}</td>
                      <td className="r num">{r.s.a}</td>
                      <td className="r num">{r.s.pts ?? 0}</td>
                      <td className="r num col-ppg">{(r.s.gp ? (r.s.pts ?? 0) / r.s.gp : 0).toFixed(2)}</td>
                      {stat === "gb" || stat === "ct" || stat === "svp" ? (
                        <td className="r num strong">
                          {stat === "svp" ? r.val.toFixed(3).replace(/^0/, "") : r.val}
                        </td>
                      ) : null}
                    </tr>
                  );
                })}
              </tbody>
            </table>
            </div>
            {pending ? (
              <div className="table-note" role="status">
                {failed ? <>Couldn’t load standings. <button onClick={() => setRetry((n) => n + 1)}>Retry</button></> : "Loading standings…"}
              </div>
            ) : rows.length === 0 ? <div className="table-note">No qualifying players for this filter.</div> : null}
          </Card>

          <div className="stack">
            <Card>
              <div className="eyebrow">Teams</div>
              <div className="rail-teams">
                {teams.map((t) => (
                  <Link key={t.id} to={`/team/${t.slug}`} className="rail-team">
                    <span className="team-dot lg" style={{ background: t.colors[0] }} />
                    <span>
                      <span>{t.shortName}</span>
                      <span className="muted small">{t.conference}</span>
                    </span>
                  </Link>
                ))}
              </div>
            </Card>
            <Card>
              <div className="eyebrow">Where they come from</div>
              <div className="origin-block">
                <h5>High schools</h5>
                <ul className="origin-list">
                  {origins.schools.length ? (
                    origins.schools.map((o) => (
                      <li key={o.label}>
                        <span>{o.label}</span>
                        <span className="num muted">{o.count}</span>
                      </li>
                    ))
                  ) : (
                    <li className="muted">Not published for this league</li>
                  )}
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
            <Card>
              <div className="eyebrow">Goalie leaders · save %</div>
              {poolOf()
                .map((r) => r.p)
                .filter((p) => p.position === "G")
                .sort((a, b) => {
                  const sv = (x: typeof a) => {
                    const s = currentSeason(x);
                    return s.sv + s.ga ? s.sv / (s.sv + s.ga) : s.svp || 0;
                  };
                  return sv(b) - sv(a);
                })
                .slice(0, 5)
                .map((p) => {
                  const s = currentSeason(p);
                  return (
                    <Link key={p.id} to={`/player/${p.slug}`} className="leader-mini">
                      <PlayerAvatar player={p} size={32} />
                      <span className="leader-id">
                        <span className="leader-name">{p.name}</span>
                        <span className="leader-meta">{teamOf(p)?.shortName}</span>
                      </span>
                      <span className="num strong">
                        {s.sv + s.ga ? (s.sv / (s.sv + s.ga)).toFixed(3).replace(/^0/, "") : "—"}
                      </span>
                    </Link>
                  );
                })}
              {data.players.filter((p) => p.leagueId === league.id && p.position === "G").length === 0 ? (
                <p className="muted small">No goalies indexed for this competition.</p>
              ) : null}
            </Card>
          </div>
        </div>
      </div>
    </div>
  );
}
