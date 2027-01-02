/**
 * Load public/data.json into the Supabase project — the "loader, not a port" decision
 * (docs/supabase-migration.md D2). The importer keeps writing data.json exactly as before; this
 * script is the only thing that knows about Postgres.
 *
 *   node scripts/load-supabase.mjs            full refresh (one transaction)
 *   node scripts/load-supabase.mjs --dry-run  map and count rows, touch nothing
 *
 * Replace the read model in one transaction. DELETE lets the site keep reading the previous
 * version during the load. The editorial tables remain separate.
 *
 * Column names are the dataset's own keys, so this file holds the column list once and maps
 * nothing. Values are coerced per column type — a "" in an integer column is the one thing that
 * would otherwise abort a load that is 99% valid.
 */
import { readFileSync, existsSync } from "node:fs";
import { Client } from "pg";
import { build } from "esbuild";

const ENV_PATH = process.env.SUPABASE_ENV_FILE ?? "data/supabase-env.txt";

/** A cron log wants one line that names the problem, not a stack trace. */
const die = (what, err) => {
  console.error(`FAIL ${what}${err ? `: ${String(err?.message ?? err).split("\n")[0]}` : ""}`);
  process.exit(1);
};
const DATA_PATH = process.env.LAXDB_DATA ?? "public/data.json";
const BATCH = Number(process.env.LAXDB_BATCH ?? 2000);
const dryRun = process.argv.includes("--dry-run");

/* --------------------------------- columns -------------------------------- */
/* type: t text · i integer · n numeric · j jsonb */

const TABLES = {
  leagues: [
    ["id", "t"], ["ord", "i"], ["name", "t"], ["short", "t"], ["level", "t"], ["type", "t"], ["country", "t"],
    ["tier", "i"], ["strength", "n"], ["standings", "j"], ["polls", "j"], ["ratings", "j"],
  ],
  teams: [
    ["id", "t"], ["name", "t"], ["shortName", "t"], ["slug", "t"], ["leagueId", "t"],
    ["conference", "t"], ["colors", "j"], ["record", "j"], ["staff", "j"], ["logo", "t"],
    ["city", "t"], ["cityName", "t"], ["region", "t"], ["elo", "n"], ["sos", "n"],
    ["history", "j"], ["pollRanks", "j"], ["franchise", "j"],
  ],
  players: [
    ["slug", "t"], ["id", "t"], ["firstName", "t"], ["lastName", "t"], ["name", "t"],
    ["position", "t"], ["positionName", "t"], ["hand", "t"], ["heightIn", "i"], ["weightLb", "i"],
    ["dob", "t"], ["birthplace", "j"], ["hometown", "t"], ["classYear", "i"], ["gradYear", "i"], ["teamId", "t"],
    ["leagueId", "t"], ["jersey", "i"], ["status", "t"], ["scouting", "j"], ["photo", "t"],
    ["experience", "i"], ["highSchool", "t"], ["careerLine", "j"], ["ord", "i"],
  ],
  player_games: [
    ["playerSlug", "t"], ["ord", "i"], ["season", "t"], ["date", "t"], ["opponent", "t"],
    ["result", "t"], ["g", "i"], ["a", "i"], ["gb", "i"], ["ct", "i"], ["sv", "i"], ["ga", "i"],
    ["foW", "i"], ["foA", "i"],
  ],
  player_adj: [
    ["playerSlug", "t"], ["season", "t"], ["games", "i"], ["raw", "n"], ["adjusted", "n"],
    ["avgOppElo", "n"], ["ranked", "i"],
  ],
  seasons: [
    ["playerSlug", "t"], ["playerId", "t"], ["ord", "i"], ["season", "i"], ["teamId", "t"], ["leagueId", "t"], ["type", "t"],
    ["gp", "i"], ["gs", "i"], ["g", "i"], ["a", "i"], ["pts", "i"], ["sh", "i"], ["gb", "i"],
    ["to", "i"], ["ct", "i"], ["foW", "i"], ["foA", "i"], ["pen", "n"], ["min", "i"],
    ["ga", "i"], ["sv", "i"], ["w", "i"], ["l", "i"], ["gaa", "n"], ["svp", "n"],
  ],
};

const coerced = { t: 0, i: 0, n: 0, junk: 0 };

function coerce(value, type) {
  if (value === null || value === undefined) return null;
  if (type === "j") return value;
  if (type === "t") {
    if (typeof value === "number") return String(value);
    if (typeof value === "string") return value;
    return String(value);
  }
  if (value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value).replace(/[,%\s]/g, ""));
  if (!Number.isFinite(n)) {
    coerced.junk++;
    return null;
  }
  coerced[type]++;
  return type === "i" ? Math.round(n) : n;
}

function project(row, spec) {
  const out = {};
  for (const [col, type] of spec) out[col] = coerce(row[col], type);
  return out;
}

/* ---------------------------------- load ---------------------------------- */

function readEnv(path) {
  const out = {};
  for (const line of readFileSync(path, "utf8").split("\n")) {
    const i = line.indexOf("=");
    if (i <= 0 || line.trimStart().startsWith("#")) continue;
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

console.log(`reading ${DATA_PATH}`);
const data = JSON.parse(readFileSync(DATA_PATH, "utf8"));
for (const [key, min] of Object.entries({ champions: 100, programs: 15, tewaaraton: 20, records: 10 })) {
  const rows = key === "records" ? data.history?.records?.sections : data.history?.[key];
  if (!Array.isArray(rows) || rows.length < min) die("Incomplete history", key);
}

// the dataset's own order decides the default league on /leaders, exactly as `seasons.ord` decides
// which of a player's rows `currentSeason()` means
const leagues = data.leagues.map((r, ord) => project({ ...r, ord }, TABLES.leagues));
const teams = data.teams.map((r) => project(r, TABLES.teams));
const players = data.players.map((r, ord) => project({ ...r, ord }, TABLES.players));

const seasons = [];
for (const p of data.players) {
  (p.seasons ?? []).forEach((s, ord) =>
    seasons.push(project({ ...s, playerId: p.id, playerSlug: p.slug, ord }, TABLES.seasons)),
  );
}

/**
 * A field in data.json with no column is dropped by `jsonb_populate_recordset` without a word. That
 * is how the first pass lost every team's Elo, city and franchise history, and 3,212 career lines.
 * The load refuses to run when the source carries a key the table does not.
 */
function assertCoverage(label, source, spec, ignore = []) {
  const columns = new Set(spec.map(([c]) => c));
  const missing = new Set();
  for (const row of source) {
    for (const k of Object.keys(row ?? {})) {
      if (!columns.has(k) && !ignore.includes(k)) missing.add(k);
    }
  }
  if (missing.size) {
    console.error(`FAIL ${label}: data.json has fields with no column — ${[...missing].join(", ")}`);
    process.exit(1);
  }
}

assertCoverage("leagues", data.leagues, TABLES.leagues);
assertCoverage("teams", data.teams, TABLES.teams);
assertCoverage("players", data.players, TABLES.players, ["seasons", "sourceIdentities", "identityMembers"]);
assertCoverage("seasons", data.players.flatMap((p) => p.seasons ?? []), TABLES.seasons);

let minSeason = Infinity;
let maxSeason = -Infinity;
for (const s of seasons) {
  if (typeof s.season === "number") {
    if (s.season < minSeason) minSeason = s.season;
    if (s.season > maxSeason) maxSeason = s.season;
  }
}

const snapshots = [
  { key: "history", body: data.history },
  // the page heads quote the dataset's own build stamp and totals, so they travel with the meta snapshot
  {
    key: "meta",
    body: {
      ...data.meta,
      playerCount: players.length,
      seasonCount: seasons.length,
      span: Number.isFinite(minSeason) ? [String(minSeason), String(maxSeason)] : ["", ""],
    },
  },
];

/* --------------------------- opponent-adjusted ---------------------------- */
/**
 * The Opp-adj board multiplies each game's points by the opponent's Elo over the 1500 baseline and
 * averages. That is one number per player per season, so it is computed here from the game log the
 * importer writes beside the dataset — the page then never fetches games.json.
 */
let adjRows = [];
let gameRows = [];
const gamesPath = process.env.LAXDB_GAMES ?? "public/games.json";
if (existsSync(gamesPath)) {
  const logs = JSON.parse(readFileSync(gamesPath, "utf8"));
  // the same key the site uses: lowercased, letters only, last team wins, and each club answers to
  // its name, its short name and its slug read as words. Every team is indexed — including the ones
  // with no Elo, because "UMass" must find the Minutemen (and drop the game) rather than slide down a
  // prefix match onto "UMass Lowell", whose Elo it would then borrow.
  const nameKey = (v) => String(v ?? "").toLowerCase().replace(/[^a-z]/g, "");
  const teamsByKey = new Map();
  for (const t of data.teams) {
    for (const n of [t.name, t.shortName, t.slug?.replace(/-/g, " ")]) {
      if (!n) continue;
      teamsByKey.set(nameKey(n), t);
    }
  }

  const lookup = (opponent) => {
    const key = nameKey(opponent);
    if (!key) return undefined;
    if (teamsByKey.has(key)) return teamsByKey.get(key);
    let best, bestLen = -1;
    for (const [k, v] of teamsByKey) {
      if (!(k.startsWith(key) || key.startsWith(k))) continue;
      if (k.length > bestLen) {
        bestLen = k.length;
        best = v;
      }
    }
    return best;
  };

  const slugById = new Map();
  const d1Seasons = new Set();
  for (const p of data.players) {
    if (slugById.has(p.id) && logs[p.id]) die("ambiguous player game log", p.id);
    slugById.set(p.id, p.slug);
    for (const s of p.seasons) {
      if (s.leagueId === "ncaa-d1") d1Seasons.add(p.id + "|" + s.season);
    }
  }

  for (const [playerId, games] of Object.entries(logs)) {
    const slug = slugById.get(playerId);
    if (!slug || !Array.isArray(games)) continue;
    const bySeason = new Map();
    for (const g of games) {
      const season = String(g?.date ?? "").slice(0, 4);
      if (!d1Seasons.has(playerId + "|" + season)) continue;
      const team = lookup(g?.opponent);
      const elo = Number(team?.elo);
      if (!Number.isFinite(elo) || !elo) continue;
      if (!season || !elo) continue;
      if (!bySeason.has(season)) bySeason.set(season, []);
      bySeason.get(season).push({ g, elo, rpi: Number(team?.pollRanks?.rpi) || 99 });
    }
    for (const [season, list] of bySeason) {
      if (list.length < 5) continue; // the page refuses to rank a player on fewer than five games
      const pts = (g) => (g.g || 0) + (g.a || 0);
      let raw = 0, adjusted = 0, eloSum = 0, ranked = 0;
      for (const { g, elo, rpi } of list) {
        raw += pts(g);
        adjusted += pts(g) * (elo / 1500);
        eloSum += elo;
        if (rpi <= 25) ranked += 1;
      }
      const n = list.length;
      adjRows.push({
        playerSlug: slug, season, games: n,
        raw: raw / n, adjusted: adjusted / n, avgOppElo: eloSum / n, ranked,
      });
    }
  }
  // one row per game, in the order the feed lists them: the player page prints them newest first and
  // the team page reads a whole roster's season
  for (const [playerId, games] of Object.entries(logs)) {
    const slug = slugById.get(playerId);
    if (!slug || !Array.isArray(games)) continue;
    games.forEach((g, ord) => {
      const date = String(g?.date ?? "");
      if (!date) return;
      gameRows.push({
        playerSlug: slug, ord, season: date.slice(0, 4), date,
        opponent: g?.opponent ?? null, result: g?.result ?? null,
        g: g?.g ?? null, a: g?.a ?? null, gb: g?.gb ?? null, ct: g?.ct ?? null,
        sv: g?.sv ?? null, ga: g?.ga ?? null, foW: g?.foW ?? null, foA: g?.foA ?? null,
      });
    });
  }

  console.log(
    `opponent-adjusted: ${adjRows.length} player-seasons from ${Object.keys(logs).length} game logs · ` +
      `${gameRows.length} games`,
  );
}

/* --------------------------- auxiliary datasets --------------------------- */
/**
 * The importer writes five more files beside data.json: the scorecard, the record books, two rankings
 * snapshots and the franchise shells. They are small, they never change between builds, and six pages
 * fetch scores.json alone — so they travel as snapshot rows and the pages stop asking the CDN for a
 * file.
 */
const AUX = [
  ["scores", "public/scores.json"],
  ["history-results", "public/history-results.json"],
  ["rankings", "public/rankings.json"],
  ["rankings-history", "public/rankings-history.json"],
  ["franchises", "public/franchises.json"],
];
const auxSnapshots = [];
const identities = Object.fromEntries(data.players.filter(p => p.sourceIdentities?.length || p.identityMembers)
  .map(p => [p.id, { sources: p.sourceIdentities, members: p.identityMembers }]));
if (Object.keys(identities).length) auxSnapshots.push({ key: "player-identities", body: identities });
for (const [key, file] of AUX) {
  const filePath = process.env.LAXDB_AUX_DIR ? `${process.env.LAXDB_AUX_DIR}/${file.split("/").pop()}` : file;
  if (!existsSync(filePath)) {
    if (!dryRun) die(`missing snapshot input: ${filePath}`);
    continue;
  }
  auxSnapshots.push({ key, body: JSON.parse(readFileSync(filePath, "utf8")) });
}
console.log(`auxiliary snapshots: ${auxSnapshots.map((a) => a.key).join(", ") || "none"}`);

// Run the shared TypeScript scoring rules before opening the refresh transaction.
const { outputFiles } = await build({
  stdin: {
    resolveDir: process.cwd(),
    contents: `export { profileSnapshots } from "./scripts/profile-snapshots";
               export { summarizeOrigins } from "./src/lib/origins";`,
  },
  bundle: true, write: false,
  platform: "node", format: "esm", target: "node20",
});
const { profileSnapshots, summarizeOrigins } = await import("data:text/javascript;base64," +
  Buffer.from(outputFiles[0].contents).toString("base64"));
auxSnapshots.push({
  key: "d1-origins",
  body: summarizeOrigins(data.players.filter((p) => p.leagueId === "ncaa-d1")
    .map((p) => ({ teamId: p.teamId, state: p.birthplace?.state, school: p.highSchool }))),
});
const profiles = profileSnapshots(data.players);
if (profiles.length !== players.length) die("Missing player profiles");

const expected = {
  leagues: leagues.length,
  teams: teams.length,
  players: players.length,
  seasons: seasons.length,
  snapshots: snapshots.length + auxSnapshots.length + profiles.length,
  player_games: gameRows.length,
  player_adj: adjRows.length,
};
console.log(
  `mapped ${expected.players} players · ${expected.seasons} season rows · ${expected.teams} teams · ` +
    `${expected.leagues} leagues · ${expected.snapshots} snapshots` +
    (coerced.junk ? ` · ${coerced.junk} unparseable numbers -> null` : ""),
);

const datasetPts = data.players.reduce(
  (sum, p) => sum + (p.seasons ?? []).reduce((s2, r) => s2 + (Number(r.pts) || 0), 0),
  0,
);
console.log(`dataset points total ${datasetPts}`);

if (dryRun) {
  console.log("dry run — nothing written");
  process.exit(0);
}

const dbUrl = process.env.SUPABASE_DB_URL || (existsSync(ENV_PATH) && readEnv(ENV_PATH).SUPABASE_DB_URL);
if (!dbUrl) die("Set SUPABASE_DB_URL in the environment or the local Supabase file");
if (!existsSync(gamesPath) || !gameRows.length || !players.length || !seasons.length) {
  die("refusing an empty dataset or missing game logs");
}

const client = new Client({
  connectionString: dbUrl,
  ssl: { rejectUnauthorized: false },
  connectionTimeoutMillis: 20000,
  application_name: "laxdb-loader",
});

try {
  await client.connect();
} catch (err) {
  die("cannot reach the database", err);
}
const started = Date.now();

/** Inserts `rows` into `table` straight from jsonb, so no value is ever re-serialised by hand. */
async function insert(table, rows) {
  if (!rows.length) return;
  const spec = TABLES[table];
  const cols = spec.map(([c]) => `"${c}"`).join(", ");
  const select = spec.map(([c]) => `"${c}"`).join(", ");
  // `json`, not `jsonb`: jsonb normalises every object to its own key order, which re-orders fields
  // a reader can see ("Committee · RPI · Coaches" became "RPI · Coaches · Committee")
  const sql = `insert into public."${table}" (${cols}) select ${select} from json_populate_recordset(null::public."${table}", $1::json)`;
  for (let i = 0; i < rows.length; i += BATCH) {
    const slice = rows.slice(i, i + BATCH);
    await client.query(sql, [JSON.stringify(slice)]);
  }
}

try {
  await client.query("begin");
  await client.query("set local lock_timeout = '15s'");
  const { rows: [lock] } = await client.query(
    "select pg_try_advisory_xact_lock(hashtext('laxdb-refresh')) as acquired",
  );
  if (!lock.acquired) throw new Error("Another refresh is running");
  const minutes = await client.query(`select 1 from information_schema.columns
    where table_schema='public' and table_name='seasons' and column_name='pen' and data_type='numeric'`);
  if (!minutes.rowCount) throw new Error("Apply the numeric penalty minutes schema before loading");
  const { rows: [current] } = await client.query(`
    select (select count(*) from public.players) as players,
           (select count(*) from public.seasons) as seasons,
           (select count(*) from public.player_games) as games,
           (select body->>'generated' from public.snapshots where key = 'meta') as generated`);
  if (!data.meta.generated || data.meta.generated < (current.generated ?? "")) {
    throw new Error("Refusing a missing or older dataset date");
  }
  if (players.length < current.players * 0.9 || seasons.length < current.seasons * 0.9 ||
      gameRows.length < current.games * 0.9) {
    throw new Error("Refresh would remove more than 10% of players, seasons or games");
  }
  await client.query(`
    delete from public.player_games;
    delete from public.player_adj;
    delete from public.seasons;
    delete from public.players;
    delete from public.teams;
    delete from public.leagues;
    delete from public.snapshots;`);
  await insert("leagues", leagues);
  await insert("teams", teams);
  await insert("players", players);
  await insert("seasons", seasons);
  await insert("player_adj", adjRows);
  await insert("player_games", gameRows);
  await client.query(
    `insert into public.snapshots ("key", "body") values ('history', $1::jsonb), ('meta', $2::jsonb)`,
    [JSON.stringify(snapshots[0].body), JSON.stringify(snapshots[1].body)],
  );
  for (const snap of auxSnapshots) {
    await client.query(
      `insert into public.snapshots ("key", "body") values ($1, $2::jsonb)
       on conflict ("key") do update set "body" = excluded."body"`,
      [snap.key, JSON.stringify(snap.body)],
    );
  }
  for (let i = 0; i < profiles.length; i += BATCH) {
    await client.query(
      `insert into public.snapshots ("key","body")
       select "key","body" from jsonb_to_recordset($1::jsonb) as profile("key" text, "body" jsonb)`,
      [JSON.stringify(profiles.slice(i, i + BATCH))],
    );
  }
  await verifyAndBuildPools();
  await client.query("commit");
} catch (err) {
  await client.query("rollback");
  await client.end();
  die("refresh rolled back", err);
}

async function verifyAndBuildPools() {
  // Refresh planner statistics before querying the career view.
  const analyze = ["players", "seasons", "teams", "leagues", "player_games", "player_adj", "snapshots"];
  for (const t of analyze) await client.query(`analyze public."${t}"`);

  const secs = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`loaded in ${secs}s`);

  /* -------------------------------- verify ---------------------------------- */
  /* Exact counts, plus two independent sums: counts alone would pass a load that dropped values. */

  const counts = await client.query(`
    select 'players' t, count(*)::int n from public.players
    union all select 'seasons', count(*)::int from public.seasons
    union all select 'teams', count(*)::int from public.teams
    union all select 'leagues', count(*)::int from public.leagues
    union all select 'player_games', count(*)::int from public.player_games
    union all select 'player_adj', count(*)::int from public.player_adj
    union all select 'snapshots', count(*)::int from public.snapshots`);

  let ok = true;
  for (const { t, n } of counts.rows) {
    const want = expected[t];
    const pass = n === want;
    ok &&= pass;
    console.log(`  ${pass ? "ok  " : "FAIL"} ${t.padEnd(10)} ${n}${pass ? "" : ` (expected ${want})`}`);
  }

  const [{ pts }] = (
    await client.query('select coalesce(sum("pts"), 0)::bigint as pts from public.seasons')
  ).rows;
  const ptsPass = Number(pts) === datasetPts;
  ok &&= ptsPass;
  console.log(`  ${ptsPass ? "ok  " : "FAIL"} points     ${pts}${ptsPass ? "" : ` (expected ${datasetPts})`}`);

  const [{ seasons_without_player }] = (
    await client.query(
      'select count(*)::int as seasons_without_player from public.seasons s left join public.players p on p."id" = s."playerId" where p."id" is null',
    )
  ).rows;
  const orphanPass = seasons_without_player === 0;
  ok &&= orphanPass;
  console.log(`  ${orphanPass ? "ok  " : "FAIL"} orphans    ${seasons_without_player}`);

  const expectedMinutes = seasons.reduce((sum, row) => sum + (row.pen ?? 0), 0);
  const actualMinutes = await client.query('select sum("pen") as minutes from public.player_career');
  if (Math.abs(Number(actualMinutes.rows[0].minutes) - expectedMinutes) > 1e-6) {
    throw new Error("Penalty minutes changed during the load");
  }
  if (!ok) throw new Error("Row counts, point totals or player references failed verification");

  /* ------------------------- materialised views ----------------------------- */
  /* Refresh the heavy derived views inside the same transaction so readers never wait on
   * multi-second aggregations over 26k players and 53k season rows. */
  // Bootstrap existing installations as well as fresh databases. The DDL and first
  // population commit together, so PostgREST never sees unpopulated views.
  const installed = await client.query("select to_regclass('public.leader_lines') as board");
  if (!installed.rows[0].board) {
    await client.query(readFileSync(new URL("../supabase/route-performance.sql", import.meta.url), "utf8"));
  }
  const matviews = [
    "player_list", "team_totals", "league_leaderboard", "team_roster", "player_lookup",
    "league_board", "league_summary", "home_attackers", "searchable_players", "leader_lines",
  ];
  const mvStart = Date.now();
  for (const mv of matviews) {
    await client.query(`refresh materialized view public."${mv}"`);
    await client.query(`analyze public."${mv}"`);
  }
  console.log(`matviews: ${matviews.join(", ")} (${((Date.now() - mvStart) / 1000).toFixed(1)}s)`);

  await client.query(readFileSync(new URL("../supabase/page-snapshots.sql", import.meta.url), "utf8"));

  /* Facets for /data/players so filtered SQL pages never need to scan all 26k rows for dropdowns. */
  const { rows: facetRows } = await client.query(
    'select "leagueId", "position", "classYear", "state" from public.player_list',
  );
  const yearsSet = new Set();
  const statesSet = new Set();
  const positionsByLeague = { all: new Set() };
  for (const r of facetRows) {
    if (r.classYear) yearsSet.add(r.classYear);
    if (r.state) statesSet.add(r.state);
    if (r.position) {
      positionsByLeague.all.add(r.position);
      if (r.leagueId) {
        (positionsByLeague[r.leagueId] ??= new Set()).add(r.position);
      }
    }
  }
  const facetsBody = {
    universe: facetRows.length,
    years: [...yearsSet].sort((a, b) => Number(b) - Number(a)),
    states: [...statesSet].sort(),
    positionsByLeague: Object.fromEntries(
      Object.entries(positionsByLeague).map(([k, v]) => [k, [...v]]),
    ),
  };
  await client.query(
    `insert into public.snapshots ("key", "body") values ('player_list_facets', $1::jsonb)
     on conflict ("key") do update set "body" = excluded."body"`,
    [JSON.stringify(facetsBody)],
  );

  /* ------------------------- materialised pools ----------------------------- */
  /* The player route used to rebuild the similarity pool per request: 17k rows, 17 paginated reads at
   * 1000 rows each, ~6 s on a cold function. The same rows, grouped once here, are one snapshot read.
   * Nothing about the maths moves — the pool is the same `player_career` output the request used. */

  const GROUP_OF = { G: "G", D: "D", LSM: "D", M: "M", SSDM: "M", FO: "FO", A: "A", F: "A", T: "M", R: "M" };
  const POOL_FIELDS = [
    "slug", "id", "name", "position", "heightIn", "teamId", "leagueId", "photo",
    "gp", "g", "a", "sh", "gb", "ct", "to", "foW", "foA", "sv", "ga", "w",
  ];

  const { rows: career } = await client.query("select * from public.player_career");
  const pools = new Map();
  for (const r of career) {
    if ((r.gp ?? 0) < 5) continue; // the same floor `similarTo` applies
    const g = GROUP_OF[r.position] ?? "M";
    const list = pools.get(g) ?? [];
    list.push(Object.fromEntries(POOL_FIELDS.map((f) => [f, r[f]])));
    pools.set(g, list);
  }

  await client.query(
    `delete from public.snapshots where "key" like 'pool:career:%'`,
  );
  for (const [g, list] of pools) {
    await client.query(
      `insert into public.snapshots ("key", "body") values ($1, $2::jsonb)`,
      [`pool:career:${g}`, JSON.stringify(list)],
    );
  }
  console.log(
    `pools: ${[...pools].map(([g, l]) => `${g}=${l.length}`).join(" ")} (${(
      [...pools.values()].reduce((n, l) => n + l.length, 0) / 1000
    ).toFixed(0)}k rows)`,
  );

}

const [{ size }] = (
  await client.query('select pg_size_pretty(pg_database_size(current_database())) as size')
).rows;
console.log(`database size ${size}`);

await client.end();
console.log("round trip: OK");
