/**
 * /data/page?path=/leagues — a route's data, answered from Postgres.
 *
 * The shape of step 2 and 3 for the routes that are still on the dataset file. One endpoint with a
 * `path` switch rather than one function per page: they all answer the same question ("what does this
 * route need to draw?"), and the client already knows its own path.
 *
 * What each branch must preserve is the *numbers the page prints*. `/leagues` shows, per competition,
 * a team count, a player count and the leading scorer by his current-season points — all three are
 * aggregates over 26k players and 53k season rows, which is precisely why the browser was keeping the
 * whole file.
 */
import { rows, count, CACHE_HEADERS, databaseError } from "../lib/supabase";

export const config = { path: "/data/page" };

type LeagueRow = {
  id: string; name: string; short: string; level: string; type: string;
  country: string; tier: number;
};

type ListRow = {
  slug: string; id: string; name: string; position: string; positionName: string;
  teamId: string; leagueId: string; photo: string | null; pts: number | null;
};

/** The fields a league card (and the nav) reads — standings stay on the league's own page. */
const LEAGUE_COLUMNS = "id,name,short,level,type,country,tier";

/** Resolve dataset-wide counts and season span from the meta snapshot when present, else query. */
async function resolveSpan(meta: any): Promise<[string, string]> {
  if (Array.isArray(meta?.span) && meta.span.length === 2) {
    return [String(meta.span[0]), String(meta.span[1])];
  }
  const span = await rows<{ lo: number; hi: number }>("season_span?select=*");
  return span[0] ? [String(span[0].lo), String(span[0].hi)] : ["", ""];
}

async function resolvePlayerCount(meta: any): Promise<number> {
  return typeof meta?.playerCount === "number" ? meta.playerCount : count("players");
}

async function resolveSeasonCount(meta: any): Promise<number> {
  return typeof meta?.seasonCount === "number" ? meta.seasonCount : count("seasons");
}

async function leaguesPage() {
  const [leagues, teamCounts, leagueTotals, topScorers] = await Promise.all([
    rows<LeagueRow>(`leagues?select=${LEAGUE_COLUMNS}&order=name`),
    rows<{ leagueId: string }>("teams?select=leagueId"),
    rows<{ leagueId: string; players: number }>("league_totals?select=leagueId,players"),
    rows<ListRow>(
      "league_top_scorer?select=slug,id,name,position,positionName,teamId,leagueId,photo,pts",
    ),
  ]);

  const teams = new Map<string, number>();
  for (const t of teamCounts) teams.set(t.leagueId, (teams.get(t.leagueId) ?? 0) + 1);

  const players = new Map<string, number>();
  let totalPlayers = 0;
  for (const r of leagueTotals) {
    players.set(r.leagueId, r.players);
    totalPlayers += r.players;
  }

  // first sighting wins: the list arrives ordered by points, so this is the leader per league
  const top = new Map<string, ListRow>();
  for (const row of topScorers) if (!top.has(row.leagueId)) top.set(row.leagueId, row);

  return {
    route: "/leagues",
    totalPlayers,
    leagues,
    cards: leagues.map((league) => ({
      league,
      teams: teams.get(league.id) ?? 0,
      players: players.get(league.id) ?? 0,
      top: top.get(league.id) ?? null,
    })),
  };
}

type TeamRow = {
  id: string; slug: string; name: string; shortName: string; conference: string | null;
  leagueId: string; logo: string | null; city: string | null;
};

async function teamsPage() {
  const [teams, leagues, totals] = await Promise.all([
    rows<TeamRow>(
      "teams?select=id,slug,name,shortName,conference,leagueId,logo,city&order=name",
    ),
    rows<LeagueRow>(`leagues?select=${LEAGUE_COLUMNS}&order=name`),
    rows<{ teamId: string; players: number; pts: number }>("team_totals?select=*"),
  ]);

  const byTeam = new Map(totals.map((t) => [t.teamId, t]));
  return {
    route: "/teams",
    leagues,
    teams: teams.map((t) => ({
      ...t,
      players: byTeam.get(t.id)?.players ?? 0,
      pts: byTeam.get(t.id)?.pts ?? 0,
    })),
  };
}

/**
 * The scores page fetches its own scorecard snapshot and links each game to a club, so all it needs
 * from here is the club directory — no players, no season rows. Without this branch it had no data
 * source at all and the nav's Scores link opened an error.
 */
async function scoresPage() {
  const [teams, metaSnap] = await Promise.all([
    rows<TeamRow>("teams?select=id,slug,name,shortName,conference,leagueId,logo,city&order=name"),
    rows<{ body: any }>("snapshots?key=eq.meta&select=body&limit=1"),
  ]);
  const meta = metaSnap[0]?.body ?? null;
  const [playerCount, span] = await Promise.all([resolvePlayerCount(meta), resolveSpan(meta)]);
  return {
    route: "/scores",
    generated: meta?.generated ?? "",
    meta,
    playerCount,
    span,
    leagues: [],
    teams,
  };
}

/**
 * The coaches directory is a projection of the staff rows already inside each team record: no player
 * data at all, which is why it needs its own branch rather than the full dataset.
 */
async function coachesPage() {
  const [teams, leagues] = await Promise.all([
    rows<TeamRow & { staff: unknown[] | null }>(
      "teams?select=id,slug,name,shortName,conference,leagueId,logo,staff&order=name",
    ),
    rows<LeagueRow>("leagues?select=id,name,short&order=name"),
  ]);
  return { route: "/coaches", leagues, teams };
}

/**
 * The leaders page ranks inside one competition, so this branch takes the league and the scope rather
 * than shipping all 53k season rows: a league-season is a few hundred KB, and the edge caches each
 * combination.
 *
 * The page can also rank a player's *career within that league* (`career_by_league`) and by a
 * league-relative index, which needs the competition's own points per game.
 */
async function leadersPage(params: URLSearchParams) {
  const scope = params.get("scope") === "career" ? "career" : "season";
  // the page's default is the first league the dataset lists, so the order has to travel with it
  let league = params.get("league") ?? "";
  const [leagues, teams, stamp, seen] = await Promise.all([
    rows<LeagueRow>("leagues?select=id,name,short,level,type,country,tier&order=ord"),
    rows<{ id: string; shortName: string; name: string }>("teams?select=id,shortName,name"),
    rows<{ body: { generated?: string } }>("snapshots?key=eq.meta&select=body&limit=1"),
    league ? Promise.resolve([]) : rows<{ leagueId: string }>("league_seasons?select=leagueId"),
  ]);
  if (!league) {
    // every league with seasons, not one row: the find below walks the leagues in dataset order and
    // takes the first that has any. `limit=1` only worked while the pager ignored it.
    league = leagues.find((l) => seen.some((s) => s.leagueId === l.id))?.id ?? leagues[0]?.id ?? "";
  }
  const seasons = await rows<{ season: number }>(
    `league_seasons?leagueId=eq.${encodeURIComponent(league)}&select=season`,
  );
  const seasonList = seasons.map((s) => String(s.season)).sort().reverse();
  const season = params.get("season") ?? seasonList[0] ?? "";

  const needAdj = scope === "season" && (league === "ncaa-d1" || league === "pll");
  // one row per entry, identity included; a split season has two rows, and the page's `.find()`
  // means the first one in the player's own order
  const [raw, adj] = await Promise.all([
    scope === "career"
      ? rows<any>(
          // both filters matter: the man must *be* in this league now, and the seasons summed must be
          // this league's (his junior career does not belong on his college board)
          `leader_career?playerLeague=eq.${encodeURIComponent(league)}` +
            `&leagueId=eq.${encodeURIComponent(league)}&select=*&order=pts.desc`,
        )
      : rows<any>(
          // the board filters on the player's *current* league, which is what the page does — a man
          // whose newest row is a summer box league still appears on his college board
          `leader_season?playerLeague=eq.${encodeURIComponent(league)}&season=eq.${Number(season)}` +
            `&select=*&order=ord`,
        ),
    needAdj
      ? rows<{ playerSlug: string; adjusted: number }>(
          `player_adj?season=eq.${encodeURIComponent(season)}&select=playerSlug,adjusted`,
        )
      : Promise.resolve([]),
  ]);

  const teamName = new Map(teams.map((t) => [t.id, t.shortName || t.name]));

  const firstPerPlayer = new Map<string, any>();
  for (const r of raw) if (!firstPerPlayer.has(r.slug)) firstPerPlayer.set(r.slug, r);

  const out = [...firstPerPlayer.values()]
    .sort((a, b) => (b.pts ?? 0) - (a.pts ?? 0))
    .map((r) => ({
      slug: r.slug, name: r.name, position: r.position, positionName: r.positionName,
      teamId: r.teamId, photo: r.photo, team: teamName.get(r.teamId) ?? "",
      gp: r.gp ?? 0, g: r.g ?? 0, a: r.a ?? 0, pts: r.pts ?? 0, sh: r.sh ?? 0, gb: r.gb ?? 0,
      ct: r.ct ?? 0, foW: r.foW ?? 0, foA: r.foA ?? 0, sv: r.sv ?? 0, ga: r.ga ?? 0,
      w: r.w ?? 0, l: r.l ?? 0,
    }));

  // the Opp-adj board needs the weighting, which the loader resolved to one number per player-season;
  // only the two competitions with a game log can carry it
  if (needAdj) {
    const byPlayer = new Map(adj.map((a) => [a.playerSlug, a.adjusted]));
    for (const r of out) (r as any).adj = byPlayer.get(r.slug) ?? null;
  }

  const gp = out.reduce((n, r) => n + r.gp, 0);
  const pts = out.reduce((n, r) => n + r.pts, 0);

  return {
    route: "/leaders",
    generated: stamp[0]?.body?.generated ?? "",
    league,
    scope,
    season,
    seasons: seasonList,
    leagues,
    leaguePpg: gp ? pts / gp : 0,
    rows: out,
  };
}

/**
 * A competition's page: its record, its clubs, and one row per player carrying the season the page
 * calls current. The origin lists are two group-bys, not 3,000 birthplaces.
 */
const LEAGUE_PLAYER_COLUMNS =
  "slug,name,position,positionName,teamId,photo,season,gp,g,a,pts,sh,gb,ct,foW,foA,sv,ga,w,l";

async function leaguePage(params: URLSearchParams) {
  const id = params.get("id") ?? "";
  if (!id) return { route: "/league", error: "id required" };
  const enc = encodeURIComponent(id);

  const [leagues, teams, totals, originRows, metaSnap, rowsOut] = await Promise.all([
    rows<any>(`leagues?id=eq.${enc}&select=*`),
    rows<any>(
      `teams?leagueId=eq.${enc}&select=id,slug,name,shortName,logo,colors,record,conference&order=name`,
    ),
    rows<{ players: number; careerGoals: number }>(`league_totals?leagueId=eq.${enc}&select=*`),
    rows<{ kind: string; label: string; n: number }>(
      `league_origins?leagueId=eq.${enc}&select=kind,label,n&order=n.desc&limit=400`,
    ),
    rows<{ body: any }>("snapshots?key=eq.meta&select=body&limit=1"),
    rows<any>(
      `league_player_current?playerLeague=eq.${enc}&select=${LEAGUE_PLAYER_COLUMNS}&order=pts.desc`,
    ),
  ]);
  const league = leagues[0];
  if (!league) return { route: "/league", error: "not found" };
  const span = await resolveSpan(metaSnap[0]?.body ?? null);

  const top = (kind: string) =>
    originRows
      .filter((o) => o.kind === kind && o.label)
      .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
      .slice(0, 6)
      .map((o) => ({ label: o.label, count: o.n }));

  return {
    route: "/league",
    league,
    teams,
    players: totals[0]?.players ?? rowsOut.length,
    careerGoals: totals[0]?.careerGoals ?? 0,
    span,
    origins: { schools: top("school"), towns: top("town") },
    rows: rowsOut.map((r) => ({
      slug: r.slug, name: r.name, position: r.position, positionName: r.positionName,
      teamId: r.teamId, photo: r.photo, season: String(r.season),
      gp: r.gp ?? 0, g: r.g ?? 0, a: r.a ?? 0, pts: r.pts ?? 0, sh: r.sh ?? 0, gb: r.gb ?? 0,
      ct: r.ct ?? 0, foW: r.foW ?? 0, foA: r.foA ?? 0, sv: r.sv ?? 0, ga: r.ga ?? 0,
      w: r.w ?? 0, l: r.l ?? 0,
    })),
  };
}

/**
 * The importer's auxiliary files — the scorecard, the record books, rankings, the franchise shells —
 * as one endpoint. Six pages used to fetch scores.json themselves; now they ask here.
 */
const SNAPSHOT_KEYS = new Set(["scores", "history-results", "rankings", "rankings-history", "franchises", "meta", "history"]);

async function snapshotPage(params: URLSearchParams) {
  const key = params.get("key") ?? "";
  if (!SNAPSHOT_KEYS.has(key)) return { error: "unknown snapshot" };
  const hit = await rows<{ body: unknown }>(
    `snapshots?key=eq.${encodeURIComponent(key)}&select=body&limit=1`,
  );
  return hit[0]?.body ?? null;
}

/**
 * A club page: the record, the roster, one row per season with its leading scorer, where the players
 * come from, and the season series rebuilt from the game log — all of which used to be assembled by
 * scanning 26,234 players in the browser.
 */
async function teamPage(params: URLSearchParams) {
  const slug = params.get("slug") ?? "";
  if (!slug) return { route: "/team", error: "slug required" };

  const found = await rows<any>(`teams?slug=eq.${encodeURIComponent(slug)}&select=*&limit=1`);
  const team = found[0];
  if (!team) return { route: "/team", error: "not found" };

  const lineageIds = [
    team.id,
    ...((team.franchise?.names ?? []).map((n: any) => n.teamId).filter(Boolean) as string[]),
  ];

  const [
    leagueRows,
    seasonRows,
    leaders,
    roster,
    origins,
    fixtures,
    totals,
    metaSnap,
    historySnap,
    lineage,
    allTeamsLite,
  ] = await Promise.all([
    team.leagueId
      ? rows<any>(`leagues?id=eq.${encodeURIComponent(team.leagueId)}&select=*`)
      : Promise.resolve([]),
    rows<any>(`team_seasons?teamId=eq.${encodeURIComponent(team.id)}&select=*`),
    rows<any>(`team_season_leader?teamId=eq.${encodeURIComponent(team.id)}&select=*`),
    rows<any>(`team_roster?teamId=eq.${encodeURIComponent(team.id)}&select=*&order=pts.desc,ord`),
    rows<{ kind: string; label: string; n: number }>(
      `team_origins?teamId=eq.${encodeURIComponent(team.id)}&select=kind,label,n&order=n.desc&limit=300`,
    ),
    rows<any>(
      `team_game_rows?teamId=eq.${encodeURIComponent(team.id)}&select=playerSlug,season,date,opponent,result&order=date`,
    ),
    rows<any>(`team_current_totals?teamId=eq.${encodeURIComponent(team.id)}&select=*`),
    rows<{ body: any }>("snapshots?key=eq.meta&select=body&limit=1"),
    rows<{ body: any }>("snapshots?key=eq.history&select=body&limit=1"),
    rows<any>(
      `seasons?teamId=in.(${lineageIds.map(encodeURIComponent).join(",")})` +
        `&select=playerSlug,season,teamId,pts`,
    ),
    rows<any>("teams?select=slug,name,shortName,id"),
  ]);
  const league = leagueRows[0] ?? null;
  const meta = metaSnap[0]?.body ?? null;
  const [playerCount, span] = await Promise.all([resolvePlayerCount(meta), resolveSpan(meta)]);

  const played = team.record ? (team.record.w ?? 0) + (team.record.l ?? 0) + (team.record.t ?? 0) : 0;
  const t = totals[0] ?? {};
  const gp = t.gp || played;
  // a published standings row is the better source for per-game figures, exactly as the page does
  const standing = (league?.standings ?? []).find((r: any) => r.teamId === team.id);
  const standingGames = standing ? (standing.w ?? 0) + (standing.l ?? 0) + (standing.t ?? 0) : 0;
  const gpg = standingGames ? standing.gf / standingGames : gp ? (t.g ?? 0) / gp : 0;
  const gapg = standingGames ? standing.ga / standingGames : 0;

  /* lineage: one club under several names — totals across all of them, and which years each name
   * actually played, which is finer than the wiki range */
  const franchise = {
    players: new Set(lineage.map((r) => r.playerSlug)).size,
    seasons: lineage.length,
    points: lineage.reduce((n, r) => n + (r.pts ?? 0), 0),
  };
  const playedUnder: Record<string, { first: number; last: number }> = {};
  for (const r of lineage) {
    const y = Number(r.season);
    if (!y) continue;
    const cur = playedUnder[r.teamId];
    playedUnder[r.teamId] = { first: cur ? Math.min(cur.first, y) : y, last: cur ? Math.max(cur.last, y) : y };
  }

  /* returning production: the share of the previous season's points still on the roster */
  const own = lineage.filter((r) => r.teamId === team.id);
  const ownSeasons = [...new Set(own.map((r) => String(r.season)))].sort();
  let returning: any = null;
  if (ownSeasons.length >= 2) {
    const from = ownSeasons[ownSeasons.length - 2];
    const to = ownSeasons[ownSeasons.length - 1];
    const later = new Set(own.filter((r) => String(r.season) === to).map((r) => r.playerSlug));
    let total = 0;
    let back = 0;
    let kept = 0;
    const lost: any[] = [];
    const seen = new Set<string>();
    for (const r of own) {
      if (String(r.season) !== from || seen.has(r.playerSlug)) continue;
      seen.add(r.playerSlug);
      const pts = r.pts ?? 0;
      total += pts;
      if (later.has(r.playerSlug)) {
        back += pts;
        kept += 1;
      } else if (pts > 0) {
        const who = roster.find((x) => x.slug === r.playerSlug);
        lost.push({ name: who?.name ?? r.playerSlug, slug: r.playerSlug, pts });
      }
    }
    returning = {
      from,
      to,
      totalPoints: total,
      returningPoints: back,
      share: total ? back / total : 0,
      kept,
      lost: lost.sort((a, b) => b.pts - a.pts).slice(0, 5),
    };
  }

  const bySeason = new Map<string, any>(seasonRows.map((r) => [String(r.season), r]));
  const leaderBy = new Map<string, any>(leaders.map((l) => [String(l.season), l]));
  // `team.history` seasons are numbers and `team_seasons.season` comes back from PostgREST as one
  // too, but a mixed set silently produced two rows per season
  const seasons = [
    ...new Set(
      [...bySeason.keys(), ...(team.history ?? []).map((h: any) => h.season)].filter(Boolean).map(String),
    ),
  ]
    .sort()
    .reverse();

  /* seriesFor(): the newest season with five or more fixtures, aggregated by opponent */
  let seriesSeason = "";
  let seriesFixtures: any[] = [];
  for (const s of seasons) {
    const seen = new Map<string, any>();
    for (const f of fixtures) {
      if (f.season !== s) continue;
      seen.set(`${f.date}|${f.opponent}`, f);
    }
    if (seen.size >= 5) {
      seriesSeason = s;
      seriesFixtures = [...seen.values()].sort((a, b) => a.date.localeCompare(b.date));
      break;
    }
  }
  const series: any[] = [];
  const byOpp = new Map<string, any>();
  for (const f of seriesFixtures) {
    const row = byOpp.get(f.opponent) ?? { opponent: f.opponent, w: 0, l: 0, last: f.date, result: "" };
    if (f.result === "W") row.w += 1;
    else if (f.result === "L") row.l += 1;
    row.last = f.date;
    row.result = f.result;
    byOpp.set(f.opponent, row);
  }
  for (const row of byOpp.values()) series.push(row);
  series.sort((a, b) => b.last.localeCompare(a.last));


  const opponentNames = new Set<string>([
    ...fixtures.map((f: any) => f.opponent),
    ...series.map((r: any) => r.opponent),
  ].filter(Boolean));
  const opponents = allTeamsLite.filter((t) =>
    [...opponentNames].some((n) => {
      const key = String(n).toLowerCase().replace(/[^a-z]/g, "");
      return [t.name, t.shortName, t.slug.replace(/-/g, " ")]
        .map((v: string) => String(v ?? "").toLowerCase().replace(/[^a-z]/g, ""))
        .some((v: string) => v && (v.startsWith(key) || key.startsWith(v)));
    }),
  );

  const top = (kind: string) =>
    origins
      // a birthplace with no city still concatenates to ", MD", which is not a hometown
      .filter((o) => o.kind === kind && o.label && /[a-z]/i.test(o.label))
      .sort((a, b) => b.n - a.n || a.label.localeCompare(b.label))
      .slice(0, 6)
      .map((o) => ({ label: o.label, count: o.n }));

  return {
    route: "/team",
    team,
    league,
    roster: roster.map((r) => ({
      slug: r.slug, name: r.name, position: r.position, positionName: r.positionName,
      photo: r.photo, classYear: r.classYear, gp: r.gp, g: r.g, a: r.a, pts: r.pts,
      seasons: r.seasons, careerPts: r.careerPts, seasonPts: r.seasonPts, seasonGp: r.seasonGp,
      seasonG: r.seasonG, seasonA: r.seasonA, seasonGb: r.seasonGb, seasonCt: r.seasonCt,
    })),
    seasons: seasons.map((s) => ({
      season: String(s),
      leagueId: bySeason.get(s)?.leagueId ?? "",
      players: bySeason.get(s)?.players ?? 0,
      leader: leaderBy.get(s)
        ? { slug: leaderBy.get(s).slug, name: leaderBy.get(s).name, pts: leaderBy.get(s).pts ?? 0 }
        : null,
    })),
    series: { season: seriesSeason, rows: series },
    opponents,
    // "109 players tracked · 237 player-seasons · 1,416 career points" — career totals, not this club's
    rosterTotals: {
      players: roster.length,
      seasons: roster.reduce((n, r) => n + (r.seasons ?? 0), 0),
      points: roster.reduce((n, r) => n + (r.careerPts ?? 0), 0),
    },
    franchise,
    playedUnder,
    returning,
    origins: { schools: top("school"), towns: top("town") },
    history: historySnap[0]?.body ?? null,
    generated: meta?.generated ?? "",
    meta,
    playerCount,
    span,
    stats: {
      gp,
      gpg,
      gapg,
      shotPct: t.sh ? ((t.g ?? 0) / t.sh) * 100 : 0,
      foPct: t.foA ? ((t.foW ?? 0) / t.foA) * 100 : 0,
      savePct: (t.sv ?? 0) + (t.ga ?? 0) ? ((t.sv ?? 0) / ((t.sv ?? 0) + (t.ga ?? 0))) * 100 : 0,
    },
  };
}

/**
 * The history page is one snapshot plus name resolution: record books, All-America lists and award
 * winners print names ("CJ Kirst", "C.J. Kirst"), not ids, and the page links each one.
 */
async function historyPage() {
  const [snap, teams, metaSnap, windowRows, pool] = await Promise.all([
    rows<{ body: any }>("snapshots?key=eq.history&select=body&limit=1"),
    // a colour comes with each club: the record books tint their club chips from it
    rows<any>("teams?select=id,slug,name,shortName,colors,logo"),
    rows<{ body: any }>("snapshots?key=eq.meta&select=body&limit=1"),
    rows<{ first: number; last: number }>("climb_window?select=*"),
    rows<any>("d1_climb?select=*"),
  ]);
  const history = snap[0]?.body ?? null;
  const meta = metaSnap[0]?.body ?? null;

  // every name the page can link, resolved with the rule `playerByName()` uses
  const names = new Set<string>();
  const take = (v: unknown) => {
    if (typeof v === "string" && v.trim()) names.add(v.trim());
  };
  for (const r of history?.records?.sections ?? []) for (const row of r.rows ?? []) take(row.Player);
  for (const b of history?.allAmericans ?? []) {
    for (const team of b.teams ?? []) for (const p of team.players ?? []) take(p.name ?? p.Player);
    take(b.Player);
  }
  for (const c of history?.champions ?? []) for (const p of c.players ?? []) take(p.player ?? p.name);
  for (const t of history?.tewaaraton ?? []) take(t.player ?? t.name);

  const key = (v: string) => v.toLowerCase().replace(/[^a-z]/g, "");
  const keys = [...new Set([...names].map(key))].filter(Boolean);
  const chunks: string[][] = [];
  for (let i = 0; i < keys.length; i += 120) {
    const chunk = keys.slice(i, i + 120).map(encodeURIComponent);
    if (chunk.length) chunks.push(chunk);
  }

  const found: any[] = [];
  const WAVE = 4;
  const [playerCount, span] = await Promise.all([
    resolvePlayerCount(meta),
    resolveSpan(meta),
    (async () => {
      for (let i = 0; i < chunks.length; i += WAVE) {
        const wave = await Promise.all(
          chunks.slice(i, i + WAVE).map((chunk) =>
            rows<any>(`player_lookup?key=in.(${chunk.join(",")})&select=key,slug,name,rank`),
          ),
        );
        for (const part of wave) found.push(...part);
      }
    })(),
  ]);
  // the same tie-break as `playerByName()`: a portrait and a longer career win
  const ranked = new Map<string, any>();
  for (const r of found) {
    const cur = ranked.get(r.key);
    if (!cur || (r.rank ?? 0) > (cur.rank ?? 0)) ranked.set(r.key, r);
  }

  /* "Climbing the record book": an active D1 player within three best-seasons of the lowest figure
   * printed on the board, and only where his career starts inside the seasons we hold. */
  const numOf = (v: unknown) => Number(String(v ?? "").replace(/[^0-9]/g, "")) || 0;
  const boards = [
    { key: "career-points", stat: "pts", column: "Points" },
    { key: "career-goals", stat: "g", column: "Goals" },
    { key: "career-assists", stat: "a", column: "Assists" },
  ] as const;
  const windowRow = windowRows[0];
  const sections: any[] = history?.records?.sections ?? [];
  let climbers: any[] = [];
  if (sections.length && windowRow) {
    const candidates = new Map<string, any>();
    for (const b of boards) {
      const section = sections.find((s) => s.key === b.key);
      if (!section || (section.rows?.length ?? 0) < 2) continue;
      const values = section.rows.map((r: any) => numOf(r[b.column])).filter((n: number) => n > 0);
      if (values.length < 2) continue;
      const cutoff = Math.min(...values);
      const leader = Math.max(...values);
      const leaderName = section.rows.find((r: any) => numOf(r[b.column]) === leader)?.Player ?? "";
      for (const p of pool) {
        if ((p.seasons ?? 0) < 2 || !p.active) continue;
        if (Number(p.firstSeason) <= Number(windowRow.first)) continue;
        const career = b.stat === "pts" ? p.careerPts : b.stat === "g" ? p.careerG : p.careerA;
        const best = b.stat === "pts" ? p.bestPts : b.stat === "g" ? p.bestG : p.bestA;
        if (career < cutoff * 0.5 || career >= cutoff || !best) continue;
        const seasonsNeeded = Math.ceil((cutoff + 1 - career) / best);
        if (seasonsNeeded > 3) continue;
        const cur = candidates.get(p.slug);
        if (
          !cur ||
          seasonsNeeded < cur.seasonsNeeded ||
          (seasonsNeeded === cur.seasonsNeeded && career > cur.career)
        ) {
          candidates.set(p.slug, {
            slug: p.slug, name: p.name, position: p.position, positionName: p.positionName,
            photo: p.photo, teamId: p.lastTeam, stat: b.stat, career, cutoff, leader, leaderName,
            bestSeason: best, seasons: p.seasons, seasonsNeeded,
          });
        }
      }
    }
    climbers = [...candidates.values()]
      .sort((a, b) => a.seasonsNeeded - b.seasonsNeeded || b.career - a.career)
      .slice(0, 6);
  }

  return {
    route: "/history",
    climbers,
    history,
    teams,
    span,
    generated: meta?.generated ?? "",
    meta,
    playerCount,
    players: [...ranked.values()].map((r) => ({ key: r.key, slug: r.slug, name: r.name })),
  };
}

/** The origins page: one competition's players reduced to birthplace, school and programme. */
async function originsPage() {
  const [origins, teams, metaSnap] = await Promise.all([
    rows<any>(`d1_origins?select=teamId,state,school&order=seq`),
    // the programme each player reached, so the page can name and link it
    rows<any>(`teams?leagueId=eq.ncaa-d1&select=id,slug,name,shortName,colors,logo&order=name`),
    rows<{ body: any }>("snapshots?key=eq.meta&select=body&limit=1"),
  ]);
  const meta = metaSnap[0]?.body ?? null;
  const [playerCount, span] = await Promise.all([resolvePlayerCount(meta), resolveSpan(meta)]);
  return {
    route: "/origins",
    generated: meta?.generated ?? "",
    meta,
    playerCount,
    span,
    teams,
    origins,
  };
}

/**
 * A handful of named players, in full — the primitive the comparison, roster, head-to-head and game
 * pages need. They take arbitrary players (from a URL, or the visitor's saved roster), so they cannot
 * be one page slice; they ask for exactly the records on screen.
 */
async function playersByKey(params: URLSearchParams) {
  const slugs = (params.get("slugs") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  const ids = (params.get("ids") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!slugs.length && !ids.length) {
    return {
      route: "/player-set",
      generated: "",
      meta: null,
      playerCount: await count("players"),
      seasonCount: await count("seasons"),
      span: ["", ""],
      players: [],
      teams: [],
      leagues: [],
    };
  }

  const filter = [
    slugs.length ? `slug.in.(${slugs.map(encodeURIComponent).join(",")})` : "",
    ids.length ? `id.in.(${ids.map(encodeURIComponent).join(",")})` : "",
  ]
    .filter(Boolean)
    .join(",");
  const base = await rows<any>(`players?or=(${filter})&select=*`);
  if (!base.length) return { route: "/player-set", players: [], teams: [], leagues: [] };

  const slugList = base.map((p) => p.slug).map(encodeURIComponent).join(",");
  const seasons = await rows<any>(`seasons?playerSlug=in.(${slugList})&select=*&order=ord`);
  const bySlug = new Map<string, any[]>();
  for (const s of seasons) {
    const arr = bySlug.get(s.playerSlug) ?? [];
    arr.push(s);
    bySlug.set(s.playerSlug, arr);
  }

  const teamIds = new Set<string>();
  const leagueIds = new Set<string>();
  for (const s of seasons) {
    if (s.teamId) teamIds.add(s.teamId);
    if (s.leagueId) leagueIds.add(s.leagueId);
  }
  for (const p of base) {
    if (p.teamId) teamIds.add(p.teamId);
    if (p.leagueId) leagueIds.add(p.leagueId);
  }

  const [teams, leagues, metaSnap] = await Promise.all([
    teamIds.size
      ? rows<any>(`teams?id=in.(${[...teamIds].map(encodeURIComponent).join(",")})&select=*`)
      : Promise.resolve([]),
    leagueIds.size
      ? rows<any>(`leagues?id=in.(${[...leagueIds].map(encodeURIComponent).join(",")})&select=*&order=ord`)
      : Promise.resolve([]),
    rows<{ body: any }>("snapshots?key=eq.meta&select=body&limit=1"),
  ]);
  const meta = metaSnap[0]?.body ?? null;
  const [playerCount, span] = await Promise.all([resolvePlayerCount(meta), resolveSpan(meta)]);

  return {
    route: "/player-set",
    generated: meta?.generated ?? "",
    meta,
    playerCount,
    span,
    players: base.map((p) => ({ ...p, seasons: bySlug.get(p.slug) ?? [] })),
    teams,
    leagues,
  };
}

/** The typeahead on the comparison page: eight names, no dataset in the browser. */
async function searchPage(params: URLSearchParams) {
  const q = (params.get("q") ?? "").trim();
  if (q.length < 2) return { route: "/search", players: [] };
  const hits = await rows<any>(
    `player_list?name=ilike.*${encodeURIComponent(q)}*&select=slug,id,name,position,positionName,teamId,leagueId,photo,classYear&order=name&limit=8`,
  );
  return {
    route: "/search",
    players: hits.map((p) => ({
      slug: p.slug, id: p.id, name: p.name, position: p.position, positionName: p.positionName,
      teamId: p.teamId, leagueId: p.leagueId, photo: p.photo, classYear: p.classYear, seasons: [],
    })),
  };
}

/**
 * Two clubs in full, plus the competition's club list the pickers need — the shape /vs and /game ask
 * for, which cannot be one page slice because the clubs come from the URL.
 */
async function teamSet(params: URLSearchParams) {
  const slugs = (params.get("slugs") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!slugs.length) return { route: "/team-set", teams: [], leagues: [] };

  const [teams, d1, metaSnap] = await Promise.all([
    rows<any>(`teams?slug=in.(${slugs.map(encodeURIComponent).join(",")})&select=*`),
    rows<any>(`teams?leagueId=eq.ncaa-d1&select=id,slug,name,shortName,leagueId,colors,logo&order=name`),
    rows<{ body: any }>("snapshots?key=eq.meta&select=body&limit=1"),
  ]);
  const leagueIds = [...new Set(teams.map((t) => t.leagueId).filter(Boolean))];
  const meta = metaSnap[0]?.body ?? null;
  const [leagues, playerCount, span] = await Promise.all([
    leagueIds.length
      ? rows<any>(`leagues?id=in.(${leagueIds.map(encodeURIComponent).join(",")})&select=*&order=ord`)
      : Promise.resolve([]),
    resolvePlayerCount(meta),
    resolveSpan(meta),
  ]);

  return {
    route: "/team-set",
    generated: meta?.generated ?? "",
    meta,
    playerCount,
    span,
    teams,
    allTeams: d1,
    leagues,
  };
}

/**
 * The box score of one fixture: every player whose current club is one of the two sides and who has a
 * game row on that date. The page used to find these by scanning 26,234 players' logs.
 */
async function boxPage(params: URLSearchParams) {
  const date = params.get("date") ?? "";
  const teamIds = (params.get("teams") ?? "").split(",").map((s) => s.trim()).filter(Boolean);
  if (!date || teamIds.length < 2) return { route: "/box", lines: [] };

  const rowsOut = await rows<any>(
    `player_games?date=eq.${encodeURIComponent(date)}` +
      `&select=playerSlug,date,opponent,result,g,a,gb,ct,sv,ga,foW,foA` +
      `&playerSlug=in.(${(
        await rows<{ slug: string }>(
          `players?teamId=in.(${teamIds.map(encodeURIComponent).join(",")})&select=slug`,
        )
      )
        .map((p) => encodeURIComponent(p.slug))
        .join(",")})`,
  );
  if (!rowsOut.length) return { route: "/box", lines: [] };

  const slugs = [...new Set(rowsOut.map((r) => r.playerSlug))];
  const who = new Map<string, any>(
    (await rows<any>(`players?slug=in.(${slugs.map(encodeURIComponent).join(",")})&select=id,slug,name,position,photo,teamId`)).map(
      (p) => [p.slug, p],
    ),
  );

  return {
    route: "/box",
    lines: rowsOut
      .map((r) => {
        const p = who.get(r.playerSlug);
        if (!p) return null;
        const { playerSlug, ...row } = r;
        return { teamId: p.teamId, id: p.id, slug: p.slug, name: p.name, position: p.position, photo: p.photo, row };
      })
      .filter(Boolean),
  };
}

/**
 * The home page: every competition with its counts, the top six of each competition by each stat, the
 * spotlight players and the champion list. All aggregates — the browser used to hold 26,234 players
 * to answer them.
 */
async function homePage() {
  const stats = ["pts", "g", "a", "gb", "ct", "svp"] as const;
  const ranks = stats.map((stat) => (stat === "svp" ? "rank_sv" : `rank_${stat}`));
  const spotlightSpec: [string, number][] = [["ncaa-d1", 2], ["pll", 2], ["nf-nll", 1], ["mcla", 1]];

  const [leagues, totals, teamRows, metaSnap, history, board, featuredList, ...spotlightPools] =
    await Promise.all([
      rows<any>("leagues?select=*&order=ord"),
      rows<{ leagueId: string; players: number }>("league_totals?select=*"),
      rows<any>("teams?select=id,leagueId,slug,name,shortName,colors,logo,conference,record&order=name"),
      rows<{ body: any }>("snapshots?key=eq.meta&select=body&limit=1"),
      rows<{ body: any }>("snapshots?key=eq.history&select=body&limit=1"),
      // `leaderboard()` ranks the player's *last* season row inside his current competition, so this
      // reads `league_leaderboard` — `league_player_current` with a rank per stat inside each competition.
      rows<any>(
        `league_leaderboard?select=playerLeague,slug,name,position,positionName,photo,teamId,playerTeamId,classYear,gp,g,a,pts,gb,ct,sv,ga,${ranks.join(",")}` +
          `&or=(${ranks.map((r) => `${r}.lte.6`).join(",")})`,
      ),
      rows<any>("featured_attackers?select=*"),
      ...spotlightSpec.map(([leagueId]) =>
        rows<any>(
          `player_list?leagueId=eq.${encodeURIComponent(leagueId)}&peakGp=gte.12&peakPts=gt.0` +
            `&select=slug,id,name,position,positionName,teamId,leagueId,photo,peakPts,peakSeason` +
            `&order=peakPts.desc&limit=60`,
        ),
      ),
    ]);

  const meta = metaSnap[0]?.body ?? null;
  const playersBy = new Map(totals.map((t) => [t.leagueId, t.players]));

  const leaders: Record<string, any[]> = {};
  for (const stat of stats) {
    const rank = stat === "svp" ? "rank_sv" : `rank_${stat}`;
    // per competition, in the stat's own order — the ranking is already inside the league
    const ordered = board
      .filter((r) => (r[rank] ?? 99) <= 6)
      .sort((a, b) => (a["playerLeague"] < b["playerLeague"] ? -1 : a["playerLeague"] > b["playerLeague"] ? 1 : a[rank] - b[rank]));
    for (const r of ordered) {
      if (stat === "svp" && (r.sv ?? 0) <= 20) continue;
      const value = stat === "svp" ? ((r.sv ?? 0) + (r.ga ?? 0) > 0 ? r.sv / (r.sv + r.ga) : 0) : (r[stat] ?? 0);
      const key = `${r.playerLeague}|${stat}`;
      const arr = (leaders[key] ??= []);
      if (arr.length >= 6) continue;
      arr.push({
        slug: r.slug, name: r.name, position: r.position, positionName: r.positionName,
        photo: r.photo, teamId: r.playerTeamId ?? r.teamId, classYear: r.classYear,
        gp: r.gp ?? 0, value,
      });
    }
  }

  // Pick spotlight players from the already-fetched pools, then batch-fetch full records + seasons
  // for all spotlight and featured players in 2 requests instead of 24 sequential N+1 calls.
  const spotlightPicks: any[] = [];
  for (let i = 0; i < spotlightSpec.length; i++) {
    if (spotlightPicks.length >= 6) break;
    const [, want] = spotlightSpec[i];
    const pool = spotlightPools[i] ?? [];
    if (!pool.length) continue;
    const withPhoto = pool.filter((p) => p.photo);
    for (const p of (withPhoto.length >= want ? withPhoto : pool).slice(0, want)) {
      if (spotlightPicks.some((s) => s.slug === p.slug)) continue;
      spotlightPicks.push(p);
    }
  }

  const heroSlugs = [
    ...new Set([...spotlightPicks.map((p) => p.slug), ...featuredList.map((f) => f.slug)]),
  ];
  const encodedSlugs = heroSlugs.map(encodeURIComponent).join(",");

  const [heroPlayers, heroSeasons, playerCount, seasonCount, span] = await Promise.all([
    heroSlugs.length
      ? rows<any>(`players?slug=in.(${encodedSlugs})&select=*`)
      : Promise.resolve([]),
    heroSlugs.length
      ? rows<any>(`seasons?playerSlug=in.(${encodedSlugs})&select=*&order=ord`)
      : Promise.resolve([]),
    resolvePlayerCount(meta),
    resolveSeasonCount(meta),
    resolveSpan(meta),
  ]);

  const playerBySlug = new Map(heroPlayers.map((p) => [p.slug, p]));
  const seasonsBySlug = new Map<string, any[]>();
  for (const r of heroSeasons) {
    const arr = seasonsBySlug.get(r.playerSlug) ?? [];
    arr.push({ ...r, season: String(r.season) });
    seasonsBySlug.set(r.playerSlug, arr);
  }

  const spotlight = spotlightPicks.slice(0, 6).map((p) => ({
    ...(playerBySlug.get(p.slug) ?? p),
    season: String(p.peakSeason ?? ""),
    seasons: seasonsBySlug.get(p.slug) ?? [],
    peak: p.peakPts ?? 0,
    peakSeason: String(p.peakSeason ?? ""),
  }));

  const featured = featuredList
    .map((f) => {
      const full = playerBySlug.get(f.slug);
      if (!full) return null;
      return { ...full, seasons: seasonsBySlug.get(f.slug) ?? [] };
    })
    .filter(Boolean);

  return {
    route: "/home",
    featured,
    generated: meta?.generated ?? "",
    meta,
    playerCount,
    seasonCount,
    span,
    leagues: leagues.map((l) => ({ ...l, players: playersBy.get(l.id) ?? 0 })),
    teams: teamRows,
    leaders,
    spotlight,
    history: history[0]?.body ?? null,
    season: span[1] ?? "",
  };
}

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const path = url.searchParams.get("path") ?? "";
  try {
    if (path === "/home") {
      return new Response(JSON.stringify(await homePage()), { headers: CACHE_HEADERS });
    }
    if (path === "/box") {
      return new Response(JSON.stringify(await boxPage(url.searchParams)), { headers: CACHE_HEADERS });
    }
    if (path === "/team-set") {
      return new Response(JSON.stringify(await teamSet(url.searchParams)), { headers: CACHE_HEADERS });
    }
    if (path === "/search") {
      return new Response(JSON.stringify(await searchPage(url.searchParams)), { headers: CACHE_HEADERS });
    }
    if (path === "/player-set") {
      return new Response(JSON.stringify(await playersByKey(url.searchParams)), { headers: CACHE_HEADERS });
    }
    if (path === "/origins") {
      return new Response(JSON.stringify(await originsPage()), { headers: CACHE_HEADERS });
    }
    if (path === "/history") {
      return new Response(JSON.stringify(await historyPage()), { headers: CACHE_HEADERS });
    }
    if (path === "/team") {
      return new Response(JSON.stringify(await teamPage(url.searchParams)), { headers: CACHE_HEADERS });
    }
    if (path === "/snapshot") {
      return new Response(JSON.stringify(await snapshotPage(url.searchParams)), { headers: CACHE_HEADERS });
    }
    if (path === "/league") {
      return new Response(JSON.stringify(await leaguePage(url.searchParams)), { headers: CACHE_HEADERS });
    }
    if (path === "/leaders") {
      return new Response(JSON.stringify(await leadersPage(url.searchParams)), { headers: CACHE_HEADERS });
    }
    if (path === "/coaches") {
      return new Response(JSON.stringify(await coachesPage()), { headers: CACHE_HEADERS });
    }
    if (path === "/teams") {
      return new Response(JSON.stringify(await teamsPage()), { headers: CACHE_HEADERS });
    }
    if (path === "/scores") {
      return new Response(JSON.stringify(await scoresPage()), { headers: CACHE_HEADERS });
    }
    if (path === "/leagues") {
      return new Response(JSON.stringify(await leaguesPage()), { headers: CACHE_HEADERS });
    }
    return new Response(JSON.stringify({ error: `no slice for ${path}` }), {
      status: 404,
      headers: { "content-type": "application/json" },
    });
  } catch (err) {
    return databaseError(err);
  }
}
