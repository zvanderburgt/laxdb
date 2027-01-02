import React, { useEffect, useState } from "react";
import { loadScores } from "../lib/schedule";
import { Link } from "../lib/app";
import { data, teamById, teamByName, playerByName, SEASON_RANGE } from "../lib/data";
import { careerWindow, d1Club, recordClimbers } from "../lib/climbers";
import { pageSlice, type PageSlice } from "../lib/page";
import type { Player } from "../lib/types";
import { BlockList, Card, Empty, Segmented, TermFor, TeamLogo } from "../components/ui";

const METRICS = [
  { value: "points", label: "Points" },
  { value: "goals", label: "Goals" },
  { value: "assists", label: "Assists" },
  { value: "points-pg", label: "Pts/G" },
  { value: "goals-pg", label: "G/G" },
  { value: "assists-pg", label: "A/G" },
];

function RecordBook() {
  const records = data.history?.records;
  const [scope, setScope] = useState<"career" | "season">("career");
  const [metric, setMetric] = useState("points");
  // the boards run 17–60 rows; the card used to print the first twelve and hide the rest
  const [showAll, setShowAll] = useState(false);
  useEffect(() => setShowAll(false), [scope, metric]);
  if (!records || !records.sections.length) return null;

  const section =
    records.sections.find((s) => s.key === `${scope}-${metric}`) ??
    records.sections.find((s) => s.scope === scope);
  if (!section) return null;

  const skip = ["Player", "Team", "Years", "Year", "Games"];
  const statCols = section.columns.filter((c) => !skip.includes(c));
  const ABBREV: Record<string, string> = {
    Goals: "G", Assists: "A", Points: "PTS", PPG: "PTS/G", GPG: "G/GP", APG: "A/G",
    "All-time Wins": "W", "All-time Losses": "L", "Winning Percent": "PCT",
    "National Titles": "TITLES", "Total Games": "GP", "Total Seasons": "SEASONS",
    "Initial Season": "FIRST",
  };
  const head = (c: string) => ABBREV[c] ?? c;
  const visible = showAll ? section.rows : section.rows.slice(0, 12);

  return (
    <Card padded={false} className="standings-card">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">Record book</h3>
          <p className="muted small">NCAA Division I · {section.label.toLowerCase()}</p>
        </div>
        <Segmented
          size="sm"
          ariaLabel="Scope"
          value={scope}
          onChange={(v) => setScope(v as "career" | "season")}
          options={[
            { value: "career", label: "Career" },
            { value: "season", label: "Single season" },
          ]}
        />
      </div>
      <div className="record-metrics">
        <Segmented
          size="sm"
          ariaLabel="Metric"
          value={METRICS.some((m) => m.value === metric) ? metric : "points"}
          onChange={setMetric}
          options={METRICS}
        />
      </div>
      {/* scope and metric replace the whole book, so it settles in rather than
          cutting between two tables of different heights */}
      <div className="panel-in" key={`${scope}|${metric}`}>
      <BlockList
        rows={visible.map((r, i) => {
          const nameText = r.Player ?? r.University ?? "";
          const teamText = r.Team ?? r["Initial Season"] ?? "";
          const player = r.Player ? playerByName(r.Player) : undefined;
          const club = r.Team ? teamByName(r.Team) : undefined;
          return {
            key: `${nameText}-${i}`,
            rank: i + 1,
            primary: player ? (
              <Link to={`/player/${player.slug}`} className="cell-link">
                {nameText}
              </Link>
            ) : (
              <span className="strong">{nameText}</span>
            ),
            meta: club ? (
              <Link to={`/team/${club.slug}`} className="cell-link">
                {club.shortName}
              </Link>
            ) : (
              teamText
            ),
            cells: [
              { label: scope === "season" ? "Year" : "Years", value: r.Year ?? r.Years ?? "—" },
              ...statCols.map((c) => ({ label: <TermFor text={head(c)} />, value: r[c], strong: true })),
            ],
          };
        })}
      />
      <div className="table-scroll hide-sm">
        <table className="data-table record-table">
          <thead>
            <tr>
              <th className="c">#</th>
              <th>{section.scope === "program" ? "University" : "Player"}</th>
              <th>{section.scope === "program" ? "First" : "Team"}</th>
              <th className="r">{scope === "season" ? "Year" : "Years"}</th>
              {statCols.map((c) => (
                <th key={c} className="r">
                  <TermFor text={head(c)} />
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {visible.map((r, i) => {
              const nameText = r.Player ?? r.University ?? "";
              const teamText = r.Team ?? r["Initial Season"] ?? "";
              const player = r.Player ? playerByName(r.Player) : undefined;
              const club = r.Team ? teamByName(r.Team) : undefined;
              return (
              <tr key={`${nameText}-${i}`}>
                <td className="c num muted">{i + 1}</td>
                <td className="strong">
                  {player ? (
                    <Link to={`/player/${player.slug}`} className="cell-link">
                      {nameText}
                    </Link>
                  ) : (
                    nameText
                  )}
                </td>
                <td className="muted">
                  {club ? (
                    <Link to={`/team/${club.slug}`} className="cell-link">
                      {club.shortName}
                    </Link>
                  ) : (
                    teamText
                  )}
                </td>
                <td className="r num muted">{r.Year ?? r.Years ?? "—"}</td>
                {statCols.map((c) => (
                  <td key={c} className="r num">
                    {r[c]}
                  </td>
                ))}
              </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      </div>
      {section.rows.length > 12 ? (
        <div className="table-note">
          <button className="link-btn" onClick={() => setShowAll((v) => !v)}>
            {showAll ? "Show top 12" : `Show all ${section.rows.length} rows`}
          </button>
        </div>
      ) : null}
      <div className="table-note">
        These lists reach back to the 1970s. Anyone we hold a profile for is linked; the rest
        predate the seasons we index. Source: NCAA record book via Wikipedia.
      </div>
    </Card>
  );
}

const STAT_LABEL: Record<string, string> = {
  points: "Career points",
  goals: "Career goals",
  assists: "Career assists",
};

/**
 * The record book is all-time; this is the live edge of it. Everything is computed from the
 * seasons we hold, so the card states the window instead of implying a full career.
 */
function Climbers() {
  const slice = pageSlice("/history") as Extract<PageSlice, { route: "/history" }> | null;
  const climbs = React.useMemo(() => {
    if (!slice) return recordClimbers(6);
    // the endpoint already did this arithmetic over the whole table
    return slice.climbers.map((c) => ({
      player: { id: c.slug, slug: c.slug, name: c.name, position: c.position,
        positionName: c.positionName, photo: c.photo ?? undefined, seasons: [] } as unknown as Player,
      stat: (c.stat === "pts" ? "points" : c.stat === "g" ? "goals" : "assists") as "points" | "goals" | "assists",
      career: c.career, cutoff: c.cutoff, leader: c.leader, leaderName: c.leaderName,
      bestSeason: c.bestSeason, seasons: c.seasons, seasonsNeeded: c.seasonsNeeded,
      club: teamById.get(c.teamId)?.shortName ?? "",
    }));
  }, [slice]);
  // the seasons we hold, quoted in the footnote: the slice carries the span, the wire derives it
  const window = React.useMemo(
    () =>
      slice && Number(SEASON_RANGE[0])
        ? { first: Number(SEASON_RANGE[0]), last: Number(SEASON_RANGE[1]) }
        : careerWindow(),
    [slice],
  );
  if (!climbs.length) return null;

  const clubOf = (c: (typeof climbs)[number]) =>
    (c as { club?: string }).club ?? d1Club(c.player);

  const cells = (c: (typeof climbs)[number]) => [
    { label: "Board", value: STAT_LABEL[c.stat] },
    { label: "Career", value: c.career.toLocaleString(), strong: true },
    { label: "Board cut-off", value: c.cutoff.toLocaleString() },
    {
      label: "To pass",
      value: `${c.seasonsNeeded} ${c.seasonsNeeded === 1 ? "season" : "seasons"} at ${c.bestSeason}/yr`,
      strong: true,
    },
  ];

  return (
    <Card padded={false} className="standings-card panel-in">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">Climbing the record book</h3>
          <p className="muted small">
            Active D1 players within reach of the lowest total printed on an NCAA career board
          </p>
        </div>
      </div>
      <BlockList
        rows={climbs.map((c) => ({
          key: `${c.player.id}-${c.stat}`,
          primary: (
            <Link to={`/player/${c.player.slug}`} className="cell-link">
              {c.player.name}
            </Link>
          ),
          meta: clubOf(c),
          cells: cells(c),
        }))}
      />
      <div className="table-scroll hide-sm">
        <table className="data-table">
          <thead>
            <tr>
              <th>Player</th>
              <th>Club</th>
              <th>Board</th>
              <th className="r">Career</th>
              <th className="r">Cut-off</th>
              <th className="r">To pass</th>
            </tr>
          </thead>
          <tbody>
            {climbs.map((c) => (
              <tr key={`${c.player.id}-${c.stat}`}>
                <td>
                  <Link to={`/player/${c.player.slug}`} className="cell-link">
                    {c.player.name}
                  </Link>
                </td>
                <td className="muted small">{clubOf(c)}</td>
                <td className="muted small">{STAT_LABEL[c.stat]}</td>
                <td className="r num strong">{c.career.toLocaleString()}</td>
                <td className="r num muted">{c.cutoff.toLocaleString()}</td>
                <td className="r num">
                  {c.seasonsNeeded} {c.seasonsNeeded === 1 ? "season" : "seasons"}
                  <span className="muted small"> at {c.bestSeason}/yr</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <div className="table-note">
        Counts only the seasons we hold ({window.first}–{window.last}) and only players whose first college season
        falls inside that window. “At his best season” repeats his best year; it is not a forecast.
      </div>
    </Card>
  );
}

function AllAmericans() {
  const blocks = data.history?.allAmericans ?? [];
  const [year, setYear] = useState(blocks[0] ? String(blocks[0].year) : "");
  const [teamKey, setTeamKey] = useState("1st");
  const [q, setQ] = useState("");
  const [pos, setPos] = useState("all");
  if (!blocks.length) return null;

  const block = blocks.find((b) => String(b.year) === year) ?? blocks[0];
  const group = block.teams.find((t) => t.team.startsWith(teamKey)) ?? block.teams[0];

  const everyRow = block.teams.flatMap((t) => t.players.map((p) => ({ ...p, tier: t.team })));
  const positions = [...new Set(everyRow.map((p) => p.position).filter(Boolean))].sort();
  const searching = Boolean(q.trim()) || pos !== "all";
  const list = searching
    ? everyRow.filter((p) => {
        const needle = q.trim().toLowerCase();
        const hit = !needle || `${p.name} ${p.school}`.toLowerCase().includes(needle);
        return hit && (pos === "all" || p.position === pos);
      })
    : group.players.map((p) => ({ ...p, tier: group.team }));

  return (
    <Card padded={false} className="standings-card">
      <div className="card-toolbar">
        <div>
          <h3 className="card-title">All-Americans</h3>
          <p className="muted small">
            USILA {block.division} · {block.teams.reduce((n, t) => n + t.players.length, 0)}{" "}
            players
          </p>
        </div>
        {blocks.length > 1 ? (
          <Segmented
            size="sm"
            ariaLabel="Season"
            value={year}
            onChange={setYear}
            options={blocks.map((b) => ({ value: String(b.year), label: String(b.year) }))}
          />
        ) : null}
      </div>
      <div className="aa-filters">
        <input
          className="input"
          placeholder="Filter by name or school"
          value={q}
          onChange={(e) => setQ(e.target.value)}
        />
        <select className="input" value={pos} onChange={(e) => setPos(e.target.value)}>
          <option value="all">All positions</option>
          {positions.map((x) => (
            <option key={x} value={x}>
              {x}
            </option>
          ))}
        </select>
        {searching ? (
          <span className="muted small">
            {list.length} of {everyRow.length} across every team
          </span>
        ) : null}
      </div>
      <div className="record-metrics aa-teams">
        <span className="aa-label">Team</span>
        <Segmented
          size="sm"
          ariaLabel="Team"
          value={group.team}
          onChange={setTeamKey}
          options={block.teams.map((t) => ({
            value: t.team,
            label: `${t.team} (${t.players.length})`,
          }))}
        />
      </div>
      <ul className="aa-list">
        {list.map((p) => {
          const team = (p.teamId ? teamById.get(p.teamId) : undefined) ?? teamByName(p.school);
          const profile = playerByName(p.name);
          return (
            <li key={`${p.name}-${p.school}`}>
              <span className="aa-name">
                {profile ? (
                  <Link to={`/player/${profile.slug}`} className="cell-link">
                    {p.name}
                  </Link>
                ) : (
                  p.name
                )}
              </span>
              <span className="aa-school">
                {team ? (
                  <Link to={`/team/${team.slug}`} className="team-link">
                    <TeamLogo team={team} size={16} />
                    {team.shortName}
                  </Link>
                ) : (
                  <span className="muted">{p.school}</span>
                )}
              </span>
              <span className="aa-class muted small">
                {p.position} · {p.class}
                {searching ? ` · ${p.tier}` : ""}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}

export default function History() {
  const history = data.history;
  if (!history || (!history.champions.length && !history.tewaaraton.length)) {
    return (
      <div className="page">
        <div className="page-head">
          <div>
            <div className="eyebrow">Records</div>
            <h1>History</h1>
          </div>
        </div>
        {history?.allAmericans?.length ? (
          <AllAmericans />
        ) : (
          <Empty title="History is unavailable" body="Check back for champions and individual awards." />
        )}
        <RecordBook />
        <Climbers />
      </div>
    );
  }

  const champions = history.champions.slice(0, 40);

  // the final is the last single-game day of the season — a multi-game day is a round,
  // not a final, and anything else would be a guess
  const [finals, setFinals] = useState<Record<string, { winner: string; won: number; lost: number; loser: string }>>({});
  useEffect(() => {
    let alive = true;
    loadScores()
      .then((payload: { d1?: { date: string; home: string; away: string; hs: number; as: number }[] }) => {
        if (!alive || !payload.d1) return;
        const byDate = new Map<string, { date: string; home: string; away: string; hs: number; as: number }>();
        const multi = new Set<string>();
        for (const g of payload.d1) {
          if (byDate.has(g.date)) multi.add(g.date);
          else byDate.set(g.date, g);
        }
        const out: Record<string, { winner: string; won: number; lost: number; loser: string }> = {};
        for (const [date, g] of [...byDate.entries()].sort((a, b) => a[0].localeCompare(b[0]))) {
          if (multi.has(date)) continue; // more than one game that day: not a final
          const year = date.slice(0, 4);
          out[year] =
            g.hs > g.as
              ? { winner: g.home, won: g.hs, lost: g.as, loser: g.away }
              : { winner: g.away, won: g.as, lost: g.hs, loser: g.home };
        }
        setFinals(out);
      })
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, []);

  const programs = [...history.programs].sort((a, b) => b.titles - a.titles).slice(0, 12);

  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="eyebrow">Records</div>
          <h1>History</h1>
          <p className="muted">
            {history.champions.length} seasons of national champions · {history.programs.length}{" "}
            programs · {history.tewaaraton.length} Tewaaraton winners
          </p>
        </div>
      </div>

      <div className="leader-grid">
        <Card padded={false} className="leader-table">
          <div className="card-toolbar">
            <div>
              <h3 className="card-title">National champions</h3>
              <p className="muted small">
                Most recent {champions.length} seasons · 1990 title vacated · 2020 season cancelled
              </p>
            </div>
          </div>
          <div className="table-scroll history-scroll">
            <table className="data-table">
              <thead>
                <tr>
                  <th className="c">Year</th>
                  <th>Champion</th>
                  <th className="r">Final</th>
                </tr>
              </thead>
              <tbody>
                {champions.map((c) => {
                  const team = (c.teamId ? teamById.get(c.teamId) : undefined) ?? teamByName(c.team);
                  return (
                    <tr key={`${c.year}-${c.team}`}>
                      <td className="c num strong">{c.year}</td>
                      <td>
                        {team ? (
                          <Link to={`/team/${team.slug}`} className="team-link">
                            <TeamLogo team={team} size={20} />
                            {team.shortName}
                          </Link>
                        ) : (
                          <span className="muted">{c.team}</span>
                        )}
                      </td>
                      <td className="r num muted">
                        {(() => {
                          const f = finals[String(c.year)];
                          if (!f) return "—";
                          const first = c.team.toLowerCase().split(" ")[0];
                          const isWinner = f.winner.toLowerCase().includes(first);
                          return isWinner ? `${f.won}–${f.lost}` : "—";
                        })()}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="table-note">
            Counts include pre-NCAA national titles, which is why the totals run higher than NCAA
            championships alone. Every program we hold is linked to its page.
          </div>
        </Card>

        <div className="stack">
          <Card>
            <div className="eyebrow">
              Titles by program · top {programs.length} of {history.programs.length}
            </div>
            <ul className="origin-list title-list">
              {programs.map((p) => {
                const team = (p.teamId ? teamById.get(p.teamId) : undefined) ?? teamByName(p.team);
                return (
                  <li key={p.team}>
                    <span>
                      {team ? (
                        <Link to={`/team/${team.slug}`} className="cell-link">
                          {team.shortName}
                        </Link>
                      ) : (
                        p.team
                      )}
                    </span>
                    <span className="num muted">{p.titles}</span>
                  </li>
                );
              })}
            </ul>
          </Card>

          <Card>
            <div className="eyebrow">
              Tewaaraton winners · {Math.min(10, history.tewaaraton.length)} of{" "}
              {history.tewaaraton.length}
            </div>
            <ul className="origin-list title-list">
              {history.tewaaraton.slice(0, 10).map((w) => (
                <li key={w.year}>
                  <span>
                    <b className="num">{w.year}</b>{" "}
                    {(() => {
                      const who = playerByName(w.player);
                      return who ? (
                        <Link to={`/player/${who.slug}`} className="cell-link">
                          {w.player}
                        </Link>
                      ) : (
                        w.player
                      );
                    })()}
                  </span>
                  <span className="muted small">
                    {(() => {
                      const t = teamByName(w.school);
                      return t ? (
                        <Link to={`/team/${t.slug}`} className="cell-link">
                          {t.shortName}
                        </Link>
                      ) : (
                        w.school
                      );
                    })()}
                  </span>
                </li>
              ))}
            </ul>
          </Card>
        </div>
      </div>

      <div className="leader-grid history-second">
        <RecordBook />
        <Climbers />
        <div className="stack">
          <AllAmericans />
        </div>
      </div>
    </div>
  );
}
