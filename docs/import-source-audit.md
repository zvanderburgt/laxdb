# LAXDB import source audit

2 January 2027 · checkout `ec01c28` · [Ingestion runbook](ingestion.md)

**Fix the results and history imports first.** Six D1 games recorded as 0–0 were canceled or postponed. Three history lists are empty and the record boards are absent, even though the existing parsers can populate them. The largest new coverage opportunity in this sample is MCLA. Four missing clubs publish 147 player lines with games played, and roster pages expose bios that the stats importer skips.

## Implementation follow-up

The findings below describe the pre-change snapshot. The subsequent targeted
refresh used the newer PLL bio snapshot at `c9f5f97` as its baseline. It did
not deploy or replace the production database.

- The shared results pass found 570 D1 finals in 2026, including seven in
  January. The six non-finals were removed. The 2025 PLL All-Star entry
  reported a final status with a 0–0 score and was excluded.
- All 1,192 PLL regular season lines were reconciled. Two missing IDs were
  recovered after matching year, club, name and six published statistics.
  The school-specific names for [Josh Marcus](https://goheels.com/sports/mens-lacrosse/roster/josh-marcus/28351)
  and [JR Long](https://goholycross.com/sports/mens-lacrosse/roster/jr-long/16654)
  reconciled the last two NCAA records. All 73 goalies matched.
- Championship reconciliation includes the 1800s, shared titles and the
  [vacated 1990 championship](https://fs.ncaa.org.s3.amazonaws.com/Docs/stats/m_lacrosse_RB/D1Highlights.pdf#page=45).
  The result covers 144 years and 23 programs. Each program's title count
  matches its distinct years. There are 25 men's award winners and 405
  entries on 13 record boards.
- All 173 MCLA clubs were checked. Six had no 2026 player lines. Four new
  clubs and the missing Illinois season added 186 season rows for 170 new
  profiles and 16 returning players. The refresh filled 4,886 hometowns,
  4,751 heights and 4,852 weights. It sampled 32 distinct headshots.
  After rate limiting, 74 of 979 eligible game pages were available. The
  snapshot includes 2,108 player-game lines. Logs for 36 players exceeded
  at least one season total and were held for review.
- The three Digitalshift roster comparisons below matched with and without
  phase parameters. All 140 saved GameSheet rows now carry provider IDs.
  Of these, 125 could be linked and 15 were skipped. The live GameSheet
  feed was unavailable. Two passes over the NetFront Brampton playoff and
  Syracuse regular season pages added no duplicate rows. A complete box
  history crawl remains unverified.
- All 107 poll entries link to a D1 team. The committed poll archive was
  preserved without adding another identical edition.

See the [runbook](ingestion.md) for the database upgrade and refresh checks.

## Recommended sequence

| Order | Change | How to verify it before promotion |
| --- | --- | --- |
| 1 | Build one ESPN finals feed for scores, standings and history. | Replay the three affected dates below. Remove all six non-finals from **both** snapshots. Simulate a failed day and retain the prior results. |
| 2 | Restore the history sections and protect them on refresh. | Reconcile the three Wikipedia pages independently. A failed section must keep its last good version or stop publication, including when the baseline is already empty. |
| 3 | Correct PLL starts and penalty units. Stop assigning starts for MCLA. | Match PLL by ID, team, year and segment. Round-trip fractional minutes through the loader, database and career totals. Keep unknown starts null. |
| 4 | Follow NCAA pagination and require the correct school when matching. | Capture both pages and tied rows. Test a namesake at another school, an incomplete category and a season rollover. |
| 5 | Add MCLA roster enrichment and recover missing teams. | Reconcile team membership, games played and source links. Review ambiguous identities and photo quality before extending to other conferences. |
| 6 | Simplify polls and NetFront, then reduce repeat requests. | Compare complete outputs from the old and new paths in staging. Preserve team IDs, aliases, phases, career totals, poll history and attribution. |

## Scope and method

The [rebuild](../scripts/rebuild-all.sh) stages a fresh core dataset, enriches it, merges identities and checks the output. The [GitHub workflow](../.github/workflows/refresh-supabase.yml) validates and loads committed files. It does not run the source fetchers. The audited files contain 49,401 players, 129,765 season rows, 606 teams and 25 competitions. The core snapshot is dated 15 December 2026. The latest separate poll file is dated 1 January 2027. These are repository observations, not a query of the live database.

I used [reverse-api-engineer’s network recorder](https://github.com/kalil0321/reverse-api-engineer/blob/36cc4d4394fd6572b2ea5d6cf6bc339ce8c94b63/src/reverse_api/browser/har.py) with fresh, sandboxed Playwright contexts. I compared public page requests and responses with LAXDB’s URL templates, replayed selected responses through the Python parsers and checked the resulting counts against the snapshots. I used the recorder library directly and did the comparison locally. No generated clients, model service, personal browser session or production credentials were involved. PDFs and saved pages were checked with their file parsers. The browser sample excluded image downloads and unrelated third-party requests.

This covers the active provider families in the rebuild, with representative schools, teams, dates and seasons. It does not establish coverage at every institution or include speculative sources from the probe scripts. Direct browser navigation to the ESPN and PLL JSON URLs returned 403. The existing HTTP request patterns succeeded. GameSheet remained unavailable, so its evidence is limited to the checked-in exports and code. No published data changed.

## Results and player statistics

### ESPN · stop publishing non-finals

[Standings](../scripts/fetch-real-data.py#L1484) require `STATUS_FINAL`. [Scores](../scripts/fetch-scores.py#L33) and [historical results](../scripts/fetch-historical-results.py#L35) accept a pair of numeric scores. Both snapshots contain the same six 0–0 entries among 569 D1 games in 2026. I checked all six against the competition status in the public scoreboard.

| ESPN date | Events | Finals | Other event IDs |
| --- | ---: | ---: | --- |
| [1 February](https://site.api.espn.com/apis/site/v2/sports/lacrosse/mens-college-lacrosse/scoreboard?dates=20260201&limit=200) | 8 | 5 | 401845681 canceled, 401837385 and 401843203 postponed |
| [7 February](https://site.api.espn.com/apis/site/v2/sports/lacrosse/mens-college-lacrosse/scoreboard?dates=20260207&limit=200) | 15 | 14 | 401838523 postponed |
| [24 February](https://site.api.espn.com/apis/site/v2/sports/lacrosse/mens-college-lacrosse/scoreboard?dates=20260224&limit=200) | 9 | 7 | 401842476 and 401837720 postponed |

A filter alone leaves stale rows because scores merge into the existing file by date and names. Replace each successfully reconciled date, including a confirmed empty day. Distinguish retrieval failure from an empty schedule. History currently replaces a year if **any** games came back. Retain event ID, team IDs, status, scoreboard day and UTC start in a shared intermediate record. On [7 March](https://site.api.espn.com/apis/site/v2/sports/lacrosse/mens-college-lacrosse/scoreboard?dates=20260307&limit=200), one of 34 events had a UTC start on 8 March. The current paths use different date conventions.

The configured cold sweeps request 120 days for standings, 521 for history and 260 for scores. Sharing the union would reduce 901 planned day requests to 521 before retries or cache hits. A week-range request returned 400 in this test. Keep daily reads. Check January coverage against school schedules before fixing the season window at 1 February.

### PLL · keep the API and fix the field mapping

The [players page](https://stats.premierlacrosseleague.com/players) showed a limited table. The existing v4 requests for [regular-season players](https://stats.premierlacrosseleague.com/api/v4/players/season-stats?year=2026&seasonSegment=regular), [standings](https://stats.premierlacrosseleague.com/api/v4/standings?year=2026&seasonSegment=regular) and [games](https://stats.premierlacrosseleague.com/api/v4/games?year=2026) returned 277, 8 and 54 items respectively. Excluding players without appearances and the player pool left 225 player rows. LAXDB has 225 corresponding season rows, but only 223 joined by official ID and team. The other two have same-name candidates with NCAA IDs. Review identity retention before attaching anything.

| Field on the 223 joined rows | [Current mapping](../scripts/fetch-real-data.py#L670) | Live comparison |
| --- | --- | --- |
| Games played, goals, points | Provider values | All matched. Keep published points. 38 rows had two-point goals. |
| Starts | Games played | 121 differed from `gamesStarted`, overstating starts by 395 in total. |
| Penalty minutes | Penalty count | All matched `numPenalties`, but 87 differed from `pim`. |

Of the 225 eligible rows, 63 had fractional penalty minutes. The [loader](../scripts/load-supabase.mjs#L64) rounds integer fields and the [schema](../supabase/schema.sql#L96) stores integer minutes and casts career totals to integers. The local NCAA data already contains 2,056 fractional season values. Preserve decimal minutes or use integer seconds throughout, including aggregates and display conversions.

The 54 games include 48 regular, five postseason and one all-star game. Retain the game ID and segment. Validate completion against the league’s own status semantics. A 2025 all-star entry was 0–0, so a universal score-based filter would be unsafe.

### NCAA goalies · the tables continue after row 50

[The importer](../scripts/fetch-real-data.py#L428) fetches one page per category and requires a numeric printed rank. Tied rows can have a dash. All three pages linked to a second page in the original HTML.

| Category | Accepted today on page 1 | All page 1 rows | Page 2 rows |
| --- | ---: | ---: | ---: |
| [Save percentage](https://www.ncaa.com/stats/lacrosse-men/d1/current/individual/224/p2) | 48 | 50 | 19 |
| [Goals against average](https://www.ncaa.com/stats/lacrosse-men/d1/current/individual/225/p2) | 50 | 50 | 19 |
| [Saves per game](https://www.ncaa.com/stats/lacrosse-men/d1/current/individual/586/p2) | 47 | 50 | 16 |

The union grew from 64 to 73 normalized name and school pairs. These are nine additional source keys, not necessarily nine new profiles. Follow published next links, validate category headers and accept tied rows with player and team values. Require the requested season, a verified team alias and a unique roster match. Currently the match takes the first name candidate and writes to 2026 even though the URL says `current`. Preserve missing fields when only one category succeeds.

### MCLA · add a roster pass before crawling profiles

[The directory](https://mcla.us/teams) yielded 173 teams against 168 in the repository. The [current stats parser](../scripts/fetch-real-data.py#L741) already reads the five missing slugs. [Kansas](https://mcla.us/teams/kansas/2026/stats), [Iowa State](https://mcla.us/teams/iowa-state/2026/stats), [Purdue](https://mcla.us/teams/purdue/2026/stats) and [Minnesota](https://mcla.us/teams/minnesota/2026/stats) returned 39, 32, 39 and 39 rows, respectively. Of 149 rows, 147 had appearances. [Whittier](https://mcla.us/teams/whittier-college/2026/stats) returned no player lines. Record the reason for every skipped team. The result does not establish why the earlier import missed them.

[The builder](../scripts/fetch-real-data.py#L797) reads stats and merges by name within a team. The roster is a set of HTML player cards. Each card links to exactly the same player path as its stats row in the four samples. All 237 also had a unique normalized name within the corresponding local team and season.

| 2026 roster | Players | Hometown shown | Height shown | Weight shown |
| --- | ---: | ---: | ---: | ---: |
| [Clemson](https://mcla.us/teams/clemson/2026/roster) | 48 | 42 | 28 | 28 |
| [Virginia Tech](https://mcla.us/teams/virginia-tech/2026/roster) | 48 | 47 | 46 | 45 |
| [Wake Forest](https://mcla.us/teams/wake-forest/2026/roster) | 72 | 30 | 31 | 31 |
| [Tennessee](https://mcla.us/teams/tennessee/2026/roster) | 69 | 69 | 69 | 69 |
| **Source total** | **237** | **188** | **174** | **173** |
| **Local nonempty values** | **237** | **14 cities** | **12** | **4** |
| **Source present and local field empty** | | **174** | **163** | **169** |

The local city field is stored under birthplace. Keep hometown separate unless the source establishes birthplace. Treat height and weight as season observations and preserve stronger existing evidence. Keep the profile link scoped to team and season. [2024 Clemson](https://mcla.us/teams/clemson/2024/stats) and [2026 Clemson](https://mcla.us/teams/clemson/2026/stats) shared 13 normalized names and **zero** identical profile paths. A [player page](https://mcla.us/players/colton-storfer-064eb4) links multiple years and shows high school and game logs. A [game page](https://mcla.us/games/clemson-vs-florida-2026-fb478d) links both teams’ players. Deduplicate games by link before fetching. The sample is one conference and cannot be extrapolated league-wide.

All 10,838 local MCLA lines have starts equal to games played. The builder explicitly copies that value. Use null for unavailable starts and distinguish unreported categories from genuine zeros.

## School and conference feeds

**Sidearm.** The original [Syracuse stats page](https://cuse.com/sports/mens-lacrosse/stats/2026) gave the [existing parser](../scripts/fetch-real-data.py#L284) 35 player lines. The [roster](https://cuse.com/sports/mens-lacrosse/roster/2026) yielded 45 bios and 45 photo URLs. Stats links contain roster references. The embedded Nuxt data also includes player and roster IDs, goalie statistics and box-score links. Keep HTML as the first choice. Try school-scoped roster links for the [game log match](../scripts/fetch-real-data.py#L1292) before relying on names. Test embedded data only as a fallback, since these pages did not need a separate stats request.

The same parser separated overall and conference lines on [VMI](https://vmikeydets.com/sports/lacrosse/stats/2026) (40 overall, 36 conference), [Adelphi](https://aupanthers.com/sports/mens-lacrosse/stats/2026) (51, 50), [Pace](https://paceuathletics.com/sports/mens-lacrosse/stats/2026) (48, 46), [RIT](https://ritathletics.com/sports/mens-lacrosse/stats/2026) (56, 52), [Salisbury](https://suseagulls.com/sports/mens-lacrosse/stats/2026) (59, 58) and [Wesleyan](https://athletics.wesleyan.edu/sports/mens-lacrosse/stats/2026) (52, 51). Keep the splits separate. The counts measure parser output, not independently certified totals.

**Conference JSON and school PDFs.** The [specialist adapter](../scripts/school_stats.py) already calls the same `services/conf_stats.ashx` route observed on the [Ivy](https://ivyleague.com/teamstats.aspx?path=mlax&school=harvard&year=2026) and [Big Ten](https://www.bigten.org/teamstats.aspx?path=mlax&school=psu&year=2026) pages. The responses included 14 Harvard and 13 Penn State games, with two and three populated player goalie blocks respectively. Pilot goalie reconciliation against them. Every sampled Penn State `sdrm_id` was the string `"0"`, so reject placeholder identifiers.

Penn State plus the three configured box-score PDFs reconciled to 16 games and 200 goals. The [Virginia](https://static.virginiasports.com/pdfs/m-lax/2026/Combined.pdf) and [Notre Dame](https://storage.googleapis.com/fightingirish-com/2026/08/28/ztbHOQBKmqTFROa5CVkQWtXwP9mGwtbpP1Gxes0z.pdf) reports passed the adapter's goal and shot checks with 39 and 43 rows. The [ACC Virginia page](https://theacc.com/teamstats.aspx?path=mlax&school=uva&year=2026) returned a null JSON payload in this sample. Keep the PDFs and verify season-specific links and totals each year.

**Assets.** The [archived roster pass](../scripts/fetch-d1-rosters.py), [headshot pass](../scripts/fetch-headshots.py) and [logo pass](../scripts/fetch-logos.py) overlap with core school reads. Share a season-validated roster response. Expire negative cache entries after transient errors and reject redirects to a different season. Apply the rebuild's `--no-photos` option to every image writer. Currently only the core command receives it. Check file existence, dimensions and repeated placeholder images separately from URL discovery.

## Box leagues and NetFront college history

### NetFront · consolidate after a parity check

The [team sitemap](https://netfrontsports.com/lacrosse/team-sitemap.xml) contained 754 locations, including out-of-scope competitions. The [old OJLL URL](https://stats.netfrontsports.com/league/ojll/) redirected to the new host. I ran the [legacy parser](../scripts/fetch-real-data.py#L911) and [database parser](../scripts/fetch-netfront-db.py#L76) over identical HTML.

| Page | Legacy season rows | Database parser | Season links |
| --- | ---: | --- | ---: |
| [Brampton](https://netfrontsports.com/lacrosse/team/brampton-excelsiors-junior-a/) | 0 | 26 playoff rows, all with player IDs | 6 |
| [Syracuse](https://netfrontsports.com/lacrosse/team/ncaa-m-syracuse/) | 0 | 37 regular rows, all with player IDs | 13 |

The legacy crawl targets box leagues. Syracuse is a parser control. Both pages used season links instead of the legacy selector. Keep the sitemap path and [phase-aware import](../scripts/import-netfront-db.py#L123). Compare all old club IDs, team metadata, seasons and career summaries before retiring the legacy crawl. Use sitemap modification dates as change hints only after testing whether edits to older seasons update them.

The [bio pass](../scripts/fetch-netfront-bio.py#L115) defaults to NCAA. One [box-linked profile](https://netfrontsports.com/lacrosse/player/jacob-janke-121808/) yielded position, height, weight, hometown and high school. Test a stratified sample of **box-only** IDs before widening the crawl. This player may already be reachable via a college roster.

### GameSheet · distinguish saved samples from full seasons

The [OJLL players page](https://gamesheetstats.com/seasons/14861/players) and [standings request](https://gamesheetstats.com/api/players/standings/14861?limit=5000) both returned 403. Current pagination, fields and completeness could not be verified. The [season importer](../scripts/import-gamesheet-season.py) targets OJLL 9708 and 14861. [Enrichment](../scripts/fetch-gamesheet.py) also walks discovered seasons, and [the saved-page importer](../scripts/import-gs-pages.py) reads local files.

The four [saved pages](../data/gs-pages/) produced 40 OJBLL, 20 OJCLL, 60 OJLL and 20 OSL rows. Every one of the 140 rows contains a player link omitted by the parsed export. Re-parsing matched the cached names, teams, positions and jerseys. All 140 cached shot values were zero where re-parsing yielded blanks. The current cached import already treats shots as unknown. Preserve that distinction in the cache itself.

Keep the season and player references from each row, record source date and completeness, and label these files as partial. Preserve the last validated season during outages. The [client](../scripts/gamesheet.py#L242) keys the cache only by season even though the requested limit can vary. Prevent a smaller response from masquerading as a complete one. Distinguish live, cached, saved, empty and failed outcomes per season.

### Digitalshift · retain phase and team context

All three public sites established their normal anonymous session, requested filters and returned roster HTML inside JSON. The [current importer](../scripts/fetch-digitalshift-api.py#L217) requests a roster by team ID and stores clubs by name. The browser also supplied a season or tournament ID.

| Roster sampled | Filter season options | Parsed rows with ID and position | Rows with height |
| --- | ---: | ---: | ---: |
| [BCJALL, Burnaby](https://www.bcjall.com/stats#/team/648957/roster) | 28 | 24 | 19 |
| [PNWJLL, Coquitlam](https://www.pnwjll.com/stats#/team/699085/roster) | 17 | 25 | 0 |
| [OSL, Brooklin](https://www.ontarioserieslacrosse.com/stats#/team/378862/roster) | 8 | 25 | 0 |

Coquitlam used a tournament parameter. Preserve league, season or tournament, division and team IDs through the cache and [position pass](../scripts/fetch-positions.py). Compare the current team-only result with that context before changing calls. The captured BCJALL and OSL schedule tables also point to games. Explore those after validating final status and phase. Sparse bios on one roster do not imply league-wide absence.

## Rankings, awards and history

**Polls can use plain HTTP.** I fetched the original documents without JavaScript and passed extracted tables through the [existing poll parsers](../scripts/fetch-rankings.py#L77). All 107 rows, including records and extra fields, exactly matched [the latest snapshot](../public/rankings.json).

| Source | Where to read | Matched |
| --- | --- | ---: |
| [NCAA committee](https://www.ncaa.com/rankings/lacrosse-men/d1/di-committees-top-10) | HTML table | 10/10 |
| [NCAA RPI](https://www.ncaa.com/rankings/lacrosse-men/d1/ncaa-mens-lacrosse-rpi) | HTML table | 77/77 |
| [USILA](https://usila.org/index.aspx) | Parse the Division I rankings component as JSON, decode the campaign HTML and check its heading | 20/20 |

Prefer direct reads with a rendered fallback if validation fails. Validate the edition and division. A partial fetch or `--only` currently replaces the latest file with just the successful polls. Merge by key, retain the previous edition for failed sources and mark it stale. The rebuild runs [update-rankings](../scripts/update-rankings.py), which reads a file, without fetching it first. The embedded polls say 11 December and have the same ranks as 1 January. The [archive](../public/rankings-history.json) holds 153 snapshots across 51 dates with only three distinct row sets. Compare movement against the previous distinct edition. Six embedded RPI rows lack a team ID, including Army West Point and Boston U. Review aliases before using them in rankings.

**USILA honors.** All four configured [D1 PDFs](../scripts/fetch-real-data.py#L1960) parsed successfully, yielding 96 selections in 2023, 98 in 2024, 115 in 2025 and 100 in 2026. Keep a per-year manifest with expected divisions, team headings and count ranges. Preserve successful years when a single PDF fails. The D2 and D3 layouts remain a separate parser task.

**Wikipedia.** The [local history](../public/data.json) contains four All-America years, empty champions, programs and Tewaaraton lists, and no records section. Replaying plain HTTP responses through [the current history code](../scripts/fetch-real-data.py#L1864) produced 126 championship years and 23 programs from the [tournament page](https://en.wikipedia.org/wiki/NCAA_Division_I_men%27s_lacrosse_tournament), 25 [Tewaaraton winners](https://en.wikipedia.org/wiki/Tewaaraton_Award) and 405 rows across 13 [record boards](https://en.wikipedia.org/wiki/NCAA_Division_I_men%27s_lacrosse_records). These are parser counts. Review shared titles, year boundaries, notes and team matches before publishing. The replay cannot establish why earlier fetches failed.

The [player infobox query](https://en.wikipedia.org/w/api.php?action=query&list=embeddedin&eititle=Template%3AInfobox+lacrosse+player&einamespace=0&eilimit=500&format=json&formatversion=2) returned 500 titles and continuation, which [the client](../scripts/fetch-wikipedia-hands.py) already handles. The [franchise parser](../scripts/fetch-franchises.py) read the Mohawks to Hawks transition from [Elora’s wikitext](https://en.wikipedia.org/wiki/Elora_Mohawks). Local franchise groups and offline alias clusters both numbered zero. Require distinct matched teams before grouping. Avoid permanently caching failed article requests as empty text, and send refresh options through both Wikipedia passes.

## Publication checks

- [check-data.py](../scripts/check-data.py) passed on this snapshot. Its player, season and game-log checks leave the score status, history lists and source completeness issues above undetected. Keep them and add section-specific checks, including minimum expectations for mandatory sections whose baseline is empty.
- Record each provider's requested year, phase, fetch timestamp, source edition, outcome, raw and accepted counts, unmatched identities and skipped teams. A failed fetch should be distinguishable from a successful empty response. Stage this report alongside the existing duplicate review.
- Define the target season once per provider. Several paths are fixed to 2026 while NCAA uses `current` and NetFront defaults to the calendar year. Never attach a new campaign to an old season without checking the source label.
- [commit-data.py](../scripts/commit-data.py#L29) tracks four files, while the rebuild and refresh workflow cover seven JSON snapshots. Align the file lists so score, historical result and franchise changes are included when using that helper.
- Keep traffic capture for investigating a new source or diagnosing drift. Save minimal sanitized fixtures and test the existing adapters offline. No reason emerged to run a model or browser recorder on each scheduled import.
