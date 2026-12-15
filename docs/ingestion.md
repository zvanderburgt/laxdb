# Ingestion and recovery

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
Use `--refresh` to request fresh provider data. Inspect provider errors, the
staged `.scratch/school-review.json` and the duplicate audit before publishing.
**Omitting `--stage-only` runs a new rebuild, promotes files, loads Supabase
and deploys to Netlify.** The full run keeps replaced public files under
`previous/` in its working directory.

The baseline check flags a lost league, a missing league-season or tracked
biography field, and losses over 10% in groups with at least 20 records.
It also checks the number of player game logs against the previous snapshot.
Coverage checks can miss individual schools and stale cache entries. Compare
team totals with the published season report when changing an adapter.

## Targeted school refresh

```sh
mkdir -p .scratch/schools
cp public/data.json public/games.json .scratch/schools/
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
