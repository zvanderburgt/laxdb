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
), rosters as (
  select "teamId", jsonb_agg(r order by pts desc, ord) as rows
  from public.team_roster r group by 1
), club_ids as (
  -- A franchise may list its current id again among its historic names.
  select id, id as club from public.teams
  union
  select id, n->>'teamId' from public.teams
  cross join lateral jsonb_array_elements(nullif(franchise::jsonb->'names', 'null'::jsonb)) n
  where n->>'teamId' <> ''
), lineage as (
  select c.id, jsonb_agg(jsonb_build_object(
    'teamId', s."teamId", 'playerSlug', s."playerSlug", 'season', s.season, 'pts', s.pts
  ) order by p.ord, s.ord) as rows
  from club_ids c join public.seasons s on s."teamId"=c.club
  join public.players p on p.slug=s."playerSlug" group by 1
), origins as (
  select "teamId", jsonb_agg(o order by n desc) as rows
  from public.team_origins o group by 1
)
insert into public.snapshots (key,body)
select 'team:' || t.slug, jsonb_build_object(
  'team', t, 'totals', totals, 'seasons', seasons.rows, 'leaders', leaders.rows,
  'roster', coalesce(rosters.rows, '[]'::jsonb), 'lineage', coalesce(lineage.rows, '[]'::jsonb),
  'fixtures', fixtures.rows, 'origins', origins.rows
)
from public.teams t
left join public.team_current_totals totals on totals."teamId"=t.id
left join seasons on seasons."teamId"=t.id
left join leaders on leaders."teamId"=t.id
left join fixtures on fixtures."teamId"=t.id
left join rosters on rosters."teamId"=t.id
left join lineage on lineage.id=t.id
left join origins on origins."teamId"=t.id
where t.slug is not null;

-- Shared across clubs and fetched in parallel with the individual team.
insert into public.snapshots (key, body)
select 'team-context', jsonb_build_object(
  'leagues', (select jsonb_object_agg(id, l) from public.leagues l),
  'teams', (select jsonb_agg(t) from (select slug, name, "shortName", id from public.teams) t),
  'history', (select body from public.snapshots where key='history'),
  'meta', (select body from public.snapshots where key='meta')
);

-- Public reference data shared by all profiles. Match the fields in slice.ts.
insert into public.snapshots (key, body)
select 'player-context', jsonb_build_object(
  'teams', (select jsonb_agg(t) from (
    select id, name, "shortName", slug, "leagueId", city, "cityName", region,
           conference, colors, logo, "pollRanks", elo, sos, franchise from public.teams
  ) t),
  'leagues', (select jsonb_agg(l) from (
    select id, name, short, level, type, country, tier, strength, polls from public.leagues order by ord
  ) l),
  'history', (select body from public.snapshots where key='history'),
  'meta', (select body from public.snapshots where key='meta')
);

-- Keep only active candidates. Qualification against each record is handled by the page.
insert into public.snapshots (key,body)
select 'history-climb', jsonb_build_object('window', w, 'pool',
  (select coalesce(jsonb_agg(c order by slug), '[]'::jsonb)
   from public.d1_climb c where active and seasons >= 2 and "firstSeason" > w.first))
from public.climb_window w;

insert into public.snapshots (key,body)
select 'league-scorers', coalesce(jsonb_agg(s),'[]'::jsonb) from public.league_top_scorer s;
