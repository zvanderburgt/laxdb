// Run after db:load against a local PostgREST instance with the service_role permissions.
// LAXDB_TEST_REST=http://127.0.0.1:3000 node --test tests/route-performance.test.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const rest = process.env.LAXDB_TEST_REST;
// Give each test a fresh module so a previous request cannot populate its caches.
let instance = 0;
async function bundle(name) {
  const { outputFiles } = await build({
    entryPoints: [`netlify/functions/${name}.ts`],
    platform: "node", format: "esm", bundle: true, write: false,
  });
  return (await import("data:text/javascript;base64," + Buffer.from(outputFiles[0].contents).toString("base64") + "#" + ++instance)).default;
}

test("PostgREST returns bounded pages with full-pool counts and qualifiers", { skip: !rest }, async (t) => {
  const fetchRest = global.fetch;
  t.mock.method(global, "fetch", (url, options) =>
    fetchRest(url.replace("http://test.invalid/rest/v1/", rest + "/"), options));
  process.env.SUPABASE_URL = "http://test.invalid";
  process.env.SUPABASE_SECRET_KEY = "local-test";
  const page = await bundle("page");
  const players = await bundle("players");
  async function get(handler, query) {
    const res = await handler(new Request("http://test.invalid/?" + query));
    assert.match(res.headers.get("netlify-cdn-cache-control") ?? "", /\bdurable\b/);
    const data = await res.json();
    assert.equal(res.status, 200, data.error);
    return data;
  }

  const profile = await bundle("slice");
  const player = await get(profile, "slug=cj-kirst");
  assert.equal(player.mates.length, 6);
  assert.ok(player.counts.mates > player.mates.length);
  assert.equal(player.similar.length, 6);
  assert.ok(player.peers.length > 0);
  const calls = global.fetch.mock.calls.map((call) => decodeURIComponent(call.arguments[0]));
  assert.equal(calls.length, 6);
  assert.ok(calls.some((url) => url.includes("key=eq.player-context")));
  assert.ok(calls.some((url) => url.includes("key=eq.profile:cj-kirst")));
  assert.ok(!calls.some((url) => url.includes("pool:career:") || url.includes("seasons?teamId=")));

  const team = await get(page, "path=/team&slug=cornell-big-red");
  const teamCalls = global.fetch.mock.calls.slice(calls.length);
  assert.equal(teamCalls.length, 2);
  assert.ok(teamCalls.some((call) => call.arguments[0].includes("key=eq.team-context")));
  assert.ok(team.roster.length && team.seasons.length && team.series.rows.length);
  assert.equal(team.rosterTotals.players, team.roster.length);
  const history = await get(page, "path=/history");
  assert.ok(history.players.length && Array.isArray(history.climbers));
  const origins = await get(page, "path=/origins&summary=1");
  assert.ok(origins.summary.rows.length);
  assert.equal(origins.summary.schools.length, 40);
  assert.equal(origins.origins, undefined);
  const leagues = await get(page, "path=/leagues");
  assert.ok(leagues.leagues.length);
  const requests = global.fetch.mock.calls.map((call) => decodeURIComponent(call.arguments[0]));
  for (const key of ["team:cornell-big-red", "history-climb", "d1-origins", "league-scorers"]) {
    assert.ok(requests.some((url) => url.includes("key=eq." + key)), key);
  }
  assert.ok(!requests.some((url) =>
    /\/(team_current_totals|team_season_leader|team_game_rows|team_origins|d1_climb|d1_origins|league_top_scorer)\?/.test(url)));
  const legacy = await get(page, "path=/origins");
  assert.ok(legacy.origins.length > origins.summary.rows.length);
  assert.ok(JSON.stringify(origins).length < JSON.stringify(legacy).length / 5);

  const home = await get(page, "path=/home");
  assert.equal(home.leagues.reduce((n, l) => n + l.players, 0), home.playerCount);
  const league = await get(page, "path=/league&id=ncaa-d1");
  assert.equal(league.rows.length, 40);
  assert.equal(league.players, home.leagues.find((l) => l.id === "ncaa-d1").players);
  assert.ok(league.positions.G > 40);
  const goalies = await get(page, "path=/league-board&id=ncaa-d1&pos=G&stat=svp");
  assert.equal(goalies.length, 40);
  assert.ok(goalies.every((r) => r.position === "G" && r.gp >= 3 && r.sv > 0));
  const rate = (r) => r.sv / (r.sv + r.ga);
  assert.ok(goalies.every((r, i) => !i || rate(r) <= rate(goalies[i - 1])));

  const leaders = await get(page, "path=/leaders&league=ncaa-d1&season=2026");
  const gaa = await get(page, "path=/leaders&league=ncaa-d1&season=2026&stat=gaa");
  assert.equal(gaa.leaguePpg, leaders.leaguePpg);
  assert.equal(gaa.rows.length, 25);
  assert.ok(gaa.rows.every((r, i, rows) => r.gp >= gaa.minGames && r.ga >= 10 &&
    (!i || r.ga / r.gp >= rows[i - 1].ga / rows[i - 1].gp)));
  const career = await get(page, "path=/leaders&league=ncaa-d1&scope=career&pos=M&stat=fop");
  assert.equal(career.rows.length, 25);
  assert.ok(career.rows.every((r) => ["M", "FO", "SSDM"].includes(r.position) && r.foA >= 25));
  const empty = await get(page, "path=/leaders&league=ncaa-d1&pos=G&stat=fop&season=2026");
  assert.equal(empty.leaguePpg, leaders.leaguePpg);
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.minGames, 0);

  const search = await get(players, "q=CJ%20Ki%E2%80%99rst");
  assert.ok(search.rows.some((r) => r.slug === "cj-kirst"));
  assert.ok(search.rows.every((r) => /cj/i.test([r.name, r.teamName, r.teamShort, r.highSchool].join(" "))));
  const school = await get(players, "hs=prep");
  assert.ok(school.total > 150);
  assert.equal(school.rows.length, 150);
  assert.ok(school.rows.every((r) => /prep/i.test(r.highSchool)));

  const compareSearch = async (q) => {
    const { players } = await get(page, "path=/search&q=" + encodeURIComponent(q));
    assert.ok(players.length > 0 && players.length <= 8, q);
    return players;
  };
  const names = await compareSearch("C.J. Kirst");
  const cj = names.find((p) => p.slug === "cj-kirst");
  assert.ok(cj?.teamShort);
  assert.ok((await compareSearch("Brennan Oneill")).some((p) => p.name === "Brennan O'Neill"));
  assert.ok((await compareSearch("Syracuse")).every((p) => p.teamShort === "Syracuse"));
  assert.ok((await compareSearch("G")).every((p) => p.position === "G"));
  assert.ok((await compareSearch("long stick midfield")).every((p) => p.position === "LSM"));
  const duke = await compareSearch("Duke goalie");
  assert.ok(duke.every((p) => p.teamShort === "Duke" && p.position === "G"));
  const comparison = await get(page, `path=/player-set&ids=${cj.id},${duke[0].id}`);
  assert.equal(comparison.players.length, 2);
  for (const player of comparison.players) {
    assert.ok(player.seasons.length);
    assert.ok(comparison.teams.some((team) => team.id === player.teamId));
    assert.ok(comparison.leagues.some((league) => league.id === player.leagueId));
  }
});

test("a cold team request starts both snapshot reads together and never caches errors", async (t) => {
  process.env.SUPABASE_URL = "http://test.invalid";
  process.env.SUPABASE_SECRET_KEY = "local-test";
  const page = await bundle("page");
  const pending = [];
  t.mock.method(global, "fetch", (url) => new Promise((resolve) => pending.push({ url, resolve })));
  const result = page(new Request("http://test.invalid/?path=/team&slug=example"));
  assert.equal(pending.length, 2);
  assert.match(decodeURIComponent(pending[0].url), /key=eq.team:example/);
  assert.match(pending[1].url, /key=eq.team-context/);
  for (const { resolve } of pending) resolve(new Response("unavailable", { status: 403 }));
  const res = await result;
  assert.equal(res.status, 500);
  assert.equal(res.headers.get("cache-control"), "no-store");
  assert.ok(!res.headers.has("netlify-cdn-cache-control"));
});
