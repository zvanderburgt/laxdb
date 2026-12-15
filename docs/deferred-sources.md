# Deferred data sources

Sources we deliberately skipped. Each entry records what failed, what was tried, and
what would unblock it — so a future pass doesn't re-run the same dead ends.

Last reviewed on 2026-12-15. See [the ingestion runbook](ingestion.md) for checks and recovery.

## GameSheet

Availability varies by host. A direct request for the OJLL standings returned 403 during
the December review. Use the saved league exports when live standings are unavailable.
The enrichment client retains a usable cached response after an unsuccessful refresh.
The availability of bios, statistics and handedness differs by field and league.

## School statistics

The 2026 dataset already had basic lines for these schools. The school and conference
adapters now supplement those lines with detailed statistics.

| School | Verified source |
| --- | --- |
| VMI | [Overall statistics](https://vmikeydets.com/sports/lacrosse/stats/2026) |
| Virginia | [Combined report](https://static.virginiasports.com/pdfs/m-lax/2026/Combined.pdf) |
| Notre Dame | [Season report](https://fightingirish.com/documents/2c6ab398-0a53-4ff7-b797-37a260188506.pdf) and [roster](https://fightingirish.com/sports/mlax/roster/season/2025-26) |
| Penn State | [Big Ten](https://www.bigten.org/teamstats.aspx?path=mlax&school=psu&year=2026) and three [school box scores](https://gopsusports.com/sports/mens-lacrosse/schedule/season/2026) |
| Harvard | [Ivy League](https://ivyleague.com/teamstats.aspx?path=mlax&school=harvard&year=2026) |

The PDFs and Penn State supplements are specific to 2026. Verify the next season's
reports and reconcile totals before adding links in the school adapter.

## Digitalshift (BCJALL, WCJLL, TOJLL, PNWJLL, RMLL, WLA)

**Status:** used. BCJALL, PNWJLL and OSL are imported through the ticket API.

**The 401 was a missing ticket, not a closed endpoint.** Every league site prints its tenant
id in `window.config.client_service_id`, and `/login` hands out an anonymous session for it:

```
POST https://web.api.digitalshift.ca/login  {"client_service_id": "<tenant>"}
  -> {"ticket": {"hash": "..."}}
GET  https://web.api.digitalshift.ca/partials/stats/...  Authorization: ticket="<hash>"
```

`partials/stats/filters?type=league&id=<id>` → seasons (BCJALL back to 2005), `?type=season&id=`
→ divisions, `?type=division&id=` → clubs — **one team id per season**, so a club's 2019 roster
has a different id from its 2026 one. `partials/stats/team/roster?team_id=` returns
`{"content": "<html>"}` with the same table the rendered page shows, and
`partials/stats/player?player_id=` carries the bio tab plus a signed 140 px headshot URL (any
other size in that filename 403s, so the source is stored at its own size).

Tenants: bcjall.com `295901f9-454c-4158-bcca-2c643672df78` (league 23), pnwjll.com
`8722a4a1-16d5-4eaf-952b-5a2dbfa76906` (675), ontarioserieslacrosse.com
`d8d5e08f-9747-40a7-a053-a28f42227e9d` (284). `scripts/fetch-digitalshift-api.py` runs the
whole pass with no browser; `scripts/fetch-digitalshift.py` stays as the rendered-page
fallback.

**Where it still blocks:** the extended columns are a **per-season, per-club data-entry switch**,
not a platform feature. BCJALL has them from 2021 on (2022–2026 mostly), PNWJLL from 2022, OSL
from 2022 — and even there only ~10% of cells are filled (BCJALL: 639 heights, 257 `Shoots` out
of 6,511 roster rows). `wcjll.com`, `tojll.com` and `rmll.ca` 301 to
canadianlacrosseleague.com, which hosts three unrelated leagues (3551 Play Lacrosse, 3367
Australian, 188 International Indoor Junior) — the old tenants went with the domains, so those
leagues have no bios route at all. `wla.ca` is a parked domain.

**If a league turns it on later:** read its `window.config.client_service_id` and add a row to
`TENANTS` in `scripts/fetch-digitalshift-api.py`.

---

## Whole seasons from GameSheet (OJLL 2025-26)

GameSheet does not only annotate players we already have: `/api/players/standings/<season>?limit=5000`
is a complete season — bio plus stat line. `scripts/import-gamesheet-season.py` imports one,
creating a player only when the row carries a real `gp` and no one in the dataset already
holds the name.

OJLL's league (300680) carries two seasons, 9708 (2025) and 14861 (2026) — the second is the
iframe behind ontariojuniorlacrosse.com/player-stats-regular-season, so the league's own
"player stats" page is this data, not a separate source. Imported: 2025 68 → 331 season rows,
2026 125 → 405, 124 new players.

Club ids change every season (the 2025 "Kitchener" is not the 2026 "Kitchener Kodiaks"), and
Elora Hawks moved OJBLL → OJLL for 2026, so `CLUB_ALIASES` keeps both pointing at the one
team page. Older OJLL seasons (2020–2024) are not in this league id — our rows for them came
from the box feed and stay partial.

## GameSheet handedness

The player page at `gamesheetstats.com/seasons/<id>/players/<pid>` shows a handedness /
shoots field. It is **not** in the API: `/api/players/standings/<season>?limit=1000` returns
exactly 13 fields per player — `birthdate, externalId, firstName, height, hometown, id,
jersey, lastName, photoUrl, positions, stats, teams, weight` — and the full 489 KB payload
for season 14861 contains the string "shoot" zero times. `/api/season-info/<id>` matches
"shoot" only inside penalty labels ("Goalie Interference by Shooter"). Every other path
tried (`/api/players/<pid>`, `/api/seasons/<sid>/players/<pid>[/stats|/details]`,
`/api/teams/<tid>/players`, roster/entries variants, `?bio=true`) returns 404.

The player page itself never passes its Cloudflare Turnstile challenge in headless Chromium
(`Just a moment…` after 25s), so the rendered value cannot be read either.

**Unblock:** a saved page or a logged-in browser session exported by hand, or the league
asking GameSheet to expose the field. For the leagues Digitalshift covers, `Shoots` is on
the roster table and already imported.

---

## USILA D2/D3 All-American sheets

The D2 and D3 PDFs group players by position, with region, jersey number and selection in the
same row:

```
GOALIE  Region  School  #  Class.  Selection
Christian Tomei  North  Adelphi  23  Junior  1st Team GOY
```

The D1 sheet (imported) instead prints "Player School Class Position" under team headings, so a
D2/D3 parser needs its own column map per position group. Division II and III honors still need their own parser.

---

## NCAA Division II and III full rosters

NetFront supplies Division II history. The direct school imports cover Adelphi, Pace,
Salisbury, RIT and Wesleyan. Additional programs need a verified domain and team ID in
the school registry. Check that the site publishes full-season statistics and that the
roster year agrees with the requested season before enabling a school.

---

## NLL via nllstatsapp.aordev.com

**Status:** superseded. The NLL is imported through NetFront (`nf-nll`, 40 teams
including historical franchises) with season and career tables.

---

## Women's lacrosse

**Status:** not covered. NCAA women's stats follow the same school-site pattern as the
men's game; the same parser should work with `/sports/wlax/`. Unverified.
