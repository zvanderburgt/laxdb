# Content providers — what we pull, what we miss

One page per question: *which source gives which field, and where are the holes.*
Run `python3 scripts/coverage.py` for the live numbers; this file is the map.

## Providers

| Provider | Covers | Gives us | Known holes |
| --- | --- | --- | --- |
| School athletics sites (Sidearm), 72 D1 programs | NCAA D1 | season stats (every season page, not just the current roster), rosters, hometown, height, weight, class year, headshots, staff, logos | no date of birth; headshots on 44% of players because most schools only publish a photo for the current roster; a handful of schools publish none at all |
| mcla.us | 172 club teams | rosters, season stats, conference standings, team logos | no bios at all: no photo, hometown, height, weight, class |
| stats.premierlacrosseleague.com | PLL | season stats, games with scores/venues, headshots (100%), and the **stats player page** `/players/<slug>` — birth date, handedness, high school, height, weight, hometown (`scripts/fetch-pll-profiles.py`) | no college field in our schema; two-handed `R/L` players store no single throwing hand (59); 30 pages carry no birth date |
| stats.netfrontsports.com | 16 Canadian box leagues | season + career stats per player, team pages | stats only: no bios, no photos, no club logos |
| **netfrontsports.com** | the same 16 box leagues (NetFront moved here) | one page per **season + phase**, listed in its `<select name="season">` | the URL the league page links is the *Playoffs* split and parses to zero skaters — walk every `Regular` option |
| **gamesheetstats.com** | the same box leagues, plus OJLL/OJCL/OSL/MSL/WCSLA | **date of birth, hometown, height, weight, jersey, player photos, club logos**, 20 seasons deep | coverage of a club depends on the league uploading bios; photos exist for a minority of players |
| ESPN scoreboard | D1 results | scores, standings, Elo inputs | names need alias mapping (~13 unmatched per season) |
| ncaa.com | D1 polls + goalie leaders | committee top 10, RPI, individual goalie stats | client-rendered, browser only |
| usila.org | coaches poll, All-Americans | 20 ranked teams, All-America PDFs | Inside Lacrosse is Cloudflare-blocked |
| Wikipedia | champions, titles, Tewaaraton, record book | history tables | annual layout changes; note rows must be filtered |

## GameSheet Stats

The public stats site is a Next.js app over an open JSON API. Both the API and
the rendered pages sit behind Cloudflare, which refuses a plain `urllib`
handshake with a 403 `Just a moment...` regardless of User-Agent — the verdict
is on the TLS fingerprint. Through `scripts/netget.py` (curl_cffi impersonating
Chrome) both answer 200 with no token and no browser:

```
GET /api/season-info/{seasonId}              -> title, sport, dates, league{id,title}
GET /api/leagues/{leagueId}/seasons          -> every season of that league
GET /api/players/standings/{seasonId}?limit= -> every player in the season
GET /api/season-divisions/{seasonId}         -> divisions
```

`?limit=` is required on the players route: the default is 20, which looks like a
pagination bug until you pass `limit=5000`.

A player row carries `birthdate`, `hometown`, `height`, `weight`, `jersey`,
`positions`, `photoUrl` and `teams[]` with `{id, title, logo}`. The logo and photo
URLs are Cloudflare Images; the bare URL 400s, so append `/public` to the path.

**Discovery.** Season ids are not sequential per league and there is no league
index. One season id resolves to its league, and the league lists its siblings, so
`SEED_SEASONS` in `scripts/fetch-gamesheet.py` holds a few known ids per
competition and `--discover` expands them into a league map
(`scripts/.cache/gs/league-map.json`). Brute-forcing league ids works but gets
rate-limited after ~170 requests.

**Matching.** Leagues do not line up between providers — GameSheet's "Ontario
Junior Lacrosse League" season contains the Junior B clubs we file under
`nf-ojbll`. So a row is matched on a printed name **and** a club that appears on
the GameSheet row. Where the two feeds name the same club differently ("Elora
Hawks" vs "Elora Mohawks") the home town is accepted, but only when the name is
unique. `name alone` is never used.

**Assets.** Headshots are square-cropped at 224x224 webp q84 (30% vertical bias),
club logos 120x120 webp q86 — the same contract as the Sidearm/PLL pipeline.

## NetFront database (netfrontsports.com/lacrosse)

The old box-stats host was rebuilt into a full player database, and it is now the
single largest source: **7,059 club-seasons, 232,613 player-season rows, 65,628
people, 2012–2026, in 28 competitions** — the whole Canadian box pyramid *plus*
NCAA D-I and D-II men, which no other source gives us at this depth.

```bash
python3 scripts/fetch-netfront-db.py         # whole site from its own sitemaps (~9 min, resumable)
python3 scripts/fetch-netfront-bio.py        # player profiles: position, hometown, high school, height
python3 scripts/import-netfront-db.py --apply  # merge into data.json (dry run without --apply)
```

- Every roster row links `/lacrosse/player/<slug>-<id>/`, so the site hands us a
  stable player id: one person across junior, college and pro is one row cluster,
  which is the identity spine `same_person()` never had.
- Player profiles publish **position (86%), height (91%), hometown (94%), high
  school (92%) for NCAA**, and almost nothing for box rows. `Date of birth`,
  `Hand` and `Weight` are empty on every page sampled (0/204; 0/24,563 for dob and
  hand) — this source does **not** close the handedness gap, and publishes no photos.
- Not ingested: the women's competitions (out of scope by request) and the Mann Cup
  and Minto Cup, which the same clubs already carry under a league of their own —
  attaching them needs a tournament model, not another league row.

## PLL player pages (stats.premierlacrosseleague.com)

The stats API (`/api/v4/players/season-stats`) carries no bio. The rendered player page
`/players/<slug>` answers 200 to a plain `urllib` request — no browser, no ticket — and embeds the
profile the app hydrates from (`initialData` in the Next.js flight payload): `dob`, `handedness`,
`height`, `weight`, `highSchool`, `hometown`, `college`, `collegeYear`, `country`, `officialId`.

```bash
python3 scripts/fetch-pll-profiles.py            # report
python3 scripts/fetch-pll-profiles.py --apply    # fill empty fields in data.json
python3 scripts/fetch-pll-profiles.py --refresh  # ignore scripts/.cache/pll-profiles
```

- Parsed pages are cached per slug (`scripts/.cache/pll-profiles/<slug>.json`, `.miss` for a 404),
  so a re-run is a stat per player and the full pass is 451 pages in ~35 s at 6 workers.
- A player's slug can carry our dedupe suffix (`matt-wright-2`); the script retries the suffix-free
  slug, and accepts a page only when its `officialId` equals the player's `p-pll-<id>`.
- `hand` is `L`/`R` only, so the two-handed `R/L` value is counted and left blank (59 players).
- The main site is a dead end from Python: `premierlacrosseleague.com/players/<slug>` 404s and
  `/api/players/<slug>` 403s — the same bio is already in the `stats.` host's HTML.

Measured 2027-01-02 over the 451 players with a PLL identity: dob 38 → 421, hand 38 → 364,
high school 289 → 449, height 287 → 449, weight 177 → 450, hometown 291 → 451.

## Run order

```bash
python3 scripts/fetch-gamesheet.py --discover    # refresh the league map (cached)
python3 scripts/fetch-gamesheet.py --apply       # fill fields + download assets
python3 scripts/fetch-pll-profiles.py --apply    # PLL bios from the stats player page
python3 scripts/coverage.py                      # what is still missing, by league
```

`--apply` writes `public/data.json` in place, so take a copy first. It only fills
empty fields — it never overwrites what a provider already supplied.

## Why this helps duplicate merging

`same_person()` in `scripts/fetch-real-data.py` now refuses to merge two records
that carry different `dob` values, and that check only became useful once the box
leagues had real birth dates. A dob also lets a future pass merge two same-name
players across leagues (PLL ↔ NLL ↔ MSL) where team evidence alone is ambiguous.

## Still open

- BCJALL, WCJLL, PNWJLL, WLA, TOJLL, RMLL tiers and the NLL: no GameSheet seed
  season found yet, so those clubs still have no bios or logos from this source.
  (BCJALL, PNWJLL and OSL bios come from the Digitalshift ticket API instead — see
  `docs/deferred-sources.md` — but the other four still have none.)
- MCLA has no bio source at all.
- D1 dates of birth are not published by any school feed we have found.
- GameSheet publishes per-opponent and home/away splits per player that we do not
  ingest yet.
