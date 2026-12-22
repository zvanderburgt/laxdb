/** /data/player?slug=… — player and related cards from the latest refresh. */
import type { PlayerSlice } from "../../src/lib/slice";
import type { League, Player, SeasonRow, Team } from "../../src/lib/types";
import { peerRanks, peerGroupOf } from "../../src/lib/peers";
import { similarTo, type Similar } from "../../src/lib/similar";
import { rows, count, CACHE_HEADERS, databaseError } from "../lib/supabase";

// not /api/*: the admin API registers that wildcard and answers everything else "no such route"
export const config = { path: "/data/player" };

/* ------------------------------ player shaping ----------------------------- */
/* A pool member only needs enough to be drawn and to be scored: identity, and one row carrying his
 * career sums, because `careerTotals()` sums `seasons`. */

function careerRow(r: any): SeasonRow {
  return {
    season: "career",
    teamId: r.teamId,
    leagueId: r.leagueId,
    type: "career",
    gp: r.gp, g: r.g, a: r.a, pts: (r.g || 0) + (r.a || 0),
    sh: r.sh, gb: r.gb, to: r.to, ct: r.ct, pen: r.pen,
    sv: r.sv, ga: r.ga, min: r.min, foW: r.foW, foA: r.foA, w: r.w, l: r.l,
  } as unknown as SeasonRow;
}

function mini(r: any): Player {
  return {
    id: r.id,
    slug: r.slug,
    name: r.name,
    firstName: (r.name || "").split(" ")[0] ?? "",
    lastName: (r.name || "").split(" ").slice(1).join(" "),
    position: r.position,
    positionName: r.positionName,
    heightIn: r.heightIn,
    teamId: r.teamId,
    leagueId: r.leagueId,
    photo: r.photo,
    seasons: [careerRow(r)],
  } as unknown as Player;
}

/* ----------------------------------- data ---------------------------------- */

/**
 * A `slug=in.(…)` filter lives in the URL, and PostgREST answers a long one with 414 instead of rows.
 * Ask for the slugs in batches so no single request carries a league's worth of names.
 */
const SLUG_BATCH = 200;

async function bySlugs(
  table: string,
  column: string,
  select: string,
  slugs: string[],
  extra = "",
): Promise<any[]> {
  const batches: string[][] = [];
  for (let i = 0; i < slugs.length; i += SLUG_BATCH) batches.push(slugs.slice(i, i + SLUG_BATCH));

  const out: any[] = [];
  // a few batches in flight at once: MCLA's attackmen are seven of them, and in series that is the
  // slowest thing on the page
  const WAVE = 4;
  for (let i = 0; i < batches.length; i += WAVE) {
    const wave = batches.slice(i, i + WAVE).map((batch) =>
      rows<any>(
        `${table}?${column}=in.(${batch.map(encodeURIComponent).join(",")})&select=${select}${extra}`,
      ),
    );
    for (const part of await Promise.all(wave)) out.push(...part);
  }
  return out;
}

/** Postgres stores a season as an integer; the dataset — and every page — carries it as a string. */
const asSeason = (r: any) => ({ ...r, season: String(r.season) });

type Profile = Pick<PlayerSlice, "peers" | "counts"> & {
  mates: string[];
  similar: { slug: string; score: number }[];
};

async function related(profile: Profile) {
  // At most twelve distinct slugs. Restore the importer's ranking after the IN query.
  const slugs = [...new Set([...profile.mates, ...profile.similar.map((x) => x.slug)])];
  const cards = await bySlugs("player_career", "slug", "*", slugs);
  const players = new Map(cards.map((r) => [r.slug, mini(r)]));
  const mates = profile.mates.flatMap((slug) => players.get(slug) ?? []);
  const similar = profile.similar.flatMap(({ slug, score }) => {
    const player = players.get(slug);
    return player ? [{ player, score }] : [];
  });
  return { mates, similar, peers: profile.peers, counts: profile.counts };
}

async function playerContext() {
  type Context = { teams: Team[]; leagues: League[]; history: unknown; meta: any };
  const [saved] = await rows<{ body: Context }>("snapshots?key=eq.player-context&select=body&limit=1");
  if (saved) return saved.body;

  // Support deployments that have not run the new refresh yet.
  const [teams, leagues, history, meta] = await Promise.all([
    rows<Team>("teams?select=id,name,shortName,slug,leagueId,city,cityName,region,conference,colors,logo,pollRanks,elo,sos,franchise"),
    rows<League>("leagues?select=id,name,short,level,type,country,tier,strength,polls"),
    rows<{ body: unknown }>("snapshots?key=eq.history&select=body&limit=1"),
    rows<{ body: any }>("snapshots?key=eq.meta&select=body&limit=1"),
  ]);
  return { teams, leagues, history: history[0]?.body ?? null, meta: meta[0]?.body ?? null };
}

async function slice(slug: string) {
  const enc = encodeURIComponent(slug);
  // Only the related cards depend on another read. Start them as soon as their slugs arrive.
  const [[row], seasonRows, games, context, relatedCards] = await Promise.all([
    rows<any>(`players?slug=eq.${enc}&select=*&limit=1`),
    rows<any>(`seasons?playerSlug=eq.${enc}&select=*&order=ord`).then((list) => list.map(asSeason)),
    rows<any>(`player_games?playerSlug=eq.${enc}&select=date,opponent,result,g,a,gb,ct,sv,ga,foW,foA&order=ord`),
    playerContext(),
    rows<{ body: Profile }>(`snapshots?key=eq.profile:${enc}&select=body&limit=1`)
      .then(([snapshot]) => snapshot ? related(snapshot.body) : null),
  ]);
  if (!row) return null;
  const { teams, leagues, history, meta } = context;
  const cards = relatedCards ?? await computeRelated(row, seasonRows);
  const player = { ...row, seasons: seasonRows } as unknown as Player;
  const [totalPlayers, span] = await Promise.all([
    typeof meta?.playerCount === "number" ? Promise.resolve(meta.playerCount) : count("players"),
    Array.isArray(meta?.span) && meta.span.length === 2
      ? Promise.resolve([String(meta.span[0]), String(meta.span[1])] as [string, string])
      : rows<{ lo: number; hi: number }>("season_span?select=*").then(
          (s) => (s[0] ? [String(s[0].lo), String(s[0].hi)] : ["", ""]) as [string, string],
        ),
  ]);

  return {
    generated: meta?.generated ?? new Date().toISOString(),
    meta,
    playerCount: totalPlayers,
    span,
    player,
    ...cards,
    teams,
    leagues,
    history,
    games,
  };
}

// Compatibility for databases still serving the previous refresh or a rolled-back loader.
async function computeRelated(row: any, seasonRows: SeasonRow[]) {
  const player = { ...row, seasons: seasonRows } as Player;
  const slug = player.slug;
  const enc = encodeURIComponent(slug);
  const peerCodes = peerGroupOf(row.position);
  const group = groupOf(row.position);

  const [selfCareer, leagueCareer, pool] = await Promise.all([
    rows<any>(`player_career?slug=eq.${enc}&select=*&limit=1`),
    rows<any>(
      `player_career?leagueId=eq.${encodeURIComponent(row.leagueId)}` +
        `&position=in.(${peerCodes.map(encodeURIComponent).join(",")})&select=*&order=slug`,
    ),
    /* similarity — the position group's career sums, materialised by the loader into one snapshot:
     * the same rows this used to page through 17 requests at a time. */
    rows<any>(`snapshots?key=eq.${encodeURIComponent(`pool:career:${group}`)}&select=body&limit=1`),
  ]);

  // numeric, or "2026" and "2025" compare as text and the newest season is whichever row came first
  const latest = [...seasonRows].map((s) => s.season).sort((a, b) => Number(b) - Number(a))[0];

  /* peers and teammates both depend on `seasonRows`, so run them in parallel with each other. */
  const pairs = seasonRows.map((s) => ({ teamId: s.teamId, season: s.season }));

  const [leagueSeasonRows, mateCareer] = await Promise.all([
    latest !== undefined
      ? bySlugs(
          "seasons",
          "playerSlug",
          "playerSlug,season,teamId,leagueId,type,gp,g,sv,ga,pts",
          leagueCareer.map((c) => c.slug),
          `&season=eq.${latest}&order=playerSlug,ord`,
        ).then((list) => list.map(asSeason))
      : Promise.resolve([]),
    (async () => {
      // one round trip per club-season, all in flight together: thirteen in series cost more than
      // the rest of this handler put together
      const rosters = await Promise.all(
        pairs.map((p) =>
          rows<any>(
            `seasons?teamId=eq.${encodeURIComponent(p.teamId)}&season=eq.${p.season}` +
              `&select=playerSlug`,
          ),
        ),
      );
      const mateSlugs = new Set<string>();
      for (const roster of rosters) {
        for (const r of roster) if (r.playerSlug !== slug) mateSlugs.add(r.playerSlug);
      }
      return mateSlugs.size ? bySlugs("player_career", "slug", "*", [...mateSlugs]) : [];
    })(),
  ]);

  // first row per player wins: that is what the client's `.find()` does for a split season
  const seasonBySlug = new Map<string, any>();
  for (const s of leagueSeasonRows) if (!seasonBySlug.has(s.playerSlug)) seasonBySlug.set(s.playerSlug, s);
  const peerPool: Player[] = [];
  for (const c of leagueCareer) {
    const s = seasonBySlug.get(c.slug);
    if (!s) continue;
    peerPool.push({ ...mini(c), seasons: [s as unknown as SeasonRow] } as Player);
  }

  const groupPool = ((pool[0]?.body as any[]) ?? []).map(mini);
  // the player himself must be scored against the same career sums the pool uses
  const self = selfCareer[0] ? mini(selfCareer[0]) : player;

  // every mate, not a capped sample: the page prints the count in its heading
  const mates = mateCareer
    .map(mini)
    .sort((a, b) => (b.seasons[0]?.pts ?? 0) - (a.seasons[0]?.pts ?? 0));

  const similar: Similar[] = similarTo(self, 6, groupPool);
  const peers = peerRanks(player, peerPool);

  return {
    peers, similar, mates: mates.slice(0, 6),
    counts: {
      peerPool: peerPool.length,
      groupPool: groupPool.length,
      mates: mates.length,
    },
  };
}

/** The similarity groups are the client's: G, D(D/LSM), M(M/SSDM/F/T/R), A(A/F), FO. */
const GROUP_OF: Record<string, string> = {
  G: "G", D: "D", LSM: "D", M: "M", SSDM: "M", FO: "FO", A: "A", F: "A", T: "M", R: "M",
};

const groupOf = (position: string): string => GROUP_OF[position] ?? "M";

/* --------------------------------- handler -------------------------------- */

export default async function handler(req: Request): Promise<Response> {
  const slug = new URL(req.url).searchParams.get("slug");
  if (!slug) return new Response(JSON.stringify({ error: "slug required" }), { status: 400 });

  try {
    let body = await slice(slug);
    if (!body) {
      const [meta] = await rows<{ body: { playerAliases?: Record<string, string> } }>(
        "snapshots?key=eq.meta&select=body&limit=1",
      );
      const canonical = meta?.body?.playerAliases?.[slug];
      if (typeof canonical === "string") body = await slice(canonical);
    }
    if (!body) return new Response(JSON.stringify({ error: "not found" }), { status: 404 });
    // one query per slug per cache window, the pattern meta.ts already uses for the shell
    return new Response(JSON.stringify(body), { headers: CACHE_HEADERS });
  } catch (err) {
    return databaseError(err);
  }
}
