import React, { useMemo, useRef, useState } from "react";
import { Link, navigate } from "../lib/app";
import {
  data, featuredPlayers, leaderboard, leagueById, leaguePlayerCount, leaguesWithPlayers,
  notablePlayers, peakSeason, PLAYER_COUNT, SEASON_COUNT, SEASON_RANGE, TEAM_COUNT, teamById,
} from "../lib/data";
import { PlayerAvatar, Term } from "../components/ui";
import { site } from "../lib/site";
import "./home.css";

const STATS = { pts: "Points", g: "Goals", a: "Assists", gb: "Ground balls" } as const;
type Stat = keyof typeof STATS;

function Arrow({ back = false }: { back?: boolean }) {
  return (
    <svg width="18" height="18" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path d="M2 10h15m-6-6 6 6-6 6" stroke="currentColor" strokeWidth="2"
        transform={back ? "rotate(180 10 10)" : undefined} />
    </svg>
  );
}

function PlayerSearch() {
  const [q, setQ] = useState("");
  return (
    <section className="home-cover">
      <div className="home-width">
        <img className="home-print" src="/lacrosse-print.webp" width="1536" height="1024" alt="" />
        <div className="home-search">
          <div className="home-kicker" data-cms="site.heroEyebrow" data-cms-id="site">{site.heroEyebrow}</div>
          <h1 data-cms="site.heroTail" data-cms-id="site">{site.heroTail}</h1>
          <form role="search" onSubmit={(event) => {
            event.preventDefault();
            navigate(q.trim() ? `/players?q=${encodeURIComponent(q.trim())}` : "/players");
          }}>
            <svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden="true">
              <circle cx="8" cy="8" r="6" /><path d="m12.5 12.5 5 5" />
            </svg>
            <input type="search" value={q} onChange={(e) => setQ(e.target.value)}
              placeholder="Name, team or school" aria-label="Search players by name, team or high school" />
            <button type="submit" className="btn btn-primary">Search <Arrow /></button>
          </form>
          <nav aria-label="Player shortcuts">
            <Link to="/players">All players</Link>
            <Link to="/compare">Compare players</Link>
            <Link to="/scores">Scores</Link>
          </nav>
        </div>
      </div>
    </section>
  );
}

function StatLeaders() {
  const leagues = useMemo(leaguesWithPlayers, []);
  const [league, setLeague] = useState(leagues[0]?.id ?? "ncaa-d1");
  const [stat, setStat] = useState<Stat>("pts");
  const rows = useMemo(() => leaderboard(league, stat, 6), [league, stat]);
  return (
    <section className="home-board">
      <div className="home-heading">
        <h2>Stat leaders</h2>
        <select aria-label="Competition" value={league} onChange={(e) => setLeague(e.target.value)}>
          {leagues.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
        </select>
      </div>
      <div className="home-tabs" role="group" aria-label="Stat">
        {Object.entries(STATS).map(([key, label]) => (
          <button key={key} aria-pressed={key === stat} onClick={() => setStat(key as Stat)}>{label}</button>
        ))}
      </div>
      <p className="home-note">Each player’s latest recorded season · Minimum 5 games</p>
      <table>
        <caption className="sr-only">{leagueById.get(league)?.name} · {STATS[stat]} leaders</caption>
        <thead>
          <tr>
            <th scope="col" aria-label="Rank">#</th>
            <th scope="col">Player</th>
            <th scope="col" className="home-team">Team</th>
            <th scope="col"><Term k="gp" /></th>
            <th scope="col" aria-sort="descending"><Term k={stat} /></th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ player, value, season }, i) => {
            const team = teamById.get(player.teamId);
            return (
              <tr key={player.id}>
                <td>{i + 1}</td>
                <th scope="row">
                  <Link to={`/player/${player.slug}`}>
                    <PlayerAvatar player={player} size={32} radius={4} />
                    <span>{player.name}<small>{team?.shortName}</small></span>
                  </Link>
                </th>
                <td className="home-team">{team && <Link to={`/team/${team.slug}`}>{team.shortName}</Link>}</td>
                <td>{season.gp}</td>
                <td>{value}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {!rows.length && <p className="home-note" role="status">No qualifying records for this competition.</p>}
      <div className="home-links">
        <Link to={`/leaders?league=${league}&stat=${stat}`}>Leaders by season <Arrow /></Link>
        <Link to={`/league/${league}`}>Explore {leagueById.get(league)?.short} <Arrow /></Link>
      </div>
    </section>
  );
}

function Spotlight() {
  const players = useMemo(() => notablePlayers(6), []);
  const [index, setIndex] = useState(0);
  const touch = useRef<number | null>(null);
  const player = players[index];
  if (!player) return null;
  const best = peakSeason(player, player.leagueId);
  const team = teamById.get(best?.teamId ?? player.teamId);
  const seasons = player.seasons.filter((s) => s.leagueId === player.leagueId);
  const move = (by: number) => setIndex((i) => (i + by + players.length) % players.length);
  return (
    <section className="home-spot" aria-label="Player spotlight"
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft") move(-1);
        if (e.key === "ArrowRight") move(1);
      }}
      onTouchStart={(e) => { touch.current = e.touches[0].clientX; }}
      onTouchEnd={(e) => {
        if (touch.current === null) return;
        const dx = e.changedTouches[0].clientX - touch.current;
        if (Math.abs(dx) > 60) move(dx < 0 ? 1 : -1);
        touch.current = null;
      }}>
      <div className="home-heading">
        <h2>Player spotlight</h2>
        {players.length > 1 && <div className="spot-pager">
          <button onClick={() => move(-1)} aria-label="Previous featured player"><Arrow back /></button>
          <button onClick={() => move(1)} aria-label="Next featured player"><Arrow /></button>
        </div>}
      </div>
      <div className="spot-body" aria-live="polite">
        <div className="spot-id">
          <PlayerAvatar key={player.id} player={player} size={88} radius={4} />
          <div>
            <span className="home-label">{leagueById.get(player.leagueId)?.short} · {player.positionName}</span>
            <h3><Link to={`/player/${player.slug}`}>{player.name}</Link></h3>
            {team && <Link to={`/team/${team.slug}`}>{team.shortName}</Link>}
          </div>
        </div>
        {best && <>
          <p className="home-label">Best scoring season · {best.season}</p>
          <dl className="spot-line">
            {(["gp","g","a","pts"] as const).map((k) => (
              <div key={k}><dt><Term k={k} /></dt><dd>{best[k] ?? "—"}</dd></div>
            ))}
          </dl>
          <p className="home-label">Points by season</p>
          <ol className="spot-seasons">
            {seasons.map((s, i) => (
              <li key={i}>
                {s.season}
                <span><i style={{ width: `${100 * (s.pts ?? 0) / Math.max(1, best.pts ?? 0)}%` }} /></span>
                <b>{s.pts ?? "—"}</b>
              </li>
            ))}
          </ol>
        </>}
        <Link className="home-more" to={`/player/${player.slug}`}>View full profile <Arrow /></Link>
      </div>
    </section>
  );
}

export default function Home() {
  const featured = featuredPlayers();
  return (
    <div className="scorebook home">
      <PlayerSearch />
      <div className="home-totals">
        <div className="home-width">
          {[[PLAYER_COUNT, "Players"], [TEAM_COUNT, "Teams"], [SEASON_COUNT, "Player-seasons"],
            [data.leagues.length, "Competitions"]].map(([value, label]) => (
            <div key={label}><b>{value.toLocaleString()}</b> {label}</div>
          ))}
        </div>
      </div>
      <div className="home-width home-content">
        <div className="home-front">
          <StatLeaders />
          <Spotlight />
        </div>
        {featured.length > 0 && <section>
          <div className="home-heading">
            <h2>Players to know</h2>
            <Link className="home-more" to="/players">All players <Arrow /></Link>
          </div>
          <div className="home-profiles">
            {featured.map((p) => (
              <Link key={p.slug} to={`/player/${p.slug}`}>
                <PlayerAvatar player={p} size={48} radius={4} />
                <span>{p.name}<small>{teamById.get(p.teamId)?.shortName} · {p.positionName}</small></span>
              </Link>
            ))}
          </div>
        </section>}
        <section>
          <div className="home-heading"><h2>Competitions</h2><span>{SEASON_RANGE.join("–")}</span></div>
          <p className="home-note" data-cms="site.heroLede" data-cms-id="site">{site.heroLede}</p>
          <div className="home-leagues">
            {data.leagues.map((l) => (
              <Link to={`/league/${l.id}`} key={l.id}>
                <span>{l.name}<small>{l.type === "box" ? "Box" : "Field"} · {data.teams.filter((t) => t.leagueId === l.id).length} teams · {leaguePlayerCount(l.id).toLocaleString()} players</small></span>
                <Arrow />
              </Link>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
