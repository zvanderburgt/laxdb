#!/usr/bin/env bash
# Stage all ingestion and validate before replacing any public file.
# --stage-only stops before promotion, database load, build and deployment.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
refresh=()
photos=()
season=$(PYTHONPATH=scripts python3 -c "from ingest import SEASON; print(SEASON)")
stage_only=false
for arg in "$@"; do
  case "$arg" in
    --refresh) refresh=(--refresh) ;;
    --stage-only) stage_only=true ;;
    --no-photos) photos=(--no-photos) ;;
    *) echo "Unknown option $arg" >&2; exit 2 ;;
  esac
done
mkdir -p .scratch scripts/.cache
stage=$(mktemp -d "$root/.scratch/rebuild.XXXXXXXX")
export LAXDB_IMPORT_REPORT="$stage/.scratch/providers.jsonl"
echo "Staged rebuild at $stage"
mkdir -p "$stage/scripts" "$stage/.scratch" "$stage/data"
cp scripts/*.py "$stage/scripts/"
cp -R public "$stage/"
cp -R data/gs-* data/gamesheet-teams-*.csv "$stage/data/"
ln -s "$root/scripts/.cache" "$stage/scripts/.cache"
if [[ -d scripts/.pylibs ]]; then ln -s "$root/scripts/.pylibs" "$stage/scripts/.pylibs"; fi
(
  cd "$stage"
  python3 scripts/fetch-historical-results.py
  python3 scripts/fetch-rankings.py
  python3 scripts/fetch-real-data.py "${refresh[@]}" "${photos[@]}"
)
# The shared NetFront cache is independent of the staged publication.
python3 scripts/fetch-netfront-db.py --active-year "$season" "${refresh[@]}"
python3 scripts/fetch-netfront-bio.py "${refresh[@]}"
(
  cd "$stage"
  python3 scripts/import-netfront-db.py --apply --baseline "$root/public/data.json" --source "$root/.scratch/netfront-db.jsonl" \
    --bio "$root/.scratch/netfront-bio.jsonl"
  python3 scripts/refresh-schools.py --apply --review-out .scratch/school-review.json "${refresh[@]}"
  if (( ! ${#photos[@]} )); then
    python3 scripts/fetch-logos.py
    python3 scripts/fetch-headshots.py
  fi
  python3 scripts/fetch-d1-rosters.py --apply "${photos[@]}" "${refresh[@]}"
  python3 scripts/fetch-d1-rosters.py --apply "${photos[@]}" --extra-only --season "$season" "${refresh[@]}"
  python3 scripts/import-gamesheet-season.py --apply "${refresh[@]}"
  # Current box seasons require separate regular and playoff totals.
  python3 scripts/fetch-gamesheet.py --apply "${photos[@]}" "${refresh[@]}"
  python3 scripts/collect-box-stats.py --out .scratch/box --rosters --baseline "$root/public/data.json"
  python3 scripts/import-box-stats.py --source .scratch/box --data public/data.json --baseline "$root/public/data.json"
  python3 scripts/fetch-digitalshift-api.py --apply "${refresh[@]}"
  python3 scripts/fetch-pll-profiles.py --apply "${refresh[@]}"
  python3 scripts/fetch-wikipedia-hands.py --apply "${refresh[@]}"
  python3 scripts/repair-data.py
  python3 scripts/fetch-franchises.py --apply "${refresh[@]}"
  python3 scripts/fetch-positions.py --apply
  python3 scripts/merge-now.py --baseline "$root/public/data.json"
  python3 scripts/attach-history.py
  python3 scripts/update-rankings.py
  python3 scripts/fetch-scores.py --from-history "$season" "$((season - 1))"
  python3 scripts/check-data.py --baseline "$root/public/data.json"
  python3 scripts/audit-player-duplicates.py --no-legacy
)
LAXDB_DATA="$stage/public/data.json" LAXDB_GAMES="$stage/public/games.json" \
  LAXDB_AUX_DIR="$stage/public" node scripts/load-supabase.mjs --dry-run
if "$stage_only"; then exit 0; fi
# Promote generated files only. Keep the previous publication for recovery.
mkdir "$stage/previous"
for entry in data.json games.json franchises.json scores.json history-results.json rankings.json rankings-history.json logos players; do
  [[ -e "$stage/public/$entry" ]] || continue
  if [[ -e "public/$entry" ]]; then mv "public/$entry" "$stage/previous/"; fi
  mv "$stage/public/$entry" public/
done
python3 scripts/cms-snapshot.py
npm run build
node scripts/build-functions.mjs
node scripts/load-supabase.mjs
node scripts/bake-home-seed.mjs
python3 scripts/deploy-netlify.py
