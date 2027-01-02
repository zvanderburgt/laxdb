# Ingestion and recovery

See the [January 2027 source audit](import-source-audit.md) for verified coverage gaps and refresh priorities.

**Before the first load of these snapshots**, run `npm run db:schema` against
the intended database with its existing schema configuration. The upgrade
changes penalty minutes to numeric, rebuilds dependent views in one transaction
and adds a separate hometown field. The loader rejects the old integer column.
The production refresh workflow does not apply migrations.

Run commands from the repository root. Install the project's Node dependencies and
prepare Python before using the PDF, image and browser importers.

```sh
python3 -m venv .scratch/venv
source .scratch/venv/bin/activate
python3 -m pip install -r scripts/requirements-ingest.txt
python3 -m unittest discover -s tests
bash scripts/rebuild-all.sh --stage-only
```

The script prints its working directory under `.scratch/rebuild.*`. It shares
the fetch caches, builds a separate copy of the public data, checks coverage,
audits duplicate candidates and runs the database loader in dry-run mode.
Use `--refresh` to request fresh provider data and `--no-photos` to skip
image downloads. Inspect the staged `.scratch/providers.jsonl`,
`.scratch/school-review.json` and duplicate audit before publishing.
The provider report records outcomes and counts. Filter it for failed,
retained, blocked, partial, unmatched and conflicting data. Standalone
commands can append to the same report via `LAXDB_IMPORT_REPORT`.
**Omitting `--stage-only` runs a new rebuild, promotes files, loads Supabase
and deploys to Netlify.** The full run keeps replaced public files under
`previous/` in its working directory.

The baseline check flags a lost league, a missing league-season or tracked
biography field, and losses over 10% in groups with at least 20 records.
It also compares active school and MCLA rosters, box phases, career summaries
and game counts by league and year. Finals must agree across D1 results,
scores and standings. Required history sections, honors, poll rows, team
links, goalie coverage and penalty units are checked even on a cold start.

## Provider refreshes

Set the target season in [ingest.py](../scripts/ingest.py). Review year-specific
PDF URLs and honors editions before changing it. The rebuild uses one ESPN
pass for four seasons. Scores read the staged results with `--from-history`.
A successful day replaces its prior events. A failed date retains validated
prior finals or stops publication if the date cannot be recovered. Sparse
older seasons stay in the results archive and are excluded from team records.

Polls come from published HTML and embedded USILA rankings. A failed poll
keeps its last edition with a stale flag. Only a change in rows adds an
edition to the archive. On a targeted poll run, use both commands.

```sh
python3 scripts/fetch-rankings.py --only rpi
python3 scripts/update-rankings.py
```

NetFront uses the sitemap and separate regular and playoff rows. Rebuilds
retain legacy club metadata and archived box lines that lack modern IDs.
Use `python3 scripts/fetch-netfront-bio.py --box-sample 3` with a populated
NetFront cache to sample up to three box-only players per competition.
The [box refresh](gamesheet-sources.md) uses a season-specific GameSheet team map,
separate game types and official RMLL Junior A totals. Refresh the map and
verify the Sportzsoft widget when changing the target year. Saved GameSheet
pages are partial exports and excluded from the rebuild. Digitalshift caches retain competition, division
and team IDs, including tournament context. The position pass also accepts
legacy caches until the next refresh.

## MCLA game logs

Run from the repository root on the worker that holds the cache. The current
season comes from `ingest.SEASON`. The game queue uses the published
team-season player IDs, fetches any missing schedules and prioritizes games
where both clubs have player matches. It excludes scrimmages, exhibitions
and games without a win or loss. Each box must be final and match both
teams and the score on the schedule.

To start or resume in the foreground, run the first command. The second
command stages cached results and runs the dataset checks and loader dry run.

```sh
python3 scripts/mcla_crawl.py
bash scripts/finish-mcla.sh
```

To collect and publish both passes in a detached session, use the following
command in place of the foreground run. The session name prevents accidentally
starting the same job twice. Keep the checkout on the intended branch for
the duration of the job.

```sh
mkdir -p .scratch/mcla-2026
tmux new-session -d -s laxdb-mcla-2026 -c "$PWD" \
  'umask 077; (python3 -u scripts/mcla_crawl.py && bash scripts/finish-mcla.sh --publish; echo "Exit status $?") >>.scratch/mcla-2026/crawl.log 2>&1'
cat scripts/.cache/mcla-2026/progress.json
tail -n 20 .scratch/mcla-2026/crawl.log
```

A single worker spaces requests ten seconds apart. The ignored cache holds
raw pages and the persistent queue in `scripts/.cache/mcla-2026/state.json`.
A 429 pauses the whole queue for at least 15 minutes, increasing to six hours
on repeated limits. A longer Retry-After wins. The deadline survives a restart.
A 401 or 403 stops collection. A 404 or 410 goes to review immediately.
Other errors get three attempts. Use `python3 scripts/mcla_crawl.py --retry-failed`
after investigating failed games. Restarting without that flag reuses valid
pages and leaves terminal failures for review. A stopped profile pass resumes
from its own cached pages when the same job runs again.

With `--publish`, each scheduled game must have a terminal status. The script
stages the latest remote main, validates a new games file, pushes only that
file through a temporary index, checks the Supabase workflow and warms the
site. It repeats the checks against the latest main after the profile pass.
Unchanged results skip the push. A non-fast-forward push fails safely.
The worker's checked-out branch can lag the published branch after a push.

For each player, activity must stay within season totals. A complete log must
match goals, assists, saves, goals allowed, ground balls, caused turnovers and
faceoffs where reported. A zero-stat box line counts only if the profile
confirms participation and the full set reconciles by game, date and games
played. The importer preserves prior logs on conflict and records issues in
`.scratch/mcla-2026/run.*/` alongside summaries and staged files. Treat logs
as partial until the remaining gaps can be reconciled.

## Targeted school refresh

```sh
mkdir -p .scratch/schools
cp public/{data,games,scores,history-results,rankings,rankings-history,franchises}.json .scratch/schools/
python3 scripts/refresh-schools.py --include-d1 --year 2026 \
  --data .scratch/schools/data.json --review-out .scratch/schools/review.json --apply
python3 scripts/merge-now.py --directory .scratch/schools
python3 scripts/check-data.py --directory .scratch/schools --baseline public/data.json
LAXDB_DATA=.scratch/schools/data.json LAXDB_GAMES=.scratch/schools/games.json \
  node scripts/load-supabase.mjs --dry-run
```

Omit `--apply` to preview school changes. Repeat `--year` or `--only DOMAIN`
to limit scope. Without `--include-d1`, the school refresh covers the five
configured Division II and III programs. Cache-only runs skip the specialist
conference adapters. The review file includes unmatched names, conflicting
lines and conference splits held for identity review. Compare the original
and proposed lines with the team's overall and conference tables. A
conference-only line must never be added to the overall total.

See [source coverage and outstanding gaps](deferred-sources.md) for provider details.

## Duplicate review and rollback

```sh
python3 scripts/audit-player-duplicates.py --no-legacy \
  --json-out .scratch/pairs.json --markdown-out .scratch/pairs.md
python3 scripts/merge-now.py --dry-run
```

The Markdown report samples candidates. The JSON report contains the full
set. Check provider IDs, birth dates, playing roles, clubs and overlapping
season totals. A common name alone is insufficient. Every pair in a proposed
group must qualify for automatic merging. Conflicting season lines stay
separate for review. The surviving profile keeps old URL aliases.

Running the merge without `--dry-run` snapshots the input files and prints
a history directory. Its `decisions.json` contains merge decisions and any
game logs without a known owner. Keep this directory until review is complete.
To restore both files, pass its path to `python3 scripts/merge-now.py --restore DIRECTORY`.
Use `--directory` to select a destination other than `public`. This restores
local player and game files only. It does not roll back a deployment or a
database load.

## Automatic production refresh

The [Refresh Supabase workflow](../.github/workflows/refresh-supabase.yml) runs
when a push to `main` changes the player, game or auxiliary snapshot files.
It also collects box stats at 06:17 UTC daily in April through September
and Sundays otherwise. To test a fresh collection without publishing, select
both **box_refresh** and **dry_run** on main. To publish fresh box data manually,
select **box_refresh** alone. Unchanged collections skip the database load.
Netlify publishes the application independently. Check both services after
a release. A successful Netlify deploy alone does not confirm a database load.

Store the production PostgreSQL session pooler URI in the GitHub Actions
repository secret `SUPABASE_DB_URL`. The job exposes it only to the loader.
Use **Actions → Refresh Supabase → Run workflow** on `main` to retry after
a failure or a credential change. Each run checks out the latest main branch.

The loader keeps the old rows readable until the replacement is verified.
An older dataset date, a loss of more than 10% of players, seasons or game
rows, or a concurrent refresh stops the load. Row counts, scoring totals,
player references and career pools are checked or built before commit.
After a failure inspect the job log, correct the input and retry. For a
deliberate reduction above the limit, review and adjust the guard in the
loader before publishing. Schema migrations remain a separate operation.
