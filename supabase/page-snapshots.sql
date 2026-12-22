-- Refresh alongside the read model. Aggregate across all clubs once, so a visit
-- never rebuilds the current season for every player or scans the game logs.
with seasons as (
  select "teamId", jsonb_agg(s order by season) as rows
  from public.team_seasons s group by 1
), leaders as (
  select "teamId", jsonb_agg(l order by season) as rows
  from public.team_season_leader l group by 1
), fixtures as (
  select "teamId", jsonb_agg(f order by date) as rows from (
    select distinct "teamId", season, date, opponent, result from public.team_game_rows
  ) f group by 1
), origins as (
  select "teamId", jsonb_agg(o order by n desc) as rows
  from public.team_origins o group by 1
)
insert into public.snapshots (key,body)
select 'team:' || t.slug, jsonb_build_object(
  'team', t, 'totals', totals, 'seasons', seasons.rows, 'leaders', leaders.rows,
  'fixtures', fixtures.rows, 'origins', origins.rows
)
from public.teams t
left join public.team_current_totals totals on totals."teamId"=t.id
left join seasons on seasons."teamId"=t.id
left join leaders on leaders."teamId"=t.id
left join fixtures on fixtures."teamId"=t.id
left join origins on origins."teamId"=t.id
where t.slug is not null;

-- Keep only active candidates. Qualification against each record is handled by the page.
insert into public.snapshots (key,body)
select 'history-climb', jsonb_build_object('window', w, 'pool',
  (select coalesce(jsonb_agg(c order by slug), '[]'::jsonb)
   from public.d1_climb c where active and seasons >= 2 and "firstSeason" > w.first))
from public.climb_window w;

insert into public.snapshots (key,body)
select 'league-scorers', coalesce(jsonb_agg(s),'[]'::jsonb) from public.league_top_scorer s;
