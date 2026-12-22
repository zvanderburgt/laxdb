-- Installed by the loader inside the refresh transaction, before refreshing these views.
-- Keep the old views intact while older clients and functions are still deployed.
create materialized view if not exists public.league_board as
select "playerLeague", slug, name, position, "positionName", "teamId", photo, season,
       coalesce(gp,0) gp, coalesce(g,0) g, coalesce(a,0) a, coalesce(pts,0) pts,
       coalesce(sh,0) sh, coalesce(gb,0) gb, coalesce(ct,0) ct, "foW", "foA", sv, ga, w, l,
       coalesce(pts::float8 / nullif(gp,0),0) ppg,
       coalesce(sv::float8 / nullif(sv + coalesce(ga,0),0),0) svp
from public.league_player_current with no data;
create index if not exists league_board_pts on public.league_board ("playerLeague", pts desc, slug) where gp >= 3;

create materialized view if not exists public.league_summary as
select t.*, coalesce(pos.counts, '{}'::jsonb) as positions,
       coalesce(years.seasons, '{}') as seasons
from public.league_totals t
left join (
  select "playerLeague", jsonb_object_agg(position, n) counts from (
    select "playerLeague", coalesce(position,'') position, count(*) n
    from public.league_board group by 1,2
  ) grouped group by 1
) pos on pos."playerLeague" = t."leagueId"
left join (
  select "leagueId", array_agg(season order by season desc) seasons
  from public.league_seasons group by 1
) years using ("leagueId") with no data;

create materialized view if not exists public.home_attackers as
select * from public.featured_attackers with no data;

-- Mirror searchKey in src/lib/data.ts. A leading space makes each word prefix a LIKE substring.
create or replace function public.list_search_key(input text) returns text
language sql immutable parallel safe set search_path = '' as $$
  select trim(regexp_replace(translate(lower(coalesce(input,'')), '’''`', ''), '[^a-z0-9]+', ' ', 'g'))
$$;
create materialized view if not exists public.searchable_players as
select p.*, ' ' || public.list_search_key(concat_ws(' ',p.name,t.name,t."shortName",p."highSchool")) as words,
       public.list_search_key(p."highSchool") as school
from public.player_list p left join public.teams t on t.id = p."teamId" with no data;
create index if not exists player_words_trgm on public.searchable_players using gin (words gin_trgm_ops);
create index if not exists player_school_trgm on public.searchable_players using gin (school gin_trgm_ops);

-- The first split-season line wins. Career rows count only seasons in the player's current league.
create materialized view if not exists public.leader_lines as
with lines as (
  (select distinct on ("playerLeague",season,slug)
          "playerLeague", season, slug, name, position, "positionName", photo, "teamId",
          gp,g,a,pts,sh,gb,ct,"foW","foA",sv,ga,w,l,ord
   from public.leader_season order by "playerLeague",season,slug,ord)
  union all
  select "playerLeague", null, slug, name, position, "positionName", photo, "teamId",
         gp,g,a,pts,sh,gb,ct,"foW","foA",sv,ga,w,l,0
  from public.leader_career where "leagueId" = "playerLeague"
)
select r.*, coalesce(nullif(t."shortName",''),t.name,'') team, a.adjusted adj
from lines r left join public.teams t on t.id=r."teamId"
left join public.player_adj a on a."playerSlug"=r.slug and a.season=r.season::text
  and r."playerLeague" in ('ncaa-d1','pll') with no data;
create index if not exists leader_lines_period on public.leader_lines ("playerLeague",season);

-- Return a metadata row even when nobody meets the minimum. Compute pace over the whole
-- competition and the minimum games over just the selected position/stat qualifiers.
create or replace function public.ranked_leaders(competition text, period int, stat text, pos text)
returns table ("leaguePpg" float8, "minGames" int, "hasAdj" boolean, "rows" jsonb)
language sql stable security invoker set search_path = '' as $$
  with pool as materialized (
    select * from public.leader_lines where "playerLeague" = competition
      and (case when period = 0 then season is null else season = period end)
  ), scored as (
    select r, case stat
      when 'g' then coalesce(g,0) when 'a' then coalesce(a,0)
      when 'gb' then coalesce(gb,0) when 'ct' then coalesce(ct,0)
      when 'ppg' then coalesce(pts,0)::float8/gp
      when 'idx' then coalesce(pts,0)::float8/gp
      when 'shp' then case when sh >= 15 then coalesce(g,0)::float8/sh end
      when 'fop' then case when "foA" >= 25 then coalesce("foW",0)::float8/"foA" end
      when 'svp' then case when sv >= 25 and ga >= 10 then sv::float8/(sv+ga) end
      when 'gaa' then case when gp >= 5 and ga >= 10 then -ga::float8/gp end
      when 'adj' then adj::float8
      else coalesce(pts,0) end as score
    from pool r where (gp > 0 or stat in ('svp','gaa')) and
      case pos when 'M' then position in ('M','SSDM','FO') when 'D' then position in ('D','LSM')
        when 'all' then true else position = pos end
  ), eligible as materialized (
    select (r).*,score from scored where score is not null
  ), cutoff as (
    select case when count(*)=0 then 0
      when stat in ('svp','gaa') then greatest(case when stat='gaa' then 5 else 4 end, ceil(max(gp)*0.4))
      else greatest(5,ceil(max(gp)*0.5)) end::int n from eligible
  )
  select (select coalesce(sum(pts)::float8/nullif(sum(gp),0),0) from pool), n,
    exists(select from pool where adj is not null),
    coalesce((select jsonb_agg(to_jsonb(b) - array['score','ord','playerLeague','season']) from (
      select * from eligible where gp >= n order by score desc, coalesce(pts,0) desc, ord, slug limit 25
    ) b),'[]'::jsonb)
  from cutoff
$$;

revoke all on public.league_board, public.league_summary, public.home_attackers,
  public.searchable_players, public.leader_lines from public, anon, authenticated;
grant select on public.league_board, public.league_summary, public.home_attackers,
  public.searchable_players, public.leader_lines to service_role;
revoke execute on function public.ranked_leaders(text,int,text,text), public.list_search_key(text) from public, anon, authenticated;
grant execute on function public.ranked_leaders(text,int,text,text) to service_role;
notify pgrst, 'reload schema';
