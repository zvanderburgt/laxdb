-- Run inside apply-schema.mjs's transaction, followed by the schema and read views.
-- Explicit dependencies only. An unexpected dependent view must abort the upgrade.
drop materialized view if exists public.league_summary, public.home_attackers, public.searchable_players;
drop materialized view if exists public.league_board;
drop view if exists public.league_top_scorer, public.league_totals, public.featured_attackers, public.team_current_totals;
drop materialized view if exists public.player_list, public.team_roster, public.team_totals,
    public.player_lookup, public.league_leaderboard;
drop view if exists public.league_player_current;
drop view if exists public.player_current, public.player_career;
alter table public.seasons alter column "pen" type numeric using "pen"::numeric;
