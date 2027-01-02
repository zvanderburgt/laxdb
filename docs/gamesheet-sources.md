# Automatic box lacrosse feeds

Checked 2 January 2027 against the LAXDB checkout at `64929a4`. The [initial team map](../data/gamesheet-teams-2026.csv) covers the 71 team entries in six confirmed GameSheet competitions. The [collector](../scripts/collect-box-stats.py) stages each feed separately. It leaves the public snapshots, existing import caches and Supabase alone.

**Use GameSheet by game type for the five Ontario leagues. For RMLL Junior A, check Sportzsoft first.** NetFront is useful when the primary site is unavailable, especially for Junior B and C. Different providers can carry the same upstream score sheets. Agreement shows that the values match, without establishing independent provenance.

## Automatic refresh

[Refresh Supabase](../.github/workflows/refresh-supabase.yml) collects at 06:17 UTC nightly from April through September and on Sundays the rest of the year. Sunday and manual runs include roster hands. The full [rebuild](../scripts/rebuild-all.sh) uses the same collector and importer. The old whole-season import is limited to the 2025 archive, and the full rebuild skips saved-page imports and unfiltered GameSheet season enrichment for the active year. Historical enrichment remains enabled.

The [targeted refresh](../scripts/refresh-box.sh) copies the seven published snapshots to a private staging directory. It checks active team and phase coverage, rejects a drop in team games since the previous publication, validates identities and game logs, and runs the Supabase loader in preview mode. A failed run leaves the published version intact. The scheduled job commits only a changed player snapshot. The same workflow then loads the latest main snapshot in one transaction. A failed database load can be retried with a plain manual dispatch, with both inputs unchecked.

For a GitHub preview on main select **box_refresh** and **dry_run**. Locally, install Node dependencies from the lockfile and run the first command for a preview or the second to update the local player snapshot. Neither command publishes to GitHub or Supabase.

```sh
bash scripts/refresh-box.sh
bash scripts/refresh-box.sh --rosters --apply
```

The [importer](../scripts/import-box-stats.py) keeps both phases on hold for teams with goal discrepancies, ambiguous club/name pairs and unconfirmed RMLL player records. A player needs identity evidence to join an existing profile. When a name is entirely new a provider ID and a verified appearance can create a profile. An existing regular line blocks a playoff-only replacement if it might already contain those games. No missing player is automatically deleted. Logs contain counts and held team IDs. Each local import writes `held.csv` next to the raw files with the reason, club, competition, phase, role and provider player ID for each skipped line. A hold preserves prior values until review.

## Inspecting sources

```sh
python3 scripts/collect-box-stats.py --rosters --alternatives
```

Collection normally makes eight GameSheet requests per league before retries and queries Sportzsoft for RMLL Junior A. A failed league fetch also checks NetFront for diagnosis. The optional alternatives flag checks all mapped NetFront teams. Coverage is too uneven for automatic substitution. No account, saved pages or database credentials were needed for the source audit. Access can change. The client stops GameSheet requests after a 403 or 429. [GameSheet documents embeds and visibility controls](https://www.gamesheetinc.com/solutions/website-integrations). A supported league feed would give a firmer basis for long-term access and usage limits.

Each run prints its new private directory under `.scratch/box-<year>-*`. Keep the last reviewed run. The JSONL files include individual player data, including published birth dates when supplied. Keep them out of Git and public CI artifacts. GitHub discards the runner and its raw files after each run. Remove local staging directories when review is complete.

- `gamesheet.jsonl` holds one positive-GP line per season, team, phase, player and role. Keep the provider IDs. Seven player-team-phase combinations appeared as both a skater and a goalie. Never add their appearances blindly.
- `netfront.jsonl` holds eligible club phases in the existing [NetFront importer](../scripts/import-netfront-db.py) format. It excludes cups and zero-GP rows. `sportzsoft.jsonl` holds the league widget's rows with its own field names and units. Some player links are absent.
- `coverage.csv` covers both phases for every team. Zero games can mean the team did not qualify. A blank source count means there is no observation. The `review` column flags unknown local teams, unavailable GameSheet data, differences in goal totals and skater disagreements. A failed source produces a nonzero exit and diagnostics in `errors.txt` when collection can continue. A successful exit only confirms collection.
- On any error, keep earlier data and inspect the report. Use the targeted refresh for a validated import.

## Live results

Counts include a separate goalie line where available. Team counts require at least one player appearance. GameSheet links go to each competition's standings. NetFront links go to its season directories.

| League | GameSheet ID | Regular teams / lines | Playoff teams / lines | NetFront teams, regular / playoff |
| --- | ---: | ---: | ---: | ---: |
| [Ontario Junior A](https://gamesheetstats.com/seasons/14861/standings) | 14861 | 12 / 454 | 8 / 190 | [0 / 8](https://netfrontsports.com/lacrosse/league/ojll/) |
| [Ontario Junior B](https://gamesheetstats.com/seasons/14049/standings) | 14049 | 24 / 931 | 16 / 388 | [22 / 14](https://netfrontsports.com/lacrosse/league/ojbll/) |
| [Ontario Junior C](https://gamesheetstats.com/seasons/14917/standings) | 14917 | 16 / 574 | 16 / 390 | [16 / 16](https://netfrontsports.com/lacrosse/league/ojcll/) |
| [Major Series](https://gamesheetstats.com/seasons/14397/standings) | 14397 | 7 / 345 | 4 / 108 | [0 / 0](https://netfrontsports.com/lacrosse/league/msl/) |
| [Ontario Series](https://gamesheetstats.com/seasons/14413/standings) | 14413 | 7 / 310 | 6 / 157 | [0 / 0](https://netfrontsports.com/lacrosse/league/osl/) |
| [RMLL Junior A](https://gamesheetstats.com/seasons/15013/standings) | 15013 | 5 / 190 | 4 / 99 | [5 / 4](https://netfrontsports.com/lacrosse/league/rmll-junior-a/) |
| **Total** | | **71 / 2,804** | **54 / 1,332** | **43 / 42** |

I replayed the retrieved player, goalie, team, roster and NetFront pages with the league widget. All 4,136 stat lines matched a separate live collector run by season, club, phase, player ID, role and stats. These lines represent 2,845 distinct GameSheet team/player pairs. Among those pairs, 1,019 had a skater throwing hand, 890 a hometown, 857 a photo URL, 839 a height and 835 a weight. These are nonempty source values, before normalization or identity resolution.

### What matched

The comparison uses unique normalized names within the same mapped team and phase. It checks GP, G, A, PTS and PIM together. It excludes goalies, ambiguous names and unmatched rows and never links identities. Of 2,463 eligible NetFront lines, 2,211 skater lines could be compared. All 2,005 comparable Ontario lines agreed. NetFront missed Wallaceburg and Welland in the Junior B regular season and had only playoff data for Junior A. The Six Nations Chiefs' Mann Cup entries are a separate competition.

Only 105 of 206 comparable RMLL lines agreed. [RMLL's statistics page](https://rockymountainlax.com/jr-a-statistics/) uses Sportzsoft widget 1311. The [adapter](../scripts/rmll.py) selects the published year option (7757 for 2026) and checks the returned year and phase. The default was already 2027. The widget returned 162 regular skaters, 16 regular goalies, 87 playoff skaters and 7 playoff goalies with appearances. For 99 of the 101 differences, one unambiguous widget row agreed with NetFront. Two remain unresolved. Prioritize the league widget on those disputed statistics and keep GameSheet for roster details. The report retains all three sources separately.

### Mapping and reconciliation

- The mapping adds IDs for Welland Raiders, Belleville Kodiaks and Collingwood Cruise, which account for 155 lines. [Elora moved to Junior A](https://www.ontariolacrosse.com/news/ontario-lacrosse-approves-elora-hawks-for-junior-a-competition-in-2026). Reuse its existing team ID. Junior B still returned a zero-appearance Elora roster. Hamilton Bengals has distinct Junior B and OSL IDs. Check legacy player rows assigned across the two teams.
- Regular-season team totals exceeded player goal sums for Gloucester Griffins (Junior C, 12), Elora Hawks (3), Brooklin L.C. (2), Toronto Beaches (1) and Wallaceburg Red Devils (1). All playoff totals balanced. Reconcile those 19 goals against game reports before attributing any to players.
- GameSheet goalie `ice_time` is in minutes. Saves are derived only when reported shots against are positive and cover goals allowed. Skater roster `SH` means throwing hand. Goalie `CT` means catch hand. Unreported shots and starts should remain unknown.

## Why the phase filters matter

The [OJLL site](https://www.ontariojuniorlacrosse.com/player-stats-regular-season) embeds GameSheet. Its old gamesheet.app links redirect to the same stats host. All four [saved pages](../data/gs-pages/) show “All Game Types” and contain only 140 visible lines combined. The [existing season importer](../scripts/import-gamesheet-season.py) selects the first club and writes unfiltered totals as regular season. The [saved-page importer](../scripts/import-gs-pages.py) also assigns regular season when creating lines. Neither path should be used to publish this run unchanged.

For [Owen Rice](https://gamesheetstats.com/seasons/14049/players/7510605), the unfiltered 35 GP and 177 points break down into 19 GP / 95 points regular, 14 / 78 playoffs and 2 / 4 exhibition. [NetFront](https://netfrontsports.com/lacrosse/player/owen-rice-120030/) shows the first two separately. Sending the embed's `filter[type]` to the player API returned all 1,072 records and the same combined line for both requested phases. The working requests on gamesheetstats.com are below. Substitute `playoff` for `regular_season` on all three. The collector excludes exhibitions.

```text
/api/standings/14049?type=regular_season
/api/players/standings/14049?limit=5000&gameType=regular_season
/api/goalies/standings/14049?limit=5000&gameType=regular_season
```

The standings endpoint returned `overall` when given `gameType`. Verify the returned scope and club IDs. Use each player's `teams[].stats` to allocate trades. The returned lists had no guaranteed total, so the collector checks the requested limit, team participation, GP bounds and scoring reconciliation. Team coverage cannot prove every individual row is present.

## Other leagues and rollover

I checked [NetFront's competition directory](https://netfrontsports.com/lacrosse/competition-sitemap.xml) against all 20 box competitions in the checkout. Outside the six above, 2026 regular and playoff links were present for BCJALL, BC Junior B Tier 1, WLA, WCSLA, WCJLL, TOJLL, PNWJLL, ALL, RMLL Junior B tiers I and II and RMLL Senior B and C. These were directory checks only. NLL uses split years. RMLL Junior B Tier III stopped at 2019. Digitalshift's OSL 2026 season 10513 returned no divisions and its MSL tenant stopped at 2023. [RMLL Junior B](https://rockymountainlax.com/jr-b-t1-statistics/) also embeds Sportzsoft and is a candidate for a separate phase check.

### Automatic team mapping

Every scheduled refresh and full rebuild runs [season discovery](../scripts/box_mapping.py). The six parent league IDs and competition names stay fixed across seasons. The collector reads each league’s public season list, verifies the selected season again, and gets team IDs from regular-season standings. It checks the sport, title, statistics year, league and visibility. This excludes Junior C preseason and the Mann Cup, and catches the Junior B entry whose title says 2025 while its statistics year says 2026.

Each league moves independently to the latest qualifying season through the current UTC year once regular-season games are recorded. A listed season with no games leaves the prior season active. Clubs can have zero appearances at opening weekend. Empty playoff tables are accepted before the postseason. Sportzsoft uses the selected RMLL year and only the phases with games. The site-wide season remains independent, since other providers have separate calendars.

The 2026 CSV supplies verified club aliases and initial IDs. No annual CSV is required. GameSheet changes team IDs and even `prototeam_id` between seasons. The mapper matches full normalized names within a league, retains existing LAXDB IDs and NetFront links, and assigns league-scoped IDs to unambiguous expansion teams. It never guesses a NetFront slug. The collector writes `teams.csv` to the private run directory. The importer verifies it against the previous publication. When the map changes, the snapshot retains it under `meta.boxTeamMap`. Game-count checks reset only for leagues that advance.

A missing active competition, duplicate candidate, conflicting identity, or unresolved rename stops publication. In particular, simultaneous unexplained additions and departures can indicate a rename. Check the failed league in the Actions log, confirm any changed names or competition with the provider, and retry the workflow after correcting the conflict. For a local inspection, run the collector and compare `teams.csv` with the previous mapping. Older player seasons are retained.
