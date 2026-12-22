# LAXDB

**The lacrosse player database.** 49,000+ players, one profile each.

**[laxdb.netlify.app](https://laxdb.netlify.app)**

![The LAXDB home page](docs/screenshots/scorebook-home.png)

Lacrosse has no reference site the way hockey has Elite Prospects. A college player's stats live on a
school athletics page, his summer box season lives on a league stats site running different software, his
pro career lives in a league API, and the record book — national champions, Tewaaraton winners,
All-Americans — lives in PDFs and Wikipedia tables. Nothing joins them, so a question like "where did this
guy come from, and what has he actually done" turns into six tabs.

LAXDB answers it on one page. Each player gets a single merged career across college field, pro field
and the Canadian box pyramid — from Junior C all the way to the NLL — with season-by-season stats in the
columns his league actually publishes, a game log where box scores exist, and the record-book context
around him. Everything from real, published feeds. No invented names, no synthetic stat lines, and when a
source doesn't publish something the site hides the field or labels the gap instead of guessing.

The Scorebook design pairs a navy masthead with team crests, player banners and compact stat tables.
It follows your system appearance by default. Choose Light or Dark in the footer to override it.

## What you can look up

**A player** — `/player/joey-spallina`
Bio card with vitals, draft/class, handedness where a source publishes it; career totals; season by
season across every team and league he has appeared for; position-aware stat columns (field skaters get
SH%, GB, TO, CT, FO%; goalies get MIN, GA, GAA, SV, SV%; box players get PIM, because that is what box
feeds publish); a game log built from official box scores with last-5 form, point streaks, single-game
highs, splits by month and result, and opponent-adjusted scoring; teammates ranked by career points;
comparable players via a 1–99 similarity score z-scored inside his position group; and a peer rank
("2nd of 37 attackmen in points per game"). CSV export and a 1200×630 share card sit on every profile.

![Joey Spallina’s profile and season stats](docs/screenshots/scorebook-player.png)

**A team** — `/teams`, `/team/:slug`
Roster and stat leaders, record and conference standing, Elo rating with strength of schedule, recent
seasons rebuilt from last year's results, returning production (the share of last season's points from
players who are back, with departures named), coaching staff, season stat summary, and the high schools
that feed the program.

**A competition** — `/leagues`, `/league/:id`
Standings (derived from results for D1, published for MCLA and the PLL), a conference breakdown ordered
by Elo, three D1 polls with movement arrows, sortable leaderboards, goalie leaders, and the league's
teams.

**The record book** — `/history`
126 seasons of national champions, titles by program, every Tewaaraton winner, NCAA record-book boards,
and USILA All-America teams 2023–2026 — parsed out of Wikipedia and the association's own PDFs, with
note rows ("No Awards Due to COVID-19") filtered rather than counted as winners.

**Across the sport**
`/leaders` ranks every category, single season or career, with the qualification minimum printed on the
page so a two-game sample cannot top a board, plus a points index (100 = that competition's average
player-game) that lets a Junior C scorer be compared with a Division I one. `/origins` maps where D1
players come from, by headcount, share and players per 100,000 residents, with the programs each state
feeds most. `/scores` is the season day by day; `/vs/:a/:b` is the head-to-head record between two
programs and every meeting in the feed; `/game/:date/:home/:away` reassembles one game from both sides'
player logs.

![Stat leaders in dark mode](docs/screenshots/scorebook-leaders.png)

**Comparing** — `/compare` puts up to three players side by side with row-scaled bars, and the compare
tray persists in `localStorage` so the selection follows you between pages. **My roster** keeps players
in the browser with no account. A ⌘K / Ctrl+K palette reaches every route, and filters, comparisons and
tables all mirror into the URL, so every view is a shareable link.

<p align="center">
  <img src="docs/screenshots/scorebook-player-mobile.png" width="320" alt="Joey Spallina’s profile on a phone in dark mode">
</p>

The phone layout is a first-class target, not a squeezed desktop: tables become labelled block lists
rather than sideways scrollers, the nav collapses into a menu sheet, and every route is measured for
horizontal overflow at 360 and 390px.

## One person, one profile

Merging careers is the hard part, and it is deliberately conservative. Over 3,500 players appear on more
than one team and over 2,300 in more than one competition, so the same person routinely shows up in feeds that
share no id. Names collide too often to be evidence — there are two "Aidan Smith"s at two MCLA schools in
the same season — so identity is decided in order:

1. **An equal date of birth decides it either way.** Two rows with one DOB are one person, however far
   apart the leagues; two different DOBs never merge.
2. **Same season on the same club means two people**, no matter how alike the names.
3. **Club or documented alias** across a rename (Brooklin → Brooklin L.C., Elora Mohawks → Elora Hawks),
   with a year-gap ladder for junior-to-senior and NCAA-to-pro movement.
4. **Position compatibility and league type** guard the rest — a goalie never merges with an attacker.

When evidence runs out the profiles stay separate, and the interface says the career total covers only
the seasons indexed. The full policy and the duplicate repairs it forced are in `docs/roadmap.md`.

## The data

**49,000+ players · 600 teams · 24 competitions · 130,000+ player-seasons · seasons 2012–2026.** All of it
scraped from public sources; the importer caches every response, so a rebuild costs seconds. Every count
below is rounded down to a coarse step, so it stays true as the feeds refresh instead of aging into a lie;
the exact figures are on the site.

| Competition | Level | Teams | Players | Seasons |
| --- | --- | ---: | ---: | --- |
| NCAA Division I | college, field | 75+ | 12,000+ | 2012–2026 |
| NCAA Division II | college, field | 60+ | 10,000+ | 2012–2026 |
| MCLA | college club, field | 160+ | 8,000+ | 2025–2026 |
| Premier Lacrosse League | professional, field | 9 | 400+ | 2021–2026 |
| NLL + 16 Canadian box leagues | pro → Junior C, box | 200+ | 17,000+ | 2012–2026 |

The box pyramid runs all the way down: NLL, the Arena Lacrosse League, Major Series Lacrosse, WLA, OSL,
WCSLA, RMLL Senior B and Senior C, BCJALL, BC Junior B Tier 1, OJLL, RMLL Junior A, OJBLL, PNWJLL, TOJLL,
WCJLL, RMLL Junior B Tier I, Tier II and Tier III, and Ontario Junior C — the level where most Canadian
players actually start.

Around the dataset: **3,000+ players carry a game log** (28,000+ games), **1,100+ D1 finals and 100+ PLL
games** in the scores feed, 126 championship seasons, and 400+ All-Americans across four years.

| Source | What it gives |
| --- | --- |
| School athletics sites (Sidearm), 72 D1 programs | cumulative season stats, rosters, coaches, headshots |
| NCAA.com individual statistics | the goalie table the school pages omit |
| mcla.us | 160+ club teams, per-team skater and goalie tables, conference standings |
| netfrontsports.com/lacrosse | the whole box pyramid **and** NCAA D-I/D-II men 2012–2026, every club-season, with a stable player id per row |
| stats.premierlacrosseleague.com | PLL players, per-season lines, headshots, standings |
| ESPN scoreboard + the PLL games API | D1 and PLL finals, which feed standings and Elo |
| ncaa.com, usila.org | committee top 10, full RPI, coaches poll |
| GameSheet | box-league bios, photos, club logos and handedness |
| Wikipedia | champions, titles by program, Tewaaraton, `shoots` handedness, birth dates |

**Assets:** 7,000+ player headshots (every PLL player, most current D1 rosters, and the box clubs whose
league pages carry photos) and 360+ team marks, all square-cropped and normalised to webp.

### What it does not have

Stated plainly, because the site states it plainly too:

- **NCAA D3, prep and international lacrosse are not covered.** Division I and II are; D3 is represented
  only by MCLA club programmes. `docs/deferred-sources.md` explains why.
- **Photos are uneven.** 43,000+ profiles carry no headshot — the netfront database publishes none, which
  is most of NCAA D-II and the deeper box history. Bios are not: 23,000+ profiles have a height and 22,000+
  a high school, because the same source carries them for college players. Coverage is
  trended in `docs/coverage-history.json` and planned in `docs/data-gaps.md`.
- **No official standings for box leagues.** NetFront publishes none, so box league pages show rosters
  and leaderboards rather than a table nobody maintains.
- **Career totals mean the indexed span**, 2020/2021 onward, not a full career. The profile says so
  under the stat strip.
- **Box feeds publish rates, not minutes or saves**, so GAA and SV% are the printed values rather than
  recomputed ones.
- **Handedness exists for 750+ players** — Wikipedia infoboxes and league roster pages — so it shows on
  the profile and the compare view, not as a filter.
- **Some players are still two profiles.** When no source publishes a shared identifier, a merge would
  be a guess, and a guess is worse than a gap.

## Design

For new pages use the [Scorebook style guide](docs/scorebook.md). See the [player specimen](docs/scorebook.html) and [frontend review and rollout plan](docs/frontend-redesign.md).

The Scorebook design applies sitewide. [Shared tokens and layouts](src/styles.css) cover both themes.
[Scorebook styles](src/scorebook.css) define the navy masthead, profile banners, score rows and responsive
tables. Reuse the [React components](src/components/ui.tsx) and [LAXDB wordmark](public/laxdb.svg).

## How it is built

A Vite + React + TypeScript single-page app on Netlify, with every page reading a Supabase
Postgres project through Netlify Functions and caching at the edge — no dataset ships to the browser.
`public/data.json` (23 MB, ~1.9 MB gzipped) is the importer's source of truth rather than the site's: the
fetchers write it, `scripts/load-supabase.mjs` publishes it, and `npm run build` strips the data files out of
`dist/` so a deploy cannot serve them by accident. Game logs live in `games.json` and load when a log is
opened. Every rate (PTS/G, SH%, SV%, GAA, FO%) is computed at render time from stored raw counts, so a total
can never disagree with the table beside it.

The data side is Python. Importers read each provider, cache the raw HTML, and write one normalised
document; separate passes top up logos, headshots, history, polls, scores, handedness and box positions.
Field coverage per provider — what each source actually publishes, and where the holes are — is
`docs/providers.md`; `scripts/coverage.py` prints the live percentages.

There is also a **CMS in progress**: an in-place editor behind admin auth that writes an override layer
keyed by entity id rather than editing `data.json`, so a re-import can never cost a correction
(`docs/cms.md`).

## Database rollout

Run `npm run db:load` with the current dataset **before deploying the updated functions**.
The loader installs `supabase/route-performance.sql` on its first refresh and populates the
new materialized views in the same transaction. On subsequent runs it rebuilds them after
`player_list`. The existing views stay available for older functions. The loader needs the
database owner connection in `SUPABASE_DB_URL`. The Netlify build needs `SUPABASE_URL`
and `SUPABASE_SECRET_KEY` in its build environment to embed the homepage.

## Development

```bash
npm install
npm run dev          # http://localhost:5173
npm run build        # tsc + vite build → dist/ (bakes the home slice into the shell)
npm run preview      # serve the build on :4173
npm run typecheck    # type check without emitting
npm run warm         # ask the edge for every page route, so no visitor meets a cold function
npm run seed:check   # how big the baked home slice in dist/index.html is
npm run db:probe     # what every route shows when the database fails (500, 502, junk, hang, timeout)
npm run fe:smoke     # the front-end invariants the 2026-11 audit found broken (--base to point at a deploy)
```

`fe:smoke` is the gate on the front end's own contract: a game page draws its box score, a click from
`/players` opens the profile, the menu sheet opens between 1061 and 1160px, dark primary buttons clear
4.5:1, the team page settles, the list is paged, a stale `/vs/` link renders the picker, and reduced
motion keeps its feedback. It runs against the served site, so point it at a deploy with
`--base https://laxdb.netlify.app` when checking production.

`db:probe` is the gate on the data layer's failure behaviour: it serves `dist/` from a fake origin
whose `/data/*` is scripted, drives headless Chrome, and asserts each route still puts something on
screen — a skeleton while the query is in flight, a card with a retry when it fails — instead of a
dead page. Run it after any change to `src/main.tsx`, `src/lib/data.ts` or a route's fetching.

Netlify needs both `dist/` and the six server functions in `netlify/functions-build/`.
[netlify.toml](netlify.toml) runs `npm run cms:build && npm run build` to generate both from a
clean checkout. To deploy on push, link the existing Netlify project to `zvanderburgt/laxdb`,
set the production branch to `main`, and enable builds and auto publishing. The separate
`scripts/rebuild-all.sh` job publishes through `scripts/deploy-netlify.py` directly. Before a direct production
deploy, the script checks that the checkout includes the latest commit on GitHub’s `main`.
If a refresh falls behind, update the checkout and rebuild before publishing again.

Rebuilding the dataset:

```bash
./scripts/rebuild-all.sh                  # import → logos → headshots → history → polls → scores → build → deploy
python3 scripts/fetch-real-data.py        # import alone, from scripts/.cache/
python3 scripts/fetch-real-data.py --refresh
python3 scripts/coverage.py --save        # per-league field coverage snapshot
```

Run the passes in that order: a bare re-import rebuilds `data.json` from the feeds and resets the asset
fields, so logos and headshots fall back to whatever the in-import parsers can find.

## Documentation

| File | What is in it |
| --- | --- |
| `PRODUCT.md` | who the site is for, what it is trying to be, the principles it holds to |
| `DESIGN.md` | design tokens, components, breakpoints |
| `docs/roadmap.md` | what shipped, what is next, and the merge policy |
| `docs/providers.md` | which source gives which field, per league |
| `docs/data-gaps.md` | the phased plan to close the bio gaps, with measured yield |
| `docs/coverage-history.json` | coverage trend, one snapshot per pass |
| `docs/deferred-sources.md` | sources deliberately skipped, and what was tried |
| `docs/competitive-scan.md` | 13 reference sites checked in a browser, 38 features logged |
| `docs/cms.md` | the admin editor: plan, field registry, auth model, phases |
| `CHANGELOG.md` | dated, in prose |

## Status

A personal project, live and being built out in public. The sport is covered end to end — college,
pro field and Canadian box — and the work now is depth: a photo, a birth date and a hometown on the
profiles that still have none, NCAA D2/D3, and finishing the admin editor. What shipped and what is next
is in `docs/roadmap.md`; `CHANGELOG.md` has the dated prose version.
