import type { CareerTotals, Dataset, GameRow, Player, SeasonRow, Team, League, Position } from "./types";
import { setSlice, sliceFor, type PlayerSlice } from "./slice";
import { enableListMode } from "./list";
import { setPageSlice, type PlayerSetSlice, type TeamSetSlice, type PageSlice } from "./page";
import { useEffect, useState } from "react";

/** Populated by loadDataset() before the app renders (see main.tsx). */
export let data: Dataset = {
  meta: { generated: "", dataset: "Loading", season: "" },
  leagues: [],
  teams: [],
  players: [],
};

export const playerById = new Map<string, Player>();
export const playerBySlug = new Map<string, Player>();
export const teamById = new Map<string, Team>();
export const teamBySlug = new Map<string, Team>();

/** Loose team lookup for feed names ("North Carolina Tar Heels" ⇄ "North Carolina"). */
let teamNameIndex: Map<string, Team> | null = null;
const nameKey = (s: string) => s.toLowerCase().replace(/[^a-z]/g, "");

export function teamByName(name: string): Team | undefined {
  if (!teamNameIndex) {
    teamNameIndex = new Map();
    for (const t of data.teams) {
      for (const n of [t.name, t.shortName, t.slug.replace(/-/g, " ")]) {
        if (!n) continue;
        teamNameIndex.set(nameKey(n), t);
      }
    }
  }
  const key = nameKey(name);
  const direct = teamNameIndex.get(key);
  if (direct) return direct;
  // longest match wins: the wire, the database and the loader do not list teams in the same order, so
  // "first prefix hit" would give a different club (and a different Elo) depending on how data arrived
  let best: Team | undefined;
  let bestLen = -1;
  for (const [k, t] of teamNameIndex) {
    if (!(k.startsWith(key) || key.startsWith(k))) continue;
    if (k.length > bestLen) {
      bestLen = k.length;
      best = t;
    }
  }
  return best;
}
/**
 * Loose player lookup by printed name ("CJ Kirst" ⇄ "C.J. Kirst"). Record books,
 * All-America lists and Tewaaraton winners carry names, not ids.
 */
let playerNameIndex: Map<string, Player> | null = null;
const slicePlayers = new Map<string, Player>();

export function playerByName(name: string): Player | undefined {
  const sliceKey = nameKey(name);
  const hit = sliceKey ? slicePlayers.get(sliceKey) : undefined;
  if (hit) return hit;
  if (!playerNameIndex) {
    playerNameIndex = new Map();
    const rank = (p: Player) => (p.photo ? 1000 : 0) + p.seasons.length;
    for (const p of data.players) {
      const key = nameKey(p.name);
      const cur = playerNameIndex.get(key);
      if (!cur || rank(p) > rank(cur)) playerNameIndex.set(key, p);
    }
  }
  const key = nameKey(name);
  if (!key) return undefined;
  const direct = playerNameIndex.get(key);
  if (direct) return direct;
  // one-token difference ("Kirst" vs "CJ Kirst") only when the token is distinctive
  if (key.length < 6) return undefined;
  for (const [k, p] of playerNameIndex) {
    if (k.length >= 6 && (k.endsWith(key) || key.endsWith(k))) return p;
  }
  return undefined;
}

export const leagueById = new Map<string, League>();

/** The origins page asks for birthplace, school and programme — not the whole player record. */
let originsRows: { teamId: string; state: string; school: string }[] | null = null;
export function setOriginsRows(rows: { teamId: string; state: string; school: string }[]) {
  originsRows = rows;
}
export function originsOfPlayers(): { teamId: string; state: string; school: string }[] | null {
  return originsRows;
}

export let PLAYER_COUNT = 0;
export let TEAM_COUNT = 0;
export let SEASON_COUNT = 0;
export let CURRENT = "";
/** the span of seasons the dataset holds, as strings ("2020", "2026") */
export let SEASON_RANGE: [string, string] = ["", ""];

/**
 * The dataset ships as one static file and is fetched once. `data.wire.json` is the compact
 * encoding `scripts/compact-data.mjs` writes at build time (35% smaller, same in-memory shape);
 * `data.json` is the fallback for a deploy or a cached shell that predates it.
 */
/**
 * `?slice=0` forces the dataset file. It is a local-development switch only: the wire files are
 * stripped from every deploy (`scripts/strip-data-files.mjs`), so a visitor sent there gets a page
 * with no data source at all. Nothing in the app routes a failure here any more — a failed slice is
 * now a retryable state of the current page, not a redirect to a known-empty one.
 */
function forceWire(): boolean {
  if (typeof window === "undefined") return false;
  return new URLSearchParams(window.location.search).get("slice") === "0";
}

function sliceSlug(): string | null {
  if (typeof window === "undefined" || forceWire()) return null;
  const hit = window.location.pathname.match(/^\/player\/([^/]+)\/?$/);
  return hit ? decodeURIComponent(hit[1]) : null;
}

/** Routes the database answers through /data/page (docs/supabase-migration.md, "route coverage"). */
const PAGE_ROUTES = new Set(["/leagues", "/teams", "/coaches", "/history", "/origins", "/scores"]);
/** routes that carry their identity in the path: /league/<id> */
const PAGE_PREFIXES = new Map([
  ["/league", "id"],
  ["/team", "slug"],
]);

function pageRouteFor(rawPath: string): { route: string; query: Record<string, string> } | null {
  const path = rawPath.replace(/\/+$/, "") || "/";
  // the home page is "/" on the site and "/home" to the endpoint
  if (path === "/") return { route: "/home", query: {} };
  // Keep full-board responses from older deployments out of the paged cache.
  if (path === "/leaders") return { route: path, query: { board: "2" } };
  if (PAGE_ROUTES.has(path)) return { route: path, query: {} };
  const segs = path.split("/").filter(Boolean);
  if (segs.length === 2) {
    const param = PAGE_PREFIXES.get(`/${segs[0]}`);
    if (param) {
      const query = { [param]: decodeURIComponent(segs[1]) };
      if (param === "id") query.board = "2";
      return { route: `/${segs[0]}`, query };
    }
  }
  return null;
}

function pageRoute(): { route: string; query: Record<string, string> } | null {
  if (typeof window === "undefined" || forceWire()) return null;
  return pageRouteFor(window.location.pathname);
}

/**
 * The endpoint URL for an in-site path, when that path has a page slice — the prefetch map. It is
 * the same construction `requestPlans()` uses, so a warmed entry is found by the loader afterwards.
 */
export function sliceUrlForPath(pathname: string): string | null {
  if (typeof window === "undefined" || forceWire()) return null;
  const hit = pageRouteFor(pathname);
  if (!hit) return null;
  return `${import.meta.env.BASE_URL}data/page?${new URLSearchParams({ path: hit.route, ...hit.query })}`;
}

/**
 * One route's data from the database. Returns false when the endpoint has no branch for the route,
 * and the caller falls through to the dataset file — a missing slice must never be a broken page.
 */
/**
 * Routes that take arbitrary players — a comparison, a saved roster, a head-to-head, one game —
 * ask for exactly those records instead of a page slice.
 */
function readCompareIds(): string[] {
  try {
    const raw = localStorage.getItem("laxdb-compare");
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string").slice(0, 3) : [];
  } catch {
    return [];
  }
}

function readRosterIds(): string[] {
  try {
    const raw = localStorage.getItem("laxdb.roster.v1");
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((x) => typeof x === "string").slice(0, 40) : [];
  } catch {
    return [];
  }
}

/** True when this page was filled from the team-set endpoint. */
let teamSetMode = false;
export const teamSetActive = () => teamSetMode;

/** /vs and /game name two clubs in the path. */
function teamSetSlugs(): string[] | null {
  const path = window.location.pathname.replace(/\/+$/, "");
  const hit = path.match(/^\/(vs|game)\/([^/]+)\/([^/]+)(?:\/([^/]+))?/);
  if (!hit) return null;
  // /vs/<a>/<b> but /game/<date>/<home>/<away>
  const slugs = hit[1] === "game" ? [hit[3], hit[4]] : [hit[2], hit[3]];
  return slugs.filter(Boolean).map((s) => decodeURIComponent(s!));
}

/** Apply a team-set body to page state; false when the body is not a team set. */
export function applyTeamSet(slice: TeamSetSlice): boolean {
  if (slice.route !== "/team-set" || !slice.teams.length) return false;
  teamSetMode = true;

  data = {
    meta: {
      generated: slice.generated,
      dataset: "Supabase",
      season: slice.meta?.season ?? "",
      sources: slice.meta?.sources ?? [],
    },
    leagues: slice.leagues,
    // the two clubs in full, then the competition's list the pickers read
    teams: [...slice.teams, ...slice.allTeams] as Dataset["teams"],
    players: [],
    history: null as unknown as Dataset["history"],
  } as Dataset;

  for (const t of data.teams) {
    t.logo = assetUrl(t.logo);
    teamById.set(t.id, t);
    teamBySlug.set(t.slug, t);
  }
  for (const l of data.leagues) leagueById.set(l.id, l);
  PLAYER_COUNT = slice.playerCount;
  TEAM_COUNT = slice.allTeams.length;
  SEASON_RANGE = slice.span;
  CURRENT = slice.meta?.season ?? "";
  return true;
}

function playerSetKeys(): { slugs?: string; ids?: string } | null {
  const path = window.location.pathname.replace(/\/+$/, "");
  if (path !== "/compare" && path !== "/my-roster" && path !== "/vs" && path !== "/game") return null;
  const params = new URLSearchParams(window.location.search);
  const ids = params.get("ids") ?? "";
  const slugs = params.get("p") ?? "";
  if (ids) return { ids };
  if (slugs) return { slugs };
  if (path === "/compare") {
    // an empty comparison still resolves: the page has an empty state, and it used to fall back to the
    // dataset file this build no longer deploys
    return { ids: readCompareIds().join(",") };
  }
  if (path === "/my-roster") {
    // the roster stores player ids ("p-pll-003159"), not slugs; an empty roster still resolves — the
    // page has an empty state, and there is no reason to fetch a dataset to draw it
    return { ids: readRosterIds().join(",") };
  }
  return null;
}

/** The named-player set: /compare, /my-roster, /vs and /game ask for exactly these records. */
/** Apply a named-player set to page state; false when the body is not one. */
export function applyPlayerSet(slice: PlayerSetSlice): boolean {
  if (slice.route !== "/player-set") return false;
  playerSetMode = true;

  for (const p of slice.players) normalizePlayer(p);
  data = {
    meta: {
      generated: slice.generated,
      dataset: "Supabase",
      season: slice.meta?.season ?? "",
      sources: slice.meta?.sources ?? [],
    },
    leagues: slice.leagues,
    teams: slice.teams,
    players: slice.players,
    history: null as unknown as Dataset["history"],
  } as Dataset;

  for (const t of data.teams) {
    t.logo = assetUrl(t.logo);
    teamById.set(t.id, t);
    teamBySlug.set(t.slug, t);
  }
  for (const l of data.leagues) leagueById.set(l.id, l);
  for (const p of data.players) {
    playerById.set(p.id, p);
    playerBySlug.set(p.slug, p);
  }
  PLAYER_COUNT = slice.playerCount ?? 0;
  TEAM_COUNT = data.teams.length;
  SEASON_COUNT = data.players.reduce((n, p) => n + p.seasons.length, 0);
  CURRENT = slice.meta?.season ?? "";
  SEASON_RANGE = slice.span ?? ["", ""];
  return true;
}

/** Apply one page slice to page state; false when the body is not a page slice. */
export function applyPageSlice(slice: PageSlice): boolean {
  if (
    slice.route !== "/leagues" &&
    slice.route !== "/teams" &&
    slice.route !== "/scores" &&
    slice.route !== "/coaches" &&
    slice.route !== "/leaders" &&
    slice.route !== "/league" &&
    slice.route !== "/team" &&
    slice.route !== "/history" &&
    slice.route !== "/origins" &&
    slice.route !== "/home"
  ) {
    return false;
  }

  data = {
    meta: {
      generated: (slice as { generated?: string }).generated ?? "",
      dataset: "Supabase",
      season: "",
      sources: [],
    },
    leagues: (slice.route === "/league"
      ? [slice.league]
      : slice.route === "/team"
        ? slice.league
          ? [slice.league]
          : []
        : slice.route === "/home"
          ? (slice as Extract<PageSlice, { route: "/home" }>).leagues
        : slice.route === "/history" || slice.route === "/origins" || slice.route === "/scores"
          ? []
          : (slice as Extract<PageSlice, { route: "/leagues" }>).leagues) as Dataset["leagues"],
    // the teams directory draws its own rows; they are the same shape the dataset holds
    teams: (slice.route === "/teams" || slice.route === "/coaches" || slice.route === "/scores"
      ? (slice as Extract<PageSlice, { route: "/teams" }>).teams
      : slice.route === "/league"
        ? (slice as Extract<PageSlice, { route: "/league" }>).teams
        : slice.route === "/home"
          ? (slice as Extract<PageSlice, { route: "/home" }>).teams
        : slice.route === "/origins"
          ? (slice as Extract<PageSlice, { route: "/origins" }>).teams
        : slice.route === "/history"
          ? (slice as Extract<PageSlice, { route: "/history" }>).teams
        : slice.route === "/team"
          ? // the club plus the opponents its schedule and series name, so `teamByName` still resolves
            [
              (slice as Extract<PageSlice, { route: "/team" }>).team,
              ...(slice as Extract<PageSlice, { route: "/team" }>).opponents,
            ]
          : []) as unknown as Dataset["teams"],
    players:
      slice.route === "/home"
        ? ((slice as Extract<PageSlice, { route: "/home" }>).spotlight as unknown as Dataset["players"])
        : slice.route === "/team"
        ? (slice as Extract<PageSlice, { route: "/team" }>).roster.map(
            (r) =>
              ({
                id: r.slug, slug: r.slug, name: r.name,
                firstName: r.name.split(" ")[0] ?? "",
                lastName: r.name.split(" ").slice(1).join(" "),
                position: r.position, positionName: r.positionName,
                teamId: (slice as Extract<PageSlice, { route: "/team" }>).team.id,
                photo: r.photo ?? undefined, classYear: r.classYear, seasons: [],
              }) as unknown as Dataset["players"][number],
          )
        : [],
  } as Dataset;
  if (slice.route === "/team") (data as any).history = slice.history;
  if (slice.route === "/home") {
    const home = slice as Extract<PageSlice, { route: "/home" }>;
    homeLeaders = home.leaders;
    sliceSpotlight = home.spotlight as unknown as Player[];
    sliceFeatured = (home.featured as unknown as Player[]) ?? [];
    for (const p of home.spotlight as unknown as Player[]) normalizePlayer(p);
    (data as any).history = home.history;
    data.meta.generated = home.generated || data.meta.generated;
    data.meta.season = home.season || data.meta.season;
    if (home.meta?.sources?.length) data.meta.sources = home.meta.sources;
  }
  if (slice.route === "/origins") {
    const o = slice as Extract<PageSlice, { route: "/origins" }>;
    data.meta.generated = o.generated || data.meta.generated;
    data.meta.season = o.meta?.season ?? "";
    if (o.meta?.sources?.length) data.meta.sources = o.meta.sources;
    setOriginsRows(o.origins);
  }
  if (slice.route === "/history") {
    (data as any).history = slice.history;
    // names the record books print, resolved against the players table
    for (const p of (slice as Extract<PageSlice, { route: "/history" }>).players) {
      slicePlayers.set(p.key, { slug: p.slug, name: p.name } as unknown as Player);
    }
    SEASON_RANGE = (slice as Extract<PageSlice, { route: "/history" }>).span;
    data.meta.generated = (slice as Extract<PageSlice, { route: "/history" }>).generated || data.meta.generated;
    const meta = (slice as Extract<PageSlice, { route: "/history" }>).meta;
    data.meta.season = meta?.season ?? "";
    if (meta?.sources?.length) data.meta.sources = meta.sources;
  }
  for (const l of data.leagues) leagueById.set(l.id, l);
  for (const t of data.teams) {
    t.logo = assetUrl(t.logo);
    teamById.set(t.id, t);
    teamBySlug.set(t.slug, t);
  }

  PLAYER_COUNT =
    slice.route === "/leagues"
      ? (slice as Extract<PageSlice, { route: "/leagues" }>).totalPlayers
      : slice.route === "/league"
        ? (slice as Extract<PageSlice, { route: "/league" }>).players
        : slice.route === "/team"
          ? (slice as Extract<PageSlice, { route: "/team" }>).playerCount
          : slice.route === "/scores"
            ? (slice as Extract<PageSlice, { route: "/scores" }>).playerCount
          : slice.route === "/history"
            ? (slice as Extract<PageSlice, { route: "/history" }>).playerCount
            : slice.route === "/origins"
              ? (slice as Extract<PageSlice, { route: "/origins" }>).playerCount
              : slice.route === "/home"
                ? (slice as Extract<PageSlice, { route: "/home" }>).playerCount
                : 0;
  TEAM_COUNT = slice.route === "/league" ? (slice as Extract<PageSlice, { route: "/league" }>).teams.length : 0;
  if (slice.route === "/home") {
    const home = slice as Extract<PageSlice, { route: "/home" }>;
    TEAM_COUNT = home.teams.length;
    SEASON_COUNT = home.seasonCount;
  }
  SEASON_COUNT = slice.route === "/home" ? (slice as Extract<PageSlice, { route: "/home" }>).seasonCount : SEASON_COUNT;
  CURRENT = slice.route === "/league" ? (slice as Extract<PageSlice, { route: "/league" }>).rows[0]?.season ?? "" : "";
  SEASON_RANGE =
    slice.route === "/league" ||
    slice.route === "/team" ||
    slice.route === "/history" ||
    slice.route === "/origins" ||
    slice.route === "/scores" ||
    slice.route === "/home"
      ? (slice as Extract<PageSlice, { route: "/league" }>).span
      : ["", ""];
  if (slice.route === "/league" || slice.route === "/team" || slice.route === "/scores") {
    const meta = (slice as Extract<PageSlice, { route: "/team" }>).meta;
    data.meta.generated = meta?.generated ?? data.meta.generated;
    data.meta.season = meta?.season ?? "";
    if (meta?.sources?.length) data.meta.sources = meta.sources;
  }
  setPageSlice(slice);
  return true;
}

function listSlice(): boolean {
  if (typeof window === "undefined" || forceWire()) return false;
  return /^\/players\/?$/.test(window.location.pathname);
}

/** True when this page was filled from the named-player endpoint rather than a page slice. */
let playerSetMode = false;
export const playerSetActive = () => playerSetMode;

/**
 * What this page is asking for, in the order the routes are tried.
 *
 * A plan names the endpoint URL it reads — which is also its cache key — how to fetch it, and how to
 * paint from the body. Keeping fetch and paint apart is what lets a stored copy paint the page and
 * the same code path paint it again from the network, so the cache cannot drift from the loader. Two
 * plans exist only for `/vs` and `/game`: they read the team-set endpoint and fall back to the
 * named-player endpoint when it has nothing to say.
 */
export type RequestPlan = {
  key: string;
  fetch: () => Promise<string>;
  apply: (text: string) => boolean;
};

/**
 * How long one slice request may hang before the page gives up on it.
 *
 * A database request that never settles is the worst failure there is: the browser keeps the
 * skeleton up forever and the visitor reads that as a dead page. Eight seconds is past a cold
 * function (~1-2 s) and past a slow query, and short enough that a Retry is still worth offering.
 */
const SLICE_TIMEOUT_MS = 8000;

/**
 * Fetch one slice, with a deadline and one retry for a failure that might actually be transient.
 *
 * The retry is deliberately narrow. A 4xx is the request's own fault and asking again earns the same
 * answer, so it fails immediately. A **timeout** now gets exactly one more try: cold page functions
 * were measured at 17–19 s, so the first 8 s budget can expire while the database is still working,
 * and one more wait is cheaper than a dead page. A 5xx/429 and a dropped connection get the same
 * single retry.
 */
async function fetchSliceText(url: string): Promise<string> {
  let lastError: unknown = null;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), SLICE_TIMEOUT_MS);
    try {
      const res = await fetch(url, { signal: ctl.signal });
      if (res.ok) return await res.text();
      const err = new Error(`${url} answered ${res.status}`);
      if (res.status < 500 && res.status !== 429) throw err;
      lastError = err;
    } catch (err) {
      if (ctl.signal.aborted) {
        lastError = new Error(`${url} did not answer within ${SLICE_TIMEOUT_MS / 1000}s`);
      } else if (err instanceof Error && /answered 4\d\d/.test(err.message)) {
        // the request itself is wrong: a second attempt cannot fix it
        throw err;
      } else {
        lastError = err;
      }
    } finally {
      clearTimeout(timer);
    }
    if (attempt === 0) await new Promise((done) => setTimeout(done, 400));
  }
  throw lastError ?? new Error(`${url} failed`);
}

function plan(url: string, apply: (body: unknown) => boolean): RequestPlan {
  return {
    key: url,
    fetch: () => fetchSliceText(url),
    apply: (text: string) => {
      try {
        return apply(JSON.parse(text));
      } catch {
        return false;
      }
    },
  };
}

function playerPlan(base: string, slug: string): RequestPlan {
  // No second chance behind this one: the wire build is gone from the deploy, so a redirect on
  // failure lands on a page with no data source. The failure goes back to the boot error screen,
  // which offers a retry of this same request.
  return plan(`${base}data/player?slug=${encodeURIComponent(slug)}`, (body) => {
    const slice = body as PlayerSlice;
    if (!slice || !slice.player) return false;
    applyPlayerSlice(slice);
    return true;
  });
}

/** The slices this URL needs, best candidate first. Empty when the route has no slice at all. */
export function requestPlans(): RequestPlan[] {
  if (typeof window === "undefined") return [];
  const base = import.meta.env.BASE_URL;
  const slug = sliceSlug();
  if (slug) return [playerPlan(base, slug)];

  const plans: RequestPlan[] = [];
  const page = pageRoute();
  if (page) {
    const qs = new URLSearchParams({ path: page.route, ...page.query });
    plans.push(plan(`${base}data/page?${qs}`, (body) => applyPageSlice(body as PageSlice)));
  }
  if (forceWire()) return plans;
  const pair = teamSetSlugs();
  if (pair) {
    const qs = new URLSearchParams({ path: "/team-set", slugs: pair.join(",") });
    plans.push(plan(`${base}data/page?${qs}`, (body) => applyTeamSet(body as TeamSetSlice)));
  }
  const set = playerSetKeys();
  if (set) {
    const qs = new URLSearchParams({ path: "/player-set", ...(set as Record<string, string>) });
    plans.push(plan(`${base}data/page?${qs}`, (body) => applyPlayerSet(body as PlayerSetSlice)));
  }
  return plans;
}

export async function loadDataset(): Promise<void> {
  const plans = requestPlans();
  if (plans.length) {
    let lastError: unknown = null;
    for (const candidate of plans) {
      try {
        const text = await candidate.fetch();
        if (candidate.apply(text)) return;
      } catch (err) {
        lastError = err;
      }
    }
    // every plan answered nothing useful: an error on the /player route is a real error, and the
    // others fall through to the "no data source" message below
    if (lastError) throw lastError;
  }

  if (listSlice()) {
    // the table asks the database for its page; there is no dataset to load at all
    enableListMode();
    PLAYER_COUNT = 0;
    TEAM_COUNT = 0;
    SEASON_COUNT = 0;
    CURRENT = "";
    SEASON_RANGE = ["", ""];
    return;
  }
  // Nothing reads a dataset file any more: every route asks the API for the slice it draws, and the
  // two files are no longer deployed. Reaching here means a route was added without a slice.
  throw new Error(
    "This page has no data source: it is not one of the routes the API serves, and the dataset file " +
      "is no longer deployed.",
  );

  for (const p of data.players) {
    normalizePlayer(p);
    playerById.set(p.id, p);
    playerBySlug.set(p.slug, p);
  }
  for (const t of data.teams) {
    t.logo = assetUrl(t.logo);
    teamById.set(t.id, t);
    teamBySlug.set(t.slug, t);
  }
  for (const l of data.leagues) leagueById.set(l.id, l);

  PLAYER_COUNT = data.players.length;
  TEAM_COUNT = data.teams.length;
  SEASON_COUNT = data.players.reduce((n, p) => n + p.seasons.length, 0);
  CURRENT = data.meta.season;

  const years = data.players.flatMap((p) => p.seasons.map((s) => Number(s.season))).filter(Boolean);
  SEASON_RANGE = years.length ? [String(Math.min(...years)), String(Math.max(...years))] : ["", ""];
}

/**
 * Fetch one player's slice for a client-side navigation and merge its players, teams and leagues
 * into the lookups the profile reads.
 *
 * The boot only asks for the slice of the URL the document opened on. Every later move is a push,
 * so without this a click from /players landed on `playerBySlug.get(slug) === undefined` and the
 * profile rendered "Player not found" — while the same URL worked when loaded directly.
 */
export async function loadPlayerBySlug(slug: string): Promise<Player | null> {
  const base = import.meta.env.BASE_URL;
  const text = await fetchSliceText(`${base}data/player?slug=${encodeURIComponent(slug)}`);
  let slice: PlayerSlice;
  try {
    slice = JSON.parse(text) as PlayerSlice;
  } catch {
    return null;
  }
  if (!slice?.player) return null;
  const players = [slice.player, ...(slice.mates ?? []), ...(slice.similar ?? []).map((s) => s.player)];
  for (const p of players) normalizePlayer(p);
  for (const p of players) {
    playerById.set(p.id, p);
    playerBySlug.set(p.slug, p);
  }
  for (const t of slice.teams ?? []) {
    t.logo = assetUrl(t.logo);
    teamById.set(t.id, t);
    teamBySlug.set(t.slug, t);
  }
  for (const l of slice.leagues ?? []) leagueById.set(l.id, l);
  playerBySlug.set(slug, slice.player);
  return slice.player;
}

/**
 * One route, answered by Postgres: the page's player, the teams and leagues its lookups need, and
 * the three blocks (peers, similarity, teammates) already computed server-side. `data.players` is
 * only ever these players, so nothing here may fall back to scanning it — see src/lib/slice.ts.
 */
/** Apply one player slice to page state. */
export function applyPlayerSlice(slice: PlayerSlice): void {
  const players = [slice.player, ...slice.mates, ...slice.similar.map((s) => s.player)];
  for (const p of players) normalizePlayer(p);
  const seen = new Set<string>();
  data = {
    meta: {
      generated: slice.generated.slice(0, 10),
      dataset: "Supabase",
      season: String(
        Math.max(...slice.player.seasons.map((s) => Number(s.season) || 0)),
      ),
      sources: [],
    },
    leagues: slice.leagues,
    teams: slice.teams,
    players,
    history: slice.history as Dataset["history"],
  } as Dataset;

  for (const p of players) {
    if (seen.has(p.slug)) continue;
    seen.add(p.slug);
    playerById.set(p.id, p);
    playerBySlug.set(p.slug, p);
  }
  for (const t of data.teams) {
    t.logo = assetUrl(t.logo);
    teamById.set(t.id, t);
    teamBySlug.set(t.slug, t);
  }
  for (const l of data.leagues) leagueById.set(l.id, l);

  const requested = sliceSlug();
  if (requested && slice.meta?.playerAliases?.[requested] === slice.player.slug) {
    playerBySlug.set(requested, slice.player);
  }
  setSlice(slice);

  // the footer quotes the whole dataset, not this one player: the slice carries the true totals so a
  // database-backed page never prints "247 players" where the wire prints 26,234
  PLAYER_COUNT = slice.playerCount ?? data.players.length;
  TEAM_COUNT = data.teams.length;
  SEASON_COUNT = data.players.reduce((n, p) => n + p.seasons.length, 0);
  CURRENT = slice.meta?.season ?? data.meta.season;
  if (slice.meta?.sources?.length) data.meta.sources = slice.meta.sources;
  const span = slice.span;
  const years = slice.player.seasons.map((s) => Number(s.season)).filter(Boolean);
  SEASON_RANGE = span && span[0]
    ? span
    : years.length
      ? [String(Math.min(...years)), String(Math.max(...years))]
      : ["", ""];
}

/** The writer and the CMS store asset paths relative to the deploy root ("players/pll/x.webp").
 *  A detail route such as /player/cj-kirst has a directory base, so a bare relative src resolves
 *  against that directory and asks for /player/players/… (404). Resolve every dataset asset path
 *  against the site root once, at ingest. */
export function assetUrl(path?: string): string | undefined {
  if (!path) return undefined;
  if (/^(?:[a-z]+:)?\/\//i.test(path) || /^(?:data|blob):/i.test(path) || path.startsWith("/")) return path;
  return `/${path.replace(/^\.\//, "")}`;
}

/** The writer omits empty fields; restore the shape the UI expects, once. */
function normalizePlayer(p: Player) {
  p.photo = assetUrl(p.photo) ?? "";
  p.awards ??= [];
  p.rankings ??= [];
  p.strengths ??= [];
  p.games ??= [];
  p.scouting ??= { report: "", author: "", date: "", grades: {} };
  p.birthplace ??= { city: "", state: "", country: "" };
  p.bio ??= "";
  p.highSchool ??= "";
  p.hand ??= "";
  p.dob ??= "";
  p.classYear ??= null;
  p.jersey ??= 0;
  p.heightIn ??= 0;
  p.weightLb ??= 0;
  p.experience ??= 0;
  p.commit ??= null;
  p.draft ??= null;
  p.photo ??= "";
}

export const POLL_LABELS: Record<string, string> = {
  committee: "Committee",
  rpi: "RPI",
  usila: "Coaches",
};

export const positionLabel: Record<string, string> = {
  A: "Attack",
  M: "Midfield",
  D: "Defense",
  G: "Goalie",
  FO: "Faceoff",
  LSM: "LSM",
  F: "Forward",
  T: "Transition",
  R: "Runner",       // a box skater whose feed does not publish a position
};

/** Every position code we can render, in the order a filter row should read. */
export const positionOrder = ["A", "F", "T", "M", "D", "R", "LSM", "FO", "G"] as const;

export const teamOf = (p: Player): Team | undefined => teamById.get(p.teamId);
export const leagueOf = (p: Player): League | undefined => leagueById.get(p.leagueId);
export const leagueFor = (id: string): League | undefined => leagueById.get(id);
export const teamName = (id: string) => teamById.get(id)?.shortName ?? "—";

export const initials = (name: string) =>
  name
    .split(" ")
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();

export const fmtHeight = (inches: number) =>
  inches > 0 ? `${Math.floor(inches / 12)}'${inches % 12}"` : "—";

export const ageOf = (dob: string) => {
  if (!dob) return null;
  const d = new Date(dob);
  if (Number.isNaN(d.getTime())) return null;
  const now = new Date(data.meta.generated);
  let age = now.getFullYear() - d.getFullYear();
  const m = now.getMonth() - d.getMonth();
  if (m < 0 || (m === 0 && now.getDate() < d.getDate())) age--;
  return age;
};

export const fmtDate = (iso: string) =>
  new Date(iso + (iso.length === 10 ? "T12:00:00" : "")).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: "numeric",
  });

const EMPTY_SEASON: SeasonRow = {
  season: "", teamId: "", leagueId: "", type: "", gp: 0, gs: 0, g: 0, a: 0, pts: 0, sh: 0, gb: 0,
  to: 0, ct: 0, foW: 0, foA: 0, pen: 0, min: 0, ga: 0, sv: 0, w: 0, l: 0,
};

/** The newest season row; a zero row when a player has none, so printing a stat is always safe. */
export const currentSeason = (p: Player): SeasonRow =>
  p.seasons.length ? p.seasons[p.seasons.length - 1] : EMPTY_SEASON;

export function careerTotals(p: Player): CareerTotals {
  const sum = (k: keyof SeasonRow) =>
    p.seasons.reduce((n, s) => n + (Number(s[k]) || 0), 0);
  const gp = sum("gp");
  const g = sum("g");
  const a = sum("a");
  const sv = sum("sv");
  const ga = sum("ga");
  const min = sum("min");
  const foW = sum("foW");
  const foA = sum("foA");
  return {
    gp,
    g,
    a,
    pts: g + a,
    sh: sum("sh"),
    gb: sum("gb"),
    to: sum("to"),
    ct: sum("ct"),
    pen: sum("pen"),
    sv,
    ga,
    min,
    foW,
    foA,
    w: sum("w"),
    l: sum("l"),
    gaa: weightedRate(p.seasons, "gaa", min ? (ga * 60) / min : 0),
    svp: weightedRate(p.seasons, "svp", sv + ga ? sv / (sv + ga) : 0),
    fop: foA ? foW / foA : 0,
    ppg: gp ? (g + a) / gp : 0,
  };
}

/** Box-league feeds publish GAA/SV% instead of raw minutes/saves. */
function weightedRate(rows: { gp: number; gaa?: number | null; svp?: number | null }[], key: "gaa" | "svp", fallback: number) {
  const published = rows.filter((s) => typeof s[key] === "number" && (s[key] as number) > 0);
  if (!published.length) return fallback;
  const weight = published.reduce((n, s) => n + Math.max(1, s.gp || 0), 0);
  return published.reduce((n, s) => n + (s[key] as number) * Math.max(1, s.gp || 0), 0) / weight;
}

export function seasonTotals(rows: SeasonRow[]) {
  const sum = (k: keyof SeasonRow) => rows.reduce((n, s) => n + (Number(s[k]) || 0), 0);
  const gp = sum("gp");
  const g = sum("g");
  const a = sum("a");
  const sv = sum("sv");
  const ga = sum("ga");
  const min = sum("min");
  return {
    gp,
    g,
    a,
    pts: g + a,
    sh: sum("sh"),
    gb: sum("gb"),
    to: sum("to"),
    ct: sum("ct"),
    foW: sum("foW"),
    foA: sum("foA"),
    pen: sum("pen"),
    sv,
    ga,
    min,
    w: sum("w"),
    l: sum("l"),
    gaa: weightedRate(rows, "gaa", min ? (ga * 60) / min : 0),
    svp: weightedRate(rows, "svp", sv + ga ? sv / (sv + ga) : 0),
    fop: sum("foA") ? sum("foW") / sum("foA") : 0,
    ppg: gp ? (g + a) / gp : 0,
  };
}

/* ------------------------------ game logs ---------------------------------- */

let gamesPromise: Promise<Record<string, GameRow[]>> | null = null;

/** Game logs ship separately (~1.3 MB) so the main payload stays lean. */
export function loadGames(): Promise<Record<string, GameRow[]>> {
  // the game log lives in the database (player_games) and arrives with the player slice; there is no
  // file to fetch, so a caller that reaches this gets nothing and says so
  return Promise.resolve({});
}

export function rosterOf(teamId: string) {
  // any season with the club counts: a player who moved keeps their history on every
  // team they actually played for, not just the one they finished on
  return data.players
    .filter((p) => p.teamId === teamId || p.seasons.some((s) => s.teamId === teamId))
    .sort((a, b) => (careerTotals(b).pts || 0) - (careerTotals(a).pts || 0));
}

let sliceFeatured: Player[] | null = null;
let sliceSpotlight: Player[] | null = null;
type HomeLeader = {
  slug: string; name: string; position: string; positionName: string; photo: string | null;
  teamId: string; classYear?: number | null; gp?: number; value: number;
};
let homeLeaders: Record<string, HomeLeader[]> | null = null;

export function leaderboard(leagueId: string, stat: "pts" | "g" | "a" | "gb" | "ct" | "svp", limit = 10) {
  // the home page's slice carries the top six of every competition already ranked
  const supplied = homeLeaders?.[`${leagueId}|${stat}`];
  if (supplied) {
    return supplied.slice(0, limit).map((r) => ({
      player: {
        id: r.slug, slug: r.slug, name: r.name, firstName: r.name.split(" ")[0] ?? "",
        lastName: r.name.split(" ").slice(1).join(" "), position: r.position,
        positionName: r.positionName, teamId: r.teamId, photo: r.photo ?? undefined,
        classYear: r.classYear ?? null, seasons: [],
      } as unknown as Player,
      value: r.value,
      season: { gp: r.gp ?? 0, pts: r.value } as unknown as SeasonRow,
    }));
  }
  return data.players
    .filter((p) => p.leagueId === leagueId)
    .map((p) => {
      const s = currentSeason(p);
      const val =
        stat === "svp"
          ? s.sv + s.ga > 0
            ? s.sv / (s.sv + s.ga)
            : 0
          : (s[stat] as number) || 0;
      return { player: p, value: val, season: s };
    })
    .filter((r) => r.season.gp >= 5 && (stat === "svp" ? r.season.sv > 20 : true))
    .sort((a, b) => b.value - a.value)
    .slice(0, limit);
}

/* --------------------------------- search ---------------------------------- */

/**
 * Punctuation-insensitive search key. Nobody types the apostrophe, so it has to
 * disappear rather than become a separator: "O'Neill" → "oneill" (not "o neill"),
 * while "St. Mary's" → "st marys" because a period separates words.
 */
export function searchKey(s: string): string {
  return (s ?? "")
    .toLowerCase()
    .replace(/[’'`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

const words = (s: string) => searchKey(s).split(" ").filter(Boolean);

/** Every token of the query prefixes some word of the text ("cj kirst" ⇄ "C.J. Kirst"). */
function prefixesAll(textWords: string[], query: string[]): boolean {
  return query.length > 0 && query.every((q) => textWords.some((w) => w.startsWith(q)));
}

type SearchRow = { p: Player; name: string; nameWords: string[]; teamWords: string[]; schoolWords: string[] };

let searchRows: SearchRow[] | null = null;
let searchRowById: Map<string, SearchRow> | null = null;

/** Built once on the first keystroke — 21,943 keys is too much to rebuild per letter. */
function searchIndex(): SearchRow[] {
  if (searchRows) return searchRows;
  searchRows = data.players.map((p) => ({
    p,
    name: searchKey(p.name),
    nameWords: words(p.name),
    teamWords: words(teamOf(p)?.name ?? ""),
    schoolWords: words(p.highSchool ?? ""),
  }));
  searchRowById = new Map(searchRows.map((r) => [r.p.id, r]));
  return searchRows;
}

/** Tokenise once for a filter that runs over the whole table. */
export const searchTokens = (q: string): string[] => words(q);

/** Does this player match the typed query at all? Used by the table's name box. */
export function playerMatchesQuery(player: Player, q: string | string[]): boolean {
  const query = typeof q === "string" ? words(q) : q;
  if (!query.length) return true;
  searchIndex();
  const row = searchRowById?.get(player.id);
  if (!row) return false;
  // checked per field rather than merged into one array: this runs 21,943 times per
  // keystroke and the spread was allocating an array each time
  return query.every(
    (t) =>
      row.nameWords.some((w) => w.startsWith(t)) ||
      row.teamWords.some((w) => w.startsWith(t)) ||
      row.schoolWords.some((w) => w.startsWith(t)),
  );
}

export function searchPlayers(q: string, limit = 8): Player[] {
  const query = words(q);
  if (!query.length) return [];
  const needle = query.join(" ");
  const scored: { p: Player; score: number }[] = [];
  for (const row of searchIndex()) {
    let score = 0;
    if (row.name === needle) score = 1000;
    else if (row.name.startsWith(needle)) score = 900;
    else if (prefixesAll(row.nameWords, query)) score = 800;
    // initials typed with spaces: "c j kirst" ⇄ "C.J. Kirst"
    else if (row.name.replace(/ /g, "").startsWith(needle.replace(/ /g, ""))) score = 750;
    else if (row.name.includes(needle)) score = 700;
    else if (prefixesAll(row.teamWords, query)) score = 300;
    else if (prefixesAll(row.schoolWords, query)) score = 100;
    if (score) scored.push({ p: row.p, score });
  }
  // a name query must not be padded out with club and school matches: "teat" is
  // not "Penn State", and a five-name answer beats a five-name answer plus noise
  const hasNameHit = scored.some((r) => r.score >= 700);
  return (hasNameHit ? scored.filter((r) => r.score >= 700) : scored)
    .sort((a, b) => b.score - a.score || a.p.name.localeCompare(b.p.name))
    .slice(0, limit)
    .map((r) => r.p);
}

/* ----------------------------- suggested players ---------------------------- */

const peakPts = (p: Player, leagueId?: string) => {
  const rows = leagueId ? p.seasons.filter((s) => s.leagueId === leagueId) : p.seasons;
  return rows.reduce((best, s) => Math.max(best, s.pts ?? 0), 0);
};
const totalGp = (p: Player) => p.seasons.reduce((n, s) => n + (s.gp ?? 0), 0);

/** The season a player is best known for — scoped to a competition when one is given. */
/**
 * The season a player is best known for, reduced to what the labels print — the hero strip and the
 * palette quote a points/season pair, not the whole row.
 */
export function peakLine(p: Player, leagueId?: string): { season: string; pts: number } | null {
  const best = peakSeason(p, leagueId);
  return best ? { season: best.season, pts: best.pts ?? 0 } : null;
}

export function peakSeason(p: Player, leagueId?: string): SeasonRow | null {
  const rows = leagueId ? p.seasons.filter((s) => s.leagueId === leagueId) : p.seasons;
  if (!rows.length) return null;
  return rows.reduce((best, s) => ((s.pts ?? 0) > (best.pts ?? 0) ? s : best), rows[0]);
}

const notableCache = new Map<string, Player[]>();

/**
 * The players a surface can offer as a starting point. Ranked on peak season, not
 * career totals (several older D1 seasons carry no stat rows), gated on a real
 * sample, and headshot-preferred so a strip of faces is actually faces.
 */
export function notablePlayers(
  n = 5,
  plan: [string, number][] = [["ncaa-d1", 2], ["pll", 2], ["nf-nll", 1], ["mcla", 1]],
): Player[] {
  const key = `${n}|${plan.map(([l, w]) => `${l}:${w}`).join(",")}`;
  const cached = notableCache.get(key);
  if (cached) return cached;

  const picks: Player[] = [];
  const seen = new Set<string>();
  if (sliceSpotlight?.length) {
    const picked = sliceSpotlight.slice(0, n);
    notableCache.set(key, picked);
    return picked;
  }
  const take = (pool: Player[], want: number) => {
    const withPhoto = pool.filter((p) => p.photo);
    const chosen = (withPhoto.length >= want ? withPhoto : pool).slice(0, want);
    for (const p of chosen) {
      if (seen.has(p.id) || picks.length >= n) continue;
      seen.add(p.id);
      picks.push(p);
    }
  };

  for (const [leagueId, want] of plan) {
    if (picks.length >= n) break;
    // rank and gate inside the competition itself: a 129-point junior box summer is
    // not a "leading D1 scorer", however good the player turns out to be
    const gpIn = (p: Player) => p.seasons.reduce((t, s) => t + (s.leagueId === leagueId ? s.gp ?? 0 : 0), 0);
    take(
      data.players
        .filter((p) => p.leagueId === leagueId && gpIn(p) >= 12 && peakPts(p, leagueId) > 0)
        .sort((a, b) => peakPts(b, leagueId) - peakPts(a, leagueId)),
      want,
    );
  }
  if (picks.length < n) {
    take(
      data.players.filter((p) => totalGp(p) >= 12 && peakPts(p) > 0).sort((a, b) => peakPts(b) - peakPts(a)),
      n - picks.length,
    );
  }

  const out = picks.slice(0, n);
  notableCache.set(key, out);
  return out;
}

export function similarPlayers(p: Player, n = 4): Player[] {
  const c = careerTotals(p);
  return data.players
    .filter((o) => o.id !== p.id)
    .map((o) => {
      const oc = careerTotals(o);
      const pos = o.position === p.position ? 0 : 26;
      const lg = o.leagueId === p.leagueId ? 0 : 10;
      const pts = Math.abs((oc.ppg || 0) - (c.ppg || 0)) * 9;
      const gb = Math.abs((oc.gb / Math.max(1, oc.gp)) - (c.gb / Math.max(1, c.gp))) * 2.2;
      const h = Math.abs(o.heightIn - p.heightIn) * 1.4;
      return { o, d: pos + lg + pts + gb + h };
    })
    .sort((a, b) => a.d - b.d)
    .slice(0, n)
    .map((r) => r.o);
}

/** All-America selections from the USILA archive, matched on name plus program. */
type AaSel = { year: number; tier: string; division: string; teamId?: string | null; school: string };
let aaIndex: Map<string, AaSel[]> | null = null;

export function allAmericansFor(player: Player): { year: number; tier: string; division: string }[] {
  if (!aaIndex) {
    aaIndex = new Map();
    for (const block of data.history?.allAmericans ?? []) {
      for (const group of block.teams) {
        for (const sel of group.players) {
          const key = sel.name.toLowerCase().replace(/[^a-z]/g, "");
          const list = aaIndex.get(key) ?? [];
          list.push({ year: block.year, tier: group.team, division: block.division, teamId: sel.teamId, school: sel.school });
          aaIndex.set(key, list);
        }
      }
    }
  }
  const key = player.name.toLowerCase().replace(/[^a-z]/g, "");
  const norm = (s?: string) => (s ?? "").toLowerCase().replace(/[^a-z]/g, "");
  // the honour belongs to the program he won it at, not the one he finished on: a
  // 2023 All-American who transferred in 2025 still played that 2023 season there
  const career = new Set<string>([player.teamId, ...player.seasons.map((s) => s.teamId)]);
  const mine = [...career]
    .flatMap((id) => {
      const t = teamById.get(id);
      return t ? [norm(t.name), norm(t.shortName)] : [];
    })
    .filter(Boolean);

  return (aaIndex.get(key) ?? [])
    .filter((sel) => {
      if (sel.teamId) return career.has(sel.teamId);
      // selections the PDF could not link to a program: require the school text to agree
      const school = norm(sel.school);
      return Boolean(school) && mine.some((t) => school.includes(t) || t.includes(school));
    })
    .map(({ year, tier, division }) => ({ year, tier, division }));
}

/** Tewaaraton winners we can place on a profile (13 of the 25 ever awarded). */
let tewaaratonIndex: Map<string, { year: number; school: string }[]> | null = null;

export function tewaaratonFor(player: Player): { year: number; school: string }[] {
  if (!tewaaratonIndex) {
    tewaaratonIndex = new Map();
    for (const w of data.history?.tewaaraton ?? []) {
      const key = nameKey(w.player);
      if (!key) continue;
      const list = tewaaratonIndex.get(key) ?? [];
      list.push({ year: w.year, school: w.school });
      tewaaratonIndex.set(key, list);
    }
  }
  return tewaaratonIndex.get(nameKey(player.name)) ?? [];
}

export function pctRank(value: number, pool: number[]): number {
  if (!pool.length) return 0;
  const below = pool.filter((v) => v < value).length;
  return Math.round((below / pool.length) * 100);
}

export function statPool(position: Position | string, key: "ppg" | "gbpg" | "ctpg"): number[] {
  return data.players
    .filter((p) => p.position === position)
    .map((p) => {
      const c = careerTotals(p);
      if (key === "ppg") return c.ppg;
      if (key === "gbpg") return c.gb / Math.max(1, c.gp);
      return c.ct / Math.max(1, c.gp);
    });
}

export const teamLogo = (t?: Team) => (t ? t.colors : (["#0071e3", "#5ac8fa"] as [string, string]));

export function leagueTeams(leagueId: string) {
  return data.teams.filter((t) => t.leagueId === leagueId);
}

export function leaguePlayerCount(leagueId: string) {
  const supplied = (leagueById.get(leagueId) as { players?: number } | undefined)?.players;
  if (typeof supplied === "number") return supplied;
  return data.players.filter((p) => p.leagueId === leagueId).length;
}

/** Competitions that actually hold players, in the dataset's order. */
/** The home page's "players to know" strip, when the slice carries it. */
export function featuredPlayers(): Player[] {
  return sliceFeatured ?? [];
}

export function leaguesWithPlayers(): League[] {
  return data.leagues.filter((l) => leaguePlayerCount(l.id) > 0);
}

export function topLeaguesByLevel() {
  const groups = new Map<string, League[]>();
  for (const l of data.leagues) {
    const arr = groups.get(l.level) ?? [];
    arr.push(l);
    groups.set(l.level, arr);
  }
  return [...groups.entries()];
}

export function classYears(): number[] {
  return [...new Set(data.players.map((p) => p.classYear).filter((y): y is number => !!y))].sort();
}

export function statesList(): string[] {
  // a player with no recorded birthplace must not add a blank option to the filter
  return [...new Set(data.players.map((p) => p.birthplace.state).filter(Boolean))].sort();
}


/* ------------------------------------------------------------------ *
 * Derived views: teammates, recruiting origins, ratings
 * All memoised once — the dataset is ~17k players, never recompute per render.
 * ------------------------------------------------------------------ */

let rosterIndex: Map<string, Player[]> | null = null;

/** Built on first use — `data` is empty until loadDataset() resolves. */
function rosterByTeamSeason() {
  if (rosterIndex) return rosterIndex;
  const byKey = new Map<string, Player[]>();
  for (const p of data.players) {
    for (const s of p.seasons) {
      const key = `${s.teamId}|${s.season}`;
      const arr = byKey.get(key);
      if (arr) arr.push(p);
      else byKey.set(key, [p]);
    }
  }
  rosterIndex = byKey;
  return byKey;
}

const teammateIndex = new Map<string, Player[]>();

/** Everyone who shared a team-season with this player, best career first. */
export function teammatesOf(player: Player): Player[] {
  const cached = teammateIndex.get(player.id);
  if (cached) return cached;
  const seen = new Map<string, Player>();
  const index = rosterByTeamSeason();
  for (const s of player.seasons) {
    for (const mate of index.get(`${s.teamId}|${s.season}`) ?? []) {
      if (mate.id !== player.id && !seen.has(mate.id)) seen.set(mate.id, mate);
    }
  }
  const list = [...seen.values()].sort((a, b) => careerTotals(b).pts - careerTotals(a).pts);
  teammateIndex.set(player.id, list);
  return list;
}

export type OriginRow = { label: string; count: number };

const originCache = new Map<string, { schools: OriginRow[]; towns: OriginRow[] }>();

/** Top high schools and hometowns feeding a set of players. */
export function originsOf(players: Player[]) {
  const schools = new Map<string, number>();
  const towns = new Map<string, number>();
  for (const p of players) {
    const hs = (p.highSchool ?? "").trim();
    if (hs) schools.set(hs, (schools.get(hs) ?? 0) + 1);
    const town = [p.birthplace?.city, p.birthplace?.state].filter(Boolean).join(", ").trim();
    if (town) towns.set(town, (towns.get(town) ?? 0) + 1);
  }
  const top = (m: Map<string, number>, n = 6): OriginRow[] =>
    [...m.entries()]
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count || a.label.localeCompare(b.label))
      .slice(0, n);
  return { schools: top(schools), towns: top(towns) };
}

export function teamOrigins(teamId: string) {
  const key = `team:${teamId}`;
  if (!originCache.has(key)) originCache.set(key, originsOf(data.players.filter((p) => p.teamId === teamId)));
  return originCache.get(key)!;
}

export function leagueOrigins(leagueId: string) {
  const key = `league:${leagueId}`;
  if (!originCache.has(key)) originCache.set(key, originsOf(data.players.filter((p) => p.leagueId === leagueId)));
  return originCache.get(key)!;
}

/** Players from one high school or hometown, for the origins lists to link into search. */
export function playersFromSchool(school: string) {
  return data.players.filter((p) => p.highSchool === school).length;
}

export const ratedTeams = (leagueId: string) => {
  const league = leagueById.get(leagueId);
  if (!league?.ratings?.length) return [];
  return league.ratings
    .map((r) => ({ ...r, team: teamById.get(r.teamId) }))
    .filter((r) => r.team);
};


/** Team-level season totals rolled up from the roster + standings goals for/against. */
const teamStatCache = new Map<string, {
  gp: number; gpg: number; gapg: number; shotPct: number; foPct: number; savePct: number;
}>();

export function teamSeasonStats(teamId: string) {
  const cached = teamStatCache.get(teamId);
  if (cached) return cached;
  const roster = data.players.filter((p) => p.teamId === teamId);
  let gp = 0, g = 0, sh = 0, shotGoals = 0, sv = 0, ga = 0, foW = 0, foA = 0;
  for (const p of roster) {
    const s = currentSeason(p);
    gp = Math.max(gp, s.gp);
    g += s.g;
    if (s.sh != null) {
      sh += s.sh;
      shotGoals += s.g;
    }
    sv += s.sv;
    ga += s.ga;
    if (s.foW != null && s.foA != null) {
      foW += s.foW;
      foA += s.foA;
    }
  }
  const team = teamById.get(teamId);
  const played = team?.record ? team.record.w + team.record.l + team.record.t : 0;
  const out = {
    gp: gp || played,
    gpg: gp ? g / gp : 0,
    gapg: 0,
    shotPct: sh ? (shotGoals / sh) * 100 : 0,
    foPct: foA ? (foW / foA) * 100 : 0,
    savePct: sv + ga ? (sv / (sv + ga)) * 100 : 0,
  };
  const standingsRow = data.leagues
    .flatMap((l) => l.standings ?? [])
    .find((r) => r.teamId === teamId);
  if (standingsRow && standingsRow.w + standingsRow.l + standingsRow.t > 0) {
    const games = standingsRow.w + standingsRow.l + standingsRow.t;
    out.gapg = standingsRow.ga / games;
    out.gpg = standingsRow.gf / games;
  }
  teamStatCache.set(teamId, out);
  return out;
}


/** Game rows for one player, fetched on first use. `null` while loading. */
export function usePlayerGames(playerId: string): GameRow[] | null {
  // the slice already carries this player's log, so a database-backed load never fetches games.json
  const slice = sliceFor(sliceSlug() ?? "") as { games?: GameRow[] } | null;
  const [games, setGames] = useState<GameRow[] | null>(slice?.games ?? null);
  useEffect(() => {
    let alive = true;
    if (slice?.games) {
      setGames(slice.games);
      return () => {
        alive = false;
      };
    }
    setGames(null);
    loadGames().then((all) => {
      if (alive) setGames(all[playerId] ?? []);
    });
    return () => {
      alive = false;
    };
  }, [playerId, slice]);
  return games;
}


/** Single-game highs and recent form from a player's game rows. */
export function gameSummary(games: GameRow[]) {
  const n = games.length;
  const avg = (rows: GameRow[], f: (g: GameRow) => number) =>
    rows.length ? rows.reduce((s, g) => s + f(g), 0) / rows.length : 0;
  const max = (f: (g: GameRow) => number) => games.reduce((m, g) => Math.max(m, f(g)), 0);
  const pts = (g: GameRow) => g.g + g.a;

  const last5 = games.slice(-5);
  const best = games.reduce<GameRow | null>(
    (b, g) => (!b || pts(g) > pts(b) ? g : b),
    null
  );
  let streak = 0;
  for (let i = games.length - 1; i >= 0; i--) {
    if (pts(games[i]) > 0) streak++;
    else break;
  }
  return {
    games: n,
    last5: {
      gp: last5.length,
      pts: avg(last5, pts),
      g: avg(last5, (g) => g.g),
      a: avg(last5, (g) => g.a),
      sv: avg(last5, (g) => g.sv ?? 0),
      ga: avg(last5, (g) => g.ga ?? 0),
      shots: last5.reduce((n, g) => n + (g.sv ?? 0) + (g.ga ?? 0), 0),
    },
    highs: {
      g: max((g) => g.g),
      a: max((g) => g.a),
      pts: max(pts),
      gb: max((g) => g.gb),
      ct: max((g) => g.ct),
      sv: max((g) => g.sv ?? 0),
    },
    best: best
      ? { g: best.g, a: best.a, pts: pts(best), opponent: best.opponent, date: best.date }
      : null,
    streak,
    /** the last few results, newest last, for the form strip */
    form: games.slice(-8).map((g) => g.result),
  };
}
