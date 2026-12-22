/** /data/players — PostgreSQL filters and sorts before returning at most 150 rows. */
import { searchKey } from "../../src/lib/data";
import { rows, pageWithCount, CACHE_HEADERS, databaseError } from "../lib/supabase";

export const config = { path: "/data/players" };

const LIMIT = 150;

const LIST_COLUMNS =
  "slug,id,name,position,positionName,teamId,leagueId,classYear,photo,state,city,highSchool,season,gp,g,a,pts,gb,sh,foW,foA,sv,ga,ppg";

const SORT_COLUMN: Record<string, string> = {
  name: "name",
  position: "position",
  team: "teamId",
  classYear: "classYear",
  gp: "gp",
  g: "g",
  a: "a",
  pts: "pts",
  gb: "gb",
  ppg: "ppg",
  shp: "shp",
  fop: "fop",
  svp: "svp",
};

type FacetsSnapshot = {
  universe: number;
  years: number[];
  states: string[];
  positionsByLeague: Record<string, string[]>;
};

type Row = {
  slug: string; id: string; name: string; position: string; positionName: string;
  teamId: string; leagueId: string; classYear: number | null; photo: string | null;
  state: string | null; highSchool: string | null;
  season: number | null; gp: number | null; g: number | null; a: number | null;
  pts: number | null; gb: number | null; sh: number | null;
  foW: number | null; foA: number | null; sv: number | null; ga: number | null;
  ppg: number | null;
};

const words = (s: string | null | undefined) => searchKey(s ?? "").split(" ").filter(Boolean);

export default async function handler(req: Request): Promise<Response> {
  const url = new URL(req.url);
  const q = url.searchParams.get("q") ?? "";
  const pos = (url.searchParams.get("pos") ?? "").split(",").filter(Boolean);
  const league = url.searchParams.get("league") ?? "all";
  const year = url.searchParams.get("year") ?? "all";
  const state = url.searchParams.get("state") ?? "all";
  const hs = (url.searchParams.get("hs") ?? "").trim();
  const minGp = url.searchParams.get("gp") ?? "";
  const sort = url.searchParams.get("sort") ?? "pts";
  const dir = url.searchParams.get("dir") === "asc" ? "asc" : "desc";

  try {
    const [teams, leagues, metaSnap, facetsSnap] = await Promise.all([
      rows<{ id: string; name: string; shortName: string; slug: string; colors: string[] }>(
        "teams?select=id,name,shortName,slug,colors",
      ),
      rows<{ id: string; name: string; short: string }>("leagues?select=id,name,short"),
      rows<{ body: any }>("snapshots?key=eq.meta&select=body&limit=1"),
      rows<{ body: FacetsSnapshot }>("snapshots?key=eq.player_list_facets&select=body&limit=1"),
    ]);

    const teamById = new Map(teams.map((t) => [t.id, t]));
    const leagueShort = new Map(leagues.map((l) => [l.id, l.short]));
    const meta = metaSnap[0]?.body ?? null;
    const savedFacets = facetsSnap[0]?.body ?? null;
    const range: [string, string] =
      Array.isArray(meta?.span) && meta.span.length === 2
        ? [String(meta.span[0]), String(meta.span[1])]
        : await rows<{ lo: number; hi: number }>("season_span?select=*").then((s) => [
            String(s[0]?.lo ?? ""),
            String(s[0]?.hi ?? ""),
          ]);

    const decorate = (r: Row) => ({
      ...r,
      teamName: teamById.get(r.teamId)?.name ?? "",
      teamShort: teamById.get(r.teamId)?.shortName ?? "",
      teamSlug: teamById.get(r.teamId)?.slug ?? "",
      teamColor: (teamById.get(r.teamId)?.colors ?? [])[0] ?? "",
      leagueShort: leagueShort.get(r.leagueId) ?? "",
    });

    // Build hard SQL filters that apply identically in Postgres and JS.
    const sqlFilters: string[] = [];
    if (league !== "all") sqlFilters.push(`leagueId=eq.${encodeURIComponent(league)}`);
    if (pos.length === 1) sqlFilters.push(`position=eq.${encodeURIComponent(pos[0])}`);
    else if (pos.length > 1) sqlFilters.push(`position=in.(${pos.map(encodeURIComponent).join(",")})`);
    if (year !== "all") sqlFilters.push(`classYear=eq.${Number(year)}`);
    if (state !== "all") sqlFilters.push(`state=eq.${encodeURIComponent(state)}`);
    if (minGp) sqlFilters.push(`gp=gte.${Number(minGp)}`);
    const filterQs = sqlFilters.length ? `&${sqlFilters.join("&")}` : "";

    const tokens = words(q);
    const sortCol = SORT_COLUMN[sort] ?? "pts";

    if (!savedFacets) throw new Error("Player list facets missing from the latest refresh");
    // Each normalized token must prefix a word, even when tokens match different fields.
    // LIKE patterns contain only letters, digits and spaces after searchKey.
    const school = searchKey(hs);
    const table = tokens.length || school ? "searchable_players" : "player_list";
    const search = tokens.map((token) => `&words=like.*%20${token}*`).join("") +
      (school ? `&school=like.*${encodeURIComponent(school)}*` : "");
    const orderExpr = `${sortCol}.${dir === "asc" ? "asc.nullsfirst" : "desc.nullslast"},slug.asc`;
    const { rows: pageRows, total } = await pageWithCount<Row>(
      `${table}?select=${LIST_COLUMNS}${filterQs}${search}&order=${orderExpr}`,
      LIMIT,
      0,
    );
    return new Response(
      JSON.stringify({
        total,
        universe: savedFacets.universe,
        rows: pageRows.map(decorate),
        leagues,
        facets: {
          positions: savedFacets.positionsByLeague[league] ?? savedFacets.positionsByLeague.all ?? [],
          years: savedFacets.years,
          states: savedFacets.states,
        },
        range,
      }),
      { headers: CACHE_HEADERS },
    );
  } catch (err) {
    return databaseError(err);
  }
}
